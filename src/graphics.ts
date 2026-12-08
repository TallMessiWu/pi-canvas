import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import {
	allocateImageId,
	getCapabilities,
	getCellDimensions,
	getPngDimensions,
	renderImage,
} from "@earendil-works/pi-tui";
import { renderMermaidSVG } from "beautiful-mermaid";
import type { ImageRenderMode } from "./config.ts";
import { normalizeLatex, type EnhancedLatexResult } from "./math.ts";
import { normalizeMermaidSource } from "./mermaid.ts";

export interface GraphicsPalette {
	bg: string;
	fg: string;
	accent: string;
	muted: string;
	border: string;
	surface: string;
	isDark: boolean;
	key: string;
}

export interface PiThemeLike {
	getFgAnsi?: (color: string) => string;
	getBgAnsi?: (color: string) => string;
}

export type TerminalImageOutcome =
	| { status: "ready"; lines: string[]; columns: number; rows: number }
	| { status: "pending" }
	| { status: "unavailable" };

interface CachedPng {
	base64: string;
	widthPx: number;
	heightPx: number;
	imageId: number;
	/** Target display width in the same pixel units as `getCellDimensions()`. */
	displayWidthPx: number;
}

const RENDER_VERSION = "v3";
const MAX_PNG_WIDTH_PX = 3600;
const MAX_MEMORY_CACHE = 64;
const MAX_FAILED_KEYS = 256;
const pngMemoryCache = new Map<string, CachedPng>();
const inFlightCallbacks = new Map<string, Set<() => void>>();
const failedImageKeys = new Set<string>();

// ============================================================================
// Capability & palette helpers
// ============================================================================

export function supportsTerminalImages(): boolean {
	try {
		return Boolean(getCapabilities().images);
	} catch {
		return false;
	}
}

export function clearGraphicsCache(): void {
	pngMemoryCache.clear();
	failedImageKeys.clear();
}

function markImageFailed(key: string): void {
	if (failedImageKeys.size >= MAX_FAILED_KEYS) {
		failedImageKeys.clear();
	}
	failedImageKeys.add(key);
}

function clampByte(n: number): number {
	return Math.max(0, Math.min(255, Math.round(n)));
}

function rgbToHex(r: number, g: number, b: number): string {
	return `#${clampByte(r).toString(16).padStart(2, "0")}${clampByte(g).toString(16).padStart(2, "0")}${clampByte(b).toString(16).padStart(2, "0")}`;
}

function hexToRgb(hex: string): [number, number, number] {
	const clean = hex.replace(/^#/, "");
	if (clean.length === 3) {
		return [
			Number.parseInt(clean[0]! + clean[0]!, 16),
			Number.parseInt(clean[1]! + clean[1]!, 16),
			Number.parseInt(clean[2]! + clean[2]!, 16),
		];
	}
	return [
		Number.parseInt(clean.slice(0, 2), 16) || 0,
		Number.parseInt(clean.slice(2, 4), 16) || 0,
		Number.parseInt(clean.slice(4, 6), 16) || 0,
	];
}

function mixHex(fgHex: string, bgHex: string, fgPct: number): string {
	const [r1, g1, b1] = hexToRgb(fgHex);
	const [r2, g2, b2] = hexToRgb(bgHex);
	const t = Math.max(0, Math.min(1, fgPct / 100));
	return rgbToHex(r1 * t + r2 * (1 - t), g1 * t + g2 * (1 - t), b1 * t + b2 * (1 - t));
}

function relativeLuminance(hex: string): number {
	const [r, g, b] = hexToRgb(hex).map((v) => v / 255) as [number, number, number];
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function parseAnsiRgb(ansi: string | undefined): string | undefined {
	if (!ansi) return undefined;
	const match = /\x1b\[(?:38|48);2;(\d+);(\d+);(\d+)m/.exec(ansi);
	if (!match) return undefined;
	return rgbToHex(Number(match[1]), Number(match[2]), Number(match[3]));
}

export function resolveGraphicsPalette(piTheme?: PiThemeLike): GraphicsPalette {
	const tryFg = (token: string): string | undefined => {
		try {
			return parseAnsiRgb(piTheme?.getFgAnsi?.(token));
		} catch {
			return undefined;
		}
	};
	const tryBg = (token: string): string | undefined => {
		try {
			return parseAnsiRgb(piTheme?.getBgAnsi?.(token));
		} catch {
			return undefined;
		}
	};

	const detectedFg = tryFg("text");
	const isDark = detectedFg ? relativeLuminance(detectedFg) >= 0.45 : true;

	const fg = detectedFg ?? (isDark ? "#d6dde3" : "#1e252a");
	const rawBg = tryBg("toolPendingBg") ?? tryBg("userMessageBg");
	let bg: string;
	if (rawBg) {
		// Ensure background matches theme polarity and keeps crisp contrast against `fg`.
		const bgLum = relativeLuminance(rawBg);
		if (isDark && bgLum < 0.35) {
			bg = rawBg;
		} else if (!isDark && bgLum > 0.65) {
			bg = mixHex(rawBg, "#ffffff", 45);
		} else {
			bg = isDark ? "#161a2b" : "#f4f7fb";
		}
	} else {
		bg = isDark ? "#161a2b" : "#f4f7fb";
	}

	const accent = tryFg("accent") ?? (isDark ? "#4f9eff" : "#0058ad");
	const muted = tryFg("muted") ?? mixHex(fg, bg, 65);
	const border = tryFg("border") ?? mixHex(fg, bg, isDark ? 26 : 30);
	const surface = isDark ? mixHex(fg, bg, 6) : "#ffffff";

	return {
		bg,
		fg,
		accent,
		muted,
		border,
		surface,
		isDark,
		key: `${bg}:${fg}:${accent}:${border}`,
	};
}

// ============================================================================
// Lazy loaders (MathJax, beautiful-mermaid, @resvg/resvg-js, fonts)
// ============================================================================

const localRequire = createRequire(import.meta.url);

interface MathJaxRunner {
	convertToSvg: (tex: string, display: boolean) => string;
}

let cachedMathJax: MathJaxRunner | null | undefined;

function loadMathJax(): MathJaxRunner | null {
	if (cachedMathJax !== undefined) return cachedMathJax;
	try {
		const { mathjax } = localRequire("mathjax-full/js/mathjax.js");
		const { TeX } = localRequire("mathjax-full/js/input/tex.js");
		const { SVG } = localRequire("mathjax-full/js/output/svg.js");
		const { liteAdaptor } = localRequire("mathjax-full/js/adaptors/liteAdaptor.js");
		const { RegisterHTMLHandler } = localRequire("mathjax-full/js/handlers/html.js");
		const { AllPackages } = localRequire("mathjax-full/js/input/tex/AllPackages.js");

		const adaptor = liteAdaptor();
		RegisterHTMLHandler(adaptor);
		const tex = new TeX({ packages: AllPackages });
		const svg = new SVG({ fontCache: "none" });
		const doc = mathjax.document("", { InputJax: tex, OutputJax: svg });

		cachedMathJax = {
			convertToSvg(source: string, display: boolean): string {
				const node = doc.convert(source, { display });
				return String(adaptor.innerHTML(node));
			},
		};
		return cachedMathJax;
	} catch {
		cachedMathJax = null;
		return null;
	}
}

interface ResvgRenderedImage {
	width: number;
	height: number;
	asPng: () => Buffer;
}

interface ResvgModule {
	Resvg: new (svg: string | Buffer, options?: Record<string, unknown>) => {
		render: () => ResvgRenderedImage;
	};
	renderAsync?: (svg: string | Buffer, options?: Record<string, unknown>) => Promise<ResvgRenderedImage>;
}

let cachedResvg: ResvgModule | null | undefined;

function loadResvg(): ResvgModule | null {
	if (cachedResvg !== undefined) return cachedResvg;
	try {
		const mod = localRequire("@resvg/resvg-js") as ResvgModule;
		if (mod && typeof mod.Resvg === "function") {
			cachedResvg = mod;
			return mod;
		}
	} catch {
		// Fall through.
	}
	cachedResvg = null;
	return null;
}

interface FontSet {
	latinFiles: string[];
	cjkFiles: string[];
	latinFamily: string;
	cjkFamily: string;
}

let cachedFonts: FontSet | undefined;

function discoverFonts(): FontSet {
	if (cachedFonts) return cachedFonts;

	const latinCandidates: Array<{ path: string; family: string }> = [
		{ path: "/System/Library/Fonts/SFNS.ttf", family: "SF Pro" },
		{ path: "/System/Library/Fonts/Helvetica.ttc", family: "Helvetica" },
		{ path: "/System/Library/Fonts/Supplemental/Arial.ttf", family: "Arial" },
		{ path: "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", family: "DejaVu Sans" },
		{ path: "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf", family: "Liberation Sans" },
		{ path: "/usr/share/fonts/TTF/DejaVuSans.ttf", family: "DejaVu Sans" },
		{ path: "/mnt/c/Windows/Fonts/segoeui.ttf", family: "Segoe UI" },
		{ path: "C:\\Windows\\Fonts\\segoeui.ttf", family: "Segoe UI" },
	];

	const cjkCandidates: Array<{ path: string; family: string; boldPath?: string }> = [
		{ path: "/System/Library/Fonts/Hiragino Sans GB.ttc", family: "Hiragino Sans GB" },
		{ path: "/System/Library/Fonts/STHeiti Light.ttc", family: "STHeiti" },
		{ path: "/System/Library/Fonts/Supplemental/Arial Unicode.ttf", family: "Arial Unicode MS" },
		{ path: "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", family: "Noto Sans CJK SC" },
		{ path: "/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc", family: "Noto Sans CJK SC" },
		{ path: "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc", family: "Noto Sans CJK SC" },
		{ path: "/usr/share/fonts/truetype/wqy/wqy-microhei.ttc", family: "WenQuanYi Micro Hei" },
		{ path: "/mnt/c/Windows/Fonts/msyh.ttc", family: "Microsoft YaHei", boldPath: "/mnt/c/Windows/Fonts/msyhbd.ttc" },
		{ path: "/mnt/c/Windows/Fonts/simhei.ttf", family: "SimHei" },
		{ path: "C:\\Windows\\Fonts\\msyh.ttc", family: "Microsoft YaHei", boldPath: "C:\\Windows\\Fonts\\msyhbd.ttc" },
	];

	const latinFound = latinCandidates.find((c) => existsSync(c.path));
	const cjkFound = cjkCandidates.find((c) => existsSync(c.path));
	const cjkFiles: string[] = [];
	if (cjkFound) {
		cjkFiles.push(cjkFound.path);
		if (cjkFound.boldPath && existsSync(cjkFound.boldPath)) {
			cjkFiles.push(cjkFound.boldPath);
		}
	}

	cachedFonts = {
		latinFiles: latinFound ? [latinFound.path] : [],
		cjkFiles,
		latinFamily: latinFound?.family ?? "sans-serif",
		cjkFamily: cjkFound?.family ?? latinFound?.family ?? "sans-serif",
	};
	return cachedFonts;
}

function hasNonAsciiText(text: string): boolean {
	return /[^\x00-\x7f]/.test(text);
}

function buildResvgFontOption(needsCjk: boolean): Record<string, unknown> {
	const fonts = discoverFonts();
	if (needsCjk && fonts.cjkFiles.length > 0) {
		return {
			loadSystemFonts: false,
			fontFiles: [...fonts.cjkFiles, ...fonts.latinFiles],
			defaultFontFamily: fonts.cjkFamily,
		};
	}
	if (!needsCjk && fonts.latinFiles.length > 0) {
		return {
			loadSystemFonts: false,
			fontFiles: fonts.latinFiles,
			defaultFontFamily: fonts.latinFamily,
		};
	}
	return { loadSystemFonts: true };
}

// ============================================================================
// Disk & memory PNG cache
// ============================================================================

function getCacheDir(): string {
	return join(homedir(), ".pi", "cache", "pi-markdown-render", RENDER_VERSION);
}

function hashCacheKey(key: string): string {
	return createHash("sha256").update(key).digest("hex").slice(0, 32);
}

function putMemoryCache(key: string, entry: CachedPng): void {
	if (pngMemoryCache.has(key)) {
		pngMemoryCache.delete(key);
	}
	pngMemoryCache.set(key, entry);
	if (pngMemoryCache.size > MAX_MEMORY_CACHE) {
		const oldest = pngMemoryCache.keys().next().value;
		if (oldest !== undefined) pngMemoryCache.delete(oldest);
	}
}

/**
 * Oversampling factor for PNG rasterization relative to `getCellDimensions()`.
 * - Terminals reporting 1x logical cell metrics (e.g. default 9x18 or iTerm2): 2x for Retina sharpness.
 * - Terminals reporting 2x+ physical cell metrics via CSI 16t (e.g. Rex/Kitty/Ghostty on Retina): 1.25x
 *   so strokes and CJK text stay crisp without halving logical display size.
 */
function getRasterOversample(cellHeightPx: number): number {
	return cellHeightPx < 28 ? 2 : 1.25;
}

function readCachedPng(key: string, displayWidthPx: number): CachedPng | undefined {
	const mem = pngMemoryCache.get(key);
	if (mem) return mem;

	try {
		const path = join(getCacheDir(), `${hashCacheKey(key)}.png`);
		if (!existsSync(path)) return undefined;
		const buf = readFileSync(path);
		const base64 = buf.toString("base64");
		const dims = getPngDimensions(base64);
		if (!dims) return undefined;
		const entry: CachedPng = {
			base64,
			widthPx: dims.widthPx,
			heightPx: dims.heightPx,
			imageId: allocateImageId(),
			displayWidthPx,
		};
		putMemoryCache(key, entry);
		return entry;
	} catch {
		return undefined;
	}
}

function storeCachedPng(
	key: string,
	pngBuffer: Buffer,
	widthPx: number,
	heightPx: number,
	displayWidthPx: number,
): CachedPng {
	const base64 = pngBuffer.toString("base64");
	const entry: CachedPng = {
		base64,
		widthPx,
		heightPx,
		imageId: allocateImageId(),
		displayWidthPx,
	};
	putMemoryCache(key, entry);
	try {
		const dir = getCacheDir();
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, `${hashCacheKey(key)}.png`), pngBuffer);
	} catch {
		// Disk cache is best-effort only.
	}
	return entry;
}

// ============================================================================
// Terminal image emission helper
// ============================================================================

function formatTerminalImageLines(
	entry: CachedPng,
	maxWidthCells: number,
	maxHeightCells: number | undefined,
	indentCols: number,
): { lines: string[]; columns: number; rows: number } | null {
	const caps = getCapabilities();
	if (!caps.images) return null;

	const cell = getCellDimensions();
	const safeMaxWidth = Math.max(4, Math.floor(maxWidthCells));
	const naturalCols = Math.max(4, Math.ceil(entry.displayWidthPx / Math.max(1, cell.widthPx)));
	const targetCols = Math.min(safeMaxWidth, naturalCols);

	const rendered = renderImage(
		entry.base64,
		{ widthPx: entry.widthPx, heightPx: entry.heightPx },
		{
			maxWidthCells: targetCols,
			maxHeightCells,
			imageId: entry.imageId,
			moveCursor: false,
		},
	);
	if (!rendered) return null;

	const indent = indentCols > 0 ? " ".repeat(indentCols) : "";
	let lines: string[];
	if (caps.images === "kitty") {
		lines = [`${indent}${rendered.sequence}`];
		for (let i = 1; i < rendered.rows; i++) {
			lines.push("");
		}
	} else {
		lines = [];
		for (let i = 1; i < rendered.rows; i++) {
			lines.push("");
		}
		const moveUp = rendered.rows > 1 ? `\x1b[${rendered.rows - 1}A` : "";
		lines.push(`${moveUp}${indent}${rendered.sequence}`);
	}

	return { lines, columns: rendered.columns, rows: rendered.rows };
}

// ============================================================================
// Display Math -> SVG -> PNG -> Terminal Image
// ============================================================================

const ASCII_SCRIPT_FALLBACK_RE = /\^\(|\_\(|(?<![\\])\^[A-Za-z0-9\u4e00-\u9fff]|_[A-Za-z0-9\u4e00-\u9fff]/;
const COMPLEX_TEX_CONSTRUCT_RE =
	/\\(?:underbrace|overbrace|begin\{|xrightarrow|xleftarrow|stackrel|overset|underset|binom|dbinom|cfrac)\b/;

/**
 * Decide whether a display math block should render as a Kitty/iTerm2 PNG image.
 * - `off`: never
 * - `always`: whenever the terminal supports inline images
 * - `auto`: when Unicode rendering failed, degraded from 2D due to width, fell back to
 *   ASCII `^(...)`/`_(...)` scripts, or uses complex multi-level TeX constructs
 */
export function shouldUseMathImage(
	texSource: string,
	unicodeRendered: EnhancedLatexResult | undefined,
	mode: ImageRenderMode,
): boolean {
	if (mode === "off") return false;
	if (!supportsTerminalImages()) return false;
	if (mode === "always") return true;

	if (!unicodeRendered) return true;
	if (unicodeRendered.degradedFrom2D) return true;
	if (ASCII_SCRIPT_FALLBACK_RE.test(unicodeRendered.text)) return true;
	if (COMPLEX_TEX_CONSTRUCT_RE.test(texSource)) return true;
	return false;
}

function buildMathSvgDocument(
	mjx: MathJaxRunner,
	texSource: string,
	palette: GraphicsPalette,
	cellHeightPx: number,
	rasterOversample: number,
): { svg: string; pxW: number; pxH: number; displayW: number; needsCjk: boolean } | null {
	let rawSvg = mjx.convertToSvg(texSource, true);
	if (rawSvg.includes("data-mjx-error")) {
		const normalized = normalizeLatex(texSource);
		if (normalized !== texSource) {
			rawSvg = mjx.convertToSvg(normalized, true);
		}
	}
	if (!rawSvg || !rawSvg.includes("<svg")) return null;

	const vbMatch = /viewBox="([^"]+)"/.exec(rawSvg);
	if (!vbMatch) return null;
	const parts = vbMatch[1]!.trim().split(/\s+/).map(Number);
	if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return null;
	const [minX, minY, vbW, vbH] = parts as [number, number, number, number];
	if (vbW <= 0 || vbH <= 0) return null;

	// MathJax SVG uses 1000 units per em. Scale 1em to ~1.15x terminal cell height so main
	// math symbols match prose readability and nested sub/superscripts remain crisp.
	// Rasterize independently of viewport column width so window/sidebar resizes hit cache
	// and scale smoothly in the terminal without re-rendering or changing image IDs.
	const emInCellPx = Math.max(18, cellHeightPx * 1.15);
	const baseDisplayScale = emInCellPx / 1000;
	const displayPadX = Math.max(12, Math.round(cellHeightPx * 0.65));
	const displayPadY = Math.max(8, Math.round(cellHeightPx * 0.42));
	const idealDisplayW = vbW * baseDisplayScale + displayPadX * 2;
	const displayScale =
		idealDisplayW > MAX_PNG_WIDTH_PX
			? (MAX_PNG_WIDTH_PX - displayPadX * 2) / Math.max(1, vbW)
			: baseDisplayScale;

	const displayW = Math.max(48, Math.round(vbW * displayScale + displayPadX * 2));
	const displayH = Math.max(28, Math.round(vbH * displayScale + displayPadY * 2));

	const effectiveOversample = Math.min(rasterOversample, MAX_PNG_WIDTH_PX / Math.max(1, displayW));
	const padX = Math.round(displayPadX * effectiveOversample);
	const padY = Math.round(displayPadY * effectiveOversample);
	const svgScale = displayScale * effectiveOversample;
	const pxW = Math.max(48, Math.round(displayW * effectiveOversample));
	const pxH = Math.max(28, Math.round(displayH * effectiveOversample));
	const radius = Math.max(6, Math.round(cellHeightPx * 0.28 * effectiveOversample));

	const mathFg = palette.isDark ? mixHex(palette.fg, "#ffffff", 75) : palette.fg;
	const inner = rawSvg
		.replace(/^<svg[^>]*>/, "")
		.replace(/<\/svg>$/, "")
		.replace(/currentColor/g, mathFg);

	const fonts = discoverFonts();
	const needsCjk = hasNonAsciiText(texSource);
	const fontFamily = needsCjk ? fonts.cjkFamily : fonts.latinFamily;

	const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${pxW}" height="${pxH}" viewBox="0 0 ${pxW} ${pxH}"><rect width="100%" height="100%" rx="${radius}" fill="${palette.bg}"/><g transform="translate(${padX}, ${padY}) scale(${svgScale}) translate(${-minX}, ${-minY})" style="color:${mathFg};fill:${mathFg};font-family:'${fontFamily}',sans-serif">${inner}</g></svg>`;

	return { svg, pxW, pxH, displayW, needsCjk };
}

export interface MathImageOptions {
	maxWidthCells: number;
	maxHeightCells?: number;
	palette: GraphicsPalette;
	indentCols?: number;
}

export function renderMathImage(texSource: string, options: MathImageOptions): TerminalImageOutcome {
	if (!supportsTerminalImages()) return { status: "unavailable" };

	const trimmed = texSource.trim();
	if (!trimmed) return { status: "unavailable" };

	const cell = getCellDimensions();
	const cellH = Math.max(1, cell.heightPx);
	const rasterOversample = getRasterOversample(cellH);
	const maxWidthCells = Math.max(8, Math.floor(options.maxWidthCells));
	const cacheKey = `math|${RENDER_VERSION}|${options.palette.key}|${cellH}|${trimmed}`;

	// Fast hit: memory or disk cache.
	let cached = pngMemoryCache.get(cacheKey);
	if (!cached) {
		const diskHit = readCachedPng(cacheKey, 0);
		if (diskHit) {
			diskHit.displayWidthPx =
				diskHit.widthPx >= MAX_PNG_WIDTH_PX
					? MAX_PNG_WIDTH_PX
					: Math.round(diskHit.widthPx / rasterOversample);
			cached = diskHit;
		}
	}

	if (!cached) {
		const mjx = loadMathJax();
		const resvgMod = loadResvg();
		if (!mjx || !resvgMod) return { status: "unavailable" };

		try {
			const built = buildMathSvgDocument(mjx, trimmed, options.palette, cellH, rasterOversample);
			if (!built) return { status: "unavailable" };

			const resvg = new resvgMod.Resvg(built.svg, {
				font: buildResvgFontOption(built.needsCjk),
			});
			const rendered = resvg.render();
			const png = rendered.asPng();
			cached = storeCachedPng(cacheKey, png, rendered.width, rendered.height, built.displayW);
		} catch {
			return { status: "unavailable" };
		}
	}

	const formatted = formatTerminalImageLines(
		cached,
		maxWidthCells,
		options.maxHeightCells ?? 24,
		options.indentCols ?? 0,
	);
	if (!formatted) return { status: "unavailable" };
	return { status: "ready", ...formatted };
}

// ============================================================================
// Mermaid -> SVG (beautiful-mermaid) -> PNG (resvg) -> Terminal Image
// ============================================================================

/**
 * Resolve CSS custom properties (`var(--_*)`) and `color-mix()` produced by
 * `beautiful-mermaid` into concrete hex colors so `resvg` renders them faithfully.
 */
export function resolveBeautifulMermaidSvg(svg: string, palette: GraphicsPalette): string {
	const { bg, fg, accent, muted, border, surface, isDark } = palette;
	const crispFg = isDark ? mixHex(fg, "#ffffff", 70) : fg;
	const crispBorder = isDark ? mixHex(crispFg, bg, 42) : mixHex(fg, bg, 40);
	const crispLine = isDark ? mixHex(crispFg, bg, 72) : mixHex(fg, bg, 62);
	const nodeFill = isDark ? mixHex(crispFg, bg, 11) : surface;
	const vars: Record<string, string> = {
		"--bg": bg,
		"--fg": crispFg,
		"--accent": accent,
		"--muted": muted,
		"--border": crispBorder,
		"--surface": nodeFill,
		"--_text": crispFg,
		"--_text-sec": mixHex(crispFg, bg, isDark ? 88 : 82),
		"--_text-muted": mixHex(crispFg, bg, isDark ? 68 : 60),
		"--_text-faint": mixHex(crispFg, bg, 40),
		"--_line": crispLine,
		"--_arrow": accent,
		"--_node-fill": nodeFill,
		"--_node-stroke": crispBorder,
		"--_group-fill": mixHex(crispFg, bg, isDark ? 4 : 3),
		"--_group-hdr": mixHex(crispFg, bg, isDark ? 12 : 9),
		"--_inner-stroke": mixHex(crispFg, bg, 24),
		"--_key-badge": mixHex(crispFg, bg, 14),
	};

	let out = svg.replace(/@import\s+url\([^)]*\);?/g, "");
	out = out.replace(/var\((--[a-zA-Z0-9_-]+)(?:,\s*[^)]+)?\)/g, (_m, name: string) => vars[name] ?? crispFg);
	// Slightly thicken hairline strokes and strengthen node text weight for crisp terminal legibility.
	out = out.replace(/stroke-width="0\.75"/g, 'stroke-width="1.2"');
	out = out.replace(/stroke-width="1"/g, 'stroke-width="1.35"');
	out = out.replace(/font-weight="500"/g, 'font-weight="600"');
	out = out.replace(/(<svg\b[^>]*>)/, `$1<rect width="100%" height="100%" rx="8" fill="${bg}"/>`);
	return out;
}

function extractSvgCssDimensions(svg: string): { width: number; height: number } | null {
	const vb = /viewBox="([^"]+)"/.exec(svg)?.[1];
	if (vb) {
		const parts = vb.trim().split(/\s+/).map(Number);
		if (parts.length === 4 && parts[2]! > 0 && parts[3]! > 0) {
			return { width: parts[2]!, height: parts[3]! };
		}
	}
	const w = Number(/\bwidth="([\d.]+)"/.exec(svg)?.[1]);
	const h = Number(/\bheight="([\d.]+)"/.exec(svg)?.[1]);
	if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
		return { width: w, height: h };
	}
	return null;
}

/**
 * Returns true if a `marked` fenced code token has a closing fence line,
 * avoiding heavy SVG->PNG rasterization on half-streamed Mermaid blocks.
 */
export function isClosedCodeFence(raw: string | undefined): boolean {
	if (!raw) return true;
	const trimmedEnd = raw.replace(/\r?\n$/, "");
	const firstNl = trimmedEnd.indexOf("\n");
	if (firstNl < 0) return false;
	const openLine = trimmedEnd.slice(0, firstNl);
	const openMatch = /^ {0,3}(`{3,}|~{3,})/.exec(openLine);
	if (!openMatch) return true;
	const lastNl = trimmedEnd.lastIndexOf("\n");
	const closeLine = trimmedEnd.slice(lastNl + 1);
	const closeMatch = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(closeLine);
	if (!closeMatch) return false;
	return closeMatch[1]![0] === openMatch[1]![0] && closeMatch[1]!.length >= openMatch[1]!.length;
}

export interface MermaidImageOptions {
	maxWidthCells: number;
	maxHeightCells?: number;
	palette: GraphicsPalette;
	indentCols?: number;
	/** When provided and rasterization needs CJK fonts, run off-thread and invoke when ready. */
	onReady?: () => void;
}

export function renderMermaidImage(
	code: string,
	lang: string | undefined,
	options: MermaidImageOptions,
): TerminalImageOutcome {
	if (!supportsTerminalImages()) return { status: "unavailable" };

	const src = normalizeMermaidSource(code, lang);
	if (!src) return { status: "unavailable" };

	const cell = getCellDimensions();
	const cellW = Math.max(1, cell.widthPx);
	const cellH = Math.max(1, cell.heightPx);
	const rasterOversample = getRasterOversample(cellH);
	const maxWidthCells = Math.max(12, Math.floor(options.maxWidthCells));
	// Key independently of viewport column width so opening/closing sidebars or resizing
	// the window hits cache instantly (never flashing back to `pending` / code box) and
	// reuses the same Kitty image ID while `formatTerminalImageLines` scales cleanly.
	const cacheKey = `mermaid|${RENDER_VERSION}|${options.palette.key}|${cellH}|${src}`;
	if (failedImageKeys.has(cacheKey)) return { status: "unavailable" };

	let cached = pngMemoryCache.get(cacheKey);
	if (!cached) {
		const diskHit = readCachedPng(cacheKey, 0);
		if (diskHit) {
			diskHit.displayWidthPx =
				diskHit.widthPx >= MAX_PNG_WIDTH_PX
					? MAX_PNG_WIDTH_PX
					: Math.round(diskHit.widthPx / rasterOversample);
			cached = diskHit;
		}
	}

	if (!cached) {
		const resvgMod = loadResvg();
		if (!resvgMod) return { status: "unavailable" };

		const fonts = discoverFonts();
		const needsCjk = hasNonAsciiText(src);
		const fontFamily = needsCjk ? fonts.cjkFamily : fonts.latinFamily;

		let resolvedSvg: string;
		let targetPngWidth: number;
		let displayWidthPx: number;
		try {
			const rawSvg = renderMermaidSVG(src, {
				bg: options.palette.bg,
				fg: options.palette.fg,
				accent: options.palette.accent,
				muted: options.palette.muted,
				border: options.palette.border,
				surface: options.palette.surface,
				font: fontFamily,
				padding: 16,
				nodeSpacing: 14,
				layerSpacing: 26,
				componentSpacing: 14,
			});
			resolvedSvg = resolveBeautifulMermaidSvg(rawSvg, options.palette);
			const dims = extractSvgCssDimensions(resolvedSvg);
			// beautiful-mermaid lays out node labels at 13 SVG units. Map 13 units -> ~0.72 * cellH
			// so compact diagrams match terminal prose readability and wide diagrams fill the card.
			const svgToCellPx = (cellH * 0.72) / 13;
			const idealDisplayW = dims ? Math.round(dims.width * svgToCellPx) : Math.round(cellW * 120);
			displayWidthPx = Math.min(MAX_PNG_WIDTH_PX, Math.max(Math.round(cellW * 16), idealDisplayW));
			targetPngWidth = Math.min(
				MAX_PNG_WIDTH_PX,
				Math.max(480, Math.round(displayWidthPx * rasterOversample)),
			);
		} catch {
			markImageFailed(cacheKey);
			return { status: "unavailable" };
		}

		const resvgOpts = {
			fitTo: { mode: "width", value: targetPngWidth },
			font: buildResvgFontOption(needsCjk),
		};

		// Offload heavier CJK Mermaid rasterization to resvg's worker thread when a UI refresh hook exists.
		if (needsCjk && options.onReady && typeof resvgMod.renderAsync === "function") {
			let callbacks = inFlightCallbacks.get(cacheKey);
			if (!callbacks) {
				callbacks = new Set();
				inFlightCallbacks.set(cacheKey, callbacks);
				callbacks.add(options.onReady);
				void resvgMod
					.renderAsync(resolvedSvg, resvgOpts)
					.then((rendered) => {
						const png = rendered.asPng();
						storeCachedPng(cacheKey, png, rendered.width, rendered.height, displayWidthPx);
					})
					.catch(() => {
						markImageFailed(cacheKey);
					})
					.finally(() => {
						const pending = inFlightCallbacks.get(cacheKey);
						inFlightCallbacks.delete(cacheKey);
						if (pending) {
							for (const cb of pending) cb();
						}
					});
			} else {
				callbacks.add(options.onReady);
			}
			return { status: "pending" };
		}

		try {
			const resvg = new resvgMod.Resvg(resolvedSvg, resvgOpts);
			const rendered = resvg.render();
			const png = rendered.asPng();
			cached = storeCachedPng(cacheKey, png, rendered.width, rendered.height, displayWidthPx);
		} catch {
			markImageFailed(cacheKey);
			return { status: "unavailable" };
		}
	}

	const defaultMaxRows = Math.min(48, Math.max(18, Math.round(maxWidthCells * 0.55)));
	const formatted = formatTerminalImageLines(
		cached,
		maxWidthCells,
		options.maxHeightCells ?? defaultMaxRows,
		options.indentCols ?? 0,
	);
	if (!formatted) return { status: "unavailable" };
	return { status: "ready", ...formatted };
}

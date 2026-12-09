import {
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi,
	type MarkdownTheme,
} from "@earendil-works/pi-tui";
import {
	languageLabel,
	MIN_BOX_WIDTH,
	renderFrame,
	type BoxButton,
	type FrameLine,
	type TitleSuffix,
} from "./box.ts";

export interface DiffThemeLike {
	appearance?: "dark" | "light";
	fg?: (color: string, text: string) => string;
	bg?: (color: string, text: string) => string;
	bold?: (text: string) => string;
	italic?: (text: string) => string;
	getFgAnsi?: (color: string) => string;
	getBgAnsi?: (color: string) => string;
	getColorMode?: () => string;
}

export interface DiffPalette {
	addRowBgAnsi: string;
	removeRowBgAnsi: string;
	hunkRowBgAnsi: string;
	addEmphasisBgAnsi: string;
	removeEmphasisBgAnsi: string;
	outerBgAnsi: string;
	addFg: (text: string) => string;
	removeFg: (text: string) => string;
	contextFg: (text: string) => string;
	codeFg: (text: string) => string;
	hunkFg: (text: string) => string;
	mutedFg: (text: string) => string;
	dimFg: (text: string) => string;
	bold: (text: string) => string;
	italic: (text: string) => string;
}

export type DiffLineKind =
	| "file-header"
	| "hunk"
	| "add"
	| "remove"
	| "context"
	| "no-newline";

export interface ParsedDiffLine {
	kind: DiffLineKind;
	raw: string;
	/** Code content with leading `+` / `-` / ` ` diff marker stripped (for add/remove/context). */
	content: string;
	oldLine?: number;
	newLine?: number;
	/** File index (for multi-file syntax highlighting). */
	fileIndex: number;
	/** For hunk headers: the `@@ ... @@` range portion. */
	hunkRange?: string;
	/** For hunk headers: optional trailing context (e.g. function signature). */
	hunkContext?: string;
	/** For `---` / `+++` file headers: marker prefix. */
	headerMarker?: "---" | "+++";
}

export interface ParsedDiffFile {
	path?: string;
	lang?: string;
}

export interface ParsedDiff {
	lines: ParsedDiffLine[];
	files: ParsedDiffFile[];
	hasLineNumbers: boolean;
	maxOldLine: number;
	maxNewLine: number;
	addedCount: number;
	removedCount: number;
}

export interface DiffSpan {
	start: number;
	end: number;
}

export interface DiffRenderOptions {
	code: string;
	lang?: string;
	width: number;
	theme: MarkdownTheme;
	piTheme?: DiffThemeLike;
	buttons?: BoxButton[];
	styleTitle?: (text: string) => string;
	preserveOuterBg?: boolean;
	outerBgAnsi?: string;
}

const DIFF_LANGS = new Set(["diff", "patch", "udiff", "unified"]);

const EXT_TO_LANG: Record<string, string> = {
	ts: "typescript",
	tsx: "typescript",
	mts: "typescript",
	cts: "typescript",
	js: "javascript",
	jsx: "javascript",
	mjs: "javascript",
	cjs: "javascript",
	py: "python",
	pyi: "python",
	rb: "ruby",
	rs: "rust",
	go: "go",
	java: "java",
	kt: "kotlin",
	kts: "kotlin",
	swift: "swift",
	dart: "dart",
	groovy: "groovy",
	gradle: "groovy",
	nix: "nix",
	c: "c",
	h: "c",
	cpp: "cpp",
	cc: "cpp",
	cxx: "cpp",
	hpp: "cpp",
	hh: "cpp",
	cs: "csharp",
	php: "php",
	sh: "bash",
	bash: "bash",
	zsh: "bash",
	fish: "fish",
	ps1: "powershell",
	sql: "sql",
	html: "html",
	htm: "html",
	css: "css",
	scss: "scss",
	sass: "sass",
	less: "less",
	json: "json",
	jsonc: "json",
	yaml: "yaml",
	yml: "yaml",
	toml: "toml",
	xml: "xml",
	svg: "xml",
	md: "markdown",
	markdown: "markdown",
	lua: "lua",
	perl: "perl",
	pl: "perl",
	r: "r",
	scala: "scala",
	clj: "clojure",
	ex: "elixir",
	exs: "elixir",
	erl: "erlang",
	hs: "haskell",
	ml: "ocaml",
	vim: "vim",
	graphql: "graphql",
	gql: "graphql",
	proto: "protobuf",
	tf: "hcl",
	hcl: "hcl",
	vue: "html",
	svelte: "html",
};

const FILE_META_PREFIXES = [
	"index ",
	"old mode ",
	"new mode ",
	"deleted file mode ",
	"new file mode ",
	"rename from ",
	"rename to ",
	"copy from ",
	"copy to ",
	"similarity index ",
	"dissimilarity index ",
	"Binary files ",
	"GIT binary patch",
] as const;

const HUNK_RE = /^(@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@)(.*)$/;
const COMBINED_HUNK_RE = /^(@@@+[^@]+@@@+)(.*)$/;
const ANSI_SGR_RE = /\x1b\[([0-9;]*)m/g;

type Rgb = [number, number, number];

// ============================================================================
// Language detection helpers
// ============================================================================

export function isDiffLang(lang: string | undefined): boolean {
	if (!lang) return false;
	return DIFF_LANGS.has(languageLabel(lang).toLowerCase());
}

export function extractDiffSubLang(lang: string | undefined): string | undefined {
	if (!lang) return undefined;
	const parts = lang.trim().split(/\s+/);
	if (parts.length < 2) return undefined;
	const candidate = parts[1]!;
	if (!candidate || candidate.includes("=")) return undefined;
	return candidate;
}

export function detectLanguageFromPath(filePath: string | undefined): string | undefined {
	if (!filePath) return undefined;
	const cleaned = filePath.replace(/^["']|["']$/g, "").trim();
	if (!cleaned || cleaned === "/dev/null") return undefined;
	const base = cleaned.split("/").pop()?.toLowerCase() ?? "";
	if (!base) return undefined;
	if (base === "dockerfile" || base.startsWith("dockerfile.")) return "dockerfile";
	if (base === "makefile" || base === "gnumakefile") return "makefile";
	if (base === "cmakelists.txt") return "cmake";
	const dot = base.lastIndexOf(".");
	if (dot <= 0 || dot === base.length - 1) return undefined;
	return EXT_TO_LANG[base.slice(dot + 1)];
}

function cleanDiffPath(rawPath: string): string | undefined {
	let path = rawPath.trim();
	// Strip optional timestamp after tab (unified diff `--- foo.ts\t2026-01-01 ...`).
	const tabIdx = path.indexOf("\t");
	if (tabIdx >= 0) path = path.slice(0, tabIdx).trim();
	path = path.replace(/^["']|["']$/g, "");
	if (!path || path === "/dev/null") return undefined;
	if (path.startsWith("a/") || path.startsWith("b/")) {
		path = path.slice(2);
	}
	return path || undefined;
}

// ============================================================================
// ANSI & theme palette helpers
// ============================================================================

function isEffectiveBgAnsi(ansi: string | undefined): ansi is string {
	return Boolean(ansi) && ansi !== "\x1b[49m" && ansi !== "\x1b[0m";
}

function parseAnsiRgb(ansi: string | undefined): Rgb | undefined {
	if (!ansi) return undefined;
	const match = /\x1b\[(?:38|48);2;(\d+);(\d+);(\d+)m/.exec(ansi);
	if (!match) return undefined;
	return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function rgbToBgAnsi([r, g, b]: Rgb): string {
	const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
	return `\x1b[48;2;${clamp(r)};${clamp(g)};${clamp(b)}m`;
}

function mixRgb(base: Rgb, accent: Rgb, ratio: number): Rgb {
	const t = Math.max(0, Math.min(1, ratio));
	return [
		base[0] * (1 - t) + accent[0] * t,
		base[1] * (1 - t) + accent[1] * t,
		base[2] * (1 - t) + accent[2] * t,
	];
}

function relativeLuminance([r, g, b]: Rgb): number {
	return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

function tryThemeFg(
	piTheme: DiffThemeLike | undefined,
	tokens: readonly string[],
	fallback: (text: string) => string,
): (text: string) => string {
	if (piTheme && typeof piTheme.fg === "function") {
		for (const token of tokens) {
			try {
				const probe = piTheme.fg(token, "x");
				if (probe && probe.includes("x")) {
					return (text: string) => piTheme.fg!(token, text);
				}
			} catch {
				// Try next fallback token.
			}
		}
	}
	return fallback;
}

function tryThemeBgAnsi(
	piTheme: DiffThemeLike | undefined,
	tokens: readonly string[],
): string {
	if (piTheme && typeof piTheme.getBgAnsi === "function") {
		for (const token of tokens) {
			try {
				const ansi = piTheme.getBgAnsi(token);
				if (isEffectiveBgAnsi(ansi)) return ansi;
			} catch {
				// Try next fallback token.
			}
		}
	}
	return "";
}

function tryThemeFgAnsi(
	piTheme: DiffThemeLike | undefined,
	tokens: readonly string[],
): string {
	if (piTheme && typeof piTheme.getFgAnsi === "function") {
		for (const token of tokens) {
			try {
				const ansi = piTheme.getFgAnsi(token);
				if (ansi && ansi !== "\x1b[39m" && ansi !== "\x1b[0m") return ansi;
			} catch {
				// Try next fallback token.
			}
		}
	}
	return "";
}

function detectDarkAppearance(piTheme?: DiffThemeLike, mdTheme?: MarkdownTheme): boolean {
	if (piTheme?.appearance === "dark") return true;
	if (piTheme?.appearance === "light") return false;
	const textAnsi = tryThemeFgAnsi(piTheme, ["text"]);
	const textRgb = parseAnsiRgb(textAnsi);
	if (textRgb) return relativeLuminance(textRgb) >= 0.45;
	if (mdTheme && typeof mdTheme.codeBlock === "function") {
		const probeRgb = parseAnsiRgb(mdTheme.codeBlock("x"));
		if (probeRgb) return relativeLuminance(probeRgb) >= 0.45;
	}
	return true;
}

export function resolveDiffPalette(
	piTheme?: DiffThemeLike,
	mdTheme?: MarkdownTheme,
	options: { preserveOuterBg?: boolean; outerBgAnsi?: string } = {},
): DiffPalette {
	const isDark = detectDarkAppearance(piTheme, mdTheme);
	const is16Color = piTheme?.getColorMode?.() === "16color";

	const fallbackCode = (t: string) =>
		typeof mdTheme?.codeBlock === "function" ? mdTheme.codeBlock(t) : t;
	const fallbackMuted = (t: string) =>
		typeof mdTheme?.quote === "function"
			? mdTheme.quote(t)
			: typeof mdTheme?.codeBlockBorder === "function"
				? mdTheme.codeBlockBorder(t)
				: t;
	const fallbackHeading = (t: string) =>
		typeof mdTheme?.heading === "function" ? mdTheme.heading(t) : t;

	const addFg = tryThemeFg(
		piTheme,
		["toolDiffAdded", "success"],
		isDark
			? (t) => `\x1b[38;2;55;179;74m${t}\x1b[39m`
			: (t) => `\x1b[38;2;0;90;22m${t}\x1b[39m`,
	);
	const removeFg = tryThemeFg(
		piTheme,
		["toolDiffRemoved", "error"],
		isDark
			? (t) => `\x1b[38;2;255;110;98m${t}\x1b[39m`
			: (t) => `\x1b[38;2;168;20;23m${t}\x1b[39m`,
	);
	const contextFg = tryThemeFg(piTheme, ["toolDiffContext", "muted"], fallbackMuted);
	const codeFg = tryThemeFg(piTheme, ["text"], fallbackCode);
	const hunkFg = tryThemeFg(piTheme, ["accent"], fallbackHeading);
	const mutedFg = tryThemeFg(piTheme, ["muted"], fallbackMuted);
	const dimFg = tryThemeFg(
		piTheme,
		["dim", "muted"],
		typeof mdTheme?.codeBlockBorder === "function"
			? (t) => mdTheme.codeBlockBorder(t)
			: fallbackMuted,
	);
	const bold =
		typeof piTheme?.bold === "function"
			? (t: string) => piTheme.bold!(t)
			: typeof mdTheme?.bold === "function"
				? (t: string) => mdTheme.bold(t)
				: (t: string) => `\x1b[1m${t}\x1b[22m`;
	const italic =
		typeof piTheme?.italic === "function"
			? (t: string) => piTheme.italic!(t)
			: typeof mdTheme?.italic === "function"
				? (t: string) => mdTheme.italic(t)
				: (t: string) => `\x1b[3m${t}\x1b[23m`;

	// Resolve outer background when inside an enclosing background (e.g. userMessageBg).
	const outerBgAnsi = options.preserveOuterBg
		? isEffectiveBgAnsi(options.outerBgAnsi)
			? options.outerBgAnsi
			: tryThemeBgAnsi(piTheme, ["userMessageBg", "customMessageBg"])
		: "";

	// Cannot safely use inner row backgrounds if preserveOuterBg is true without knowing how to restore outer bg.
	const canPaintRowBg = !is16Color && (!options.preserveOuterBg || Boolean(outerBgAnsi));

	let addRowBgAnsi = "";
	let removeRowBgAnsi = "";
	let hunkRowBgAnsi = "";
	let addEmphasisBgAnsi = "";
	let removeEmphasisBgAnsi = "";

	if (canPaintRowBg) {
		addRowBgAnsi = tryThemeBgAnsi(piTheme, ["toolSuccessBg"]);
		removeRowBgAnsi = tryThemeBgAnsi(piTheme, ["toolErrorBg"]);
		hunkRowBgAnsi = tryThemeBgAnsi(piTheme, ["toolPendingBg", "selectedBg"]);

		const addFgRgb =
			parseAnsiRgb(tryThemeFgAnsi(piTheme, ["toolDiffAdded", "success"])) ??
			(isDark ? [55, 179, 74] : [0, 90, 22]);
		const removeFgRgb =
			parseAnsiRgb(tryThemeFgAnsi(piTheme, ["toolDiffRemoved", "error"])) ??
			(isDark ? [255, 110, 98] : [168, 20, 23]);
		const canvasRgb: Rgb = isDark ? [16, 20, 28] : [255, 255, 255];

		// If the active theme leaves toolSuccessBg / toolErrorBg empty, synthesize a subtle theme-aligned tint.
		if (!addRowBgAnsi) {
			addRowBgAnsi = rgbToBgAnsi(mixRgb(canvasRgb, addFgRgb, isDark ? 0.16 : 0.14));
		}
		if (!removeRowBgAnsi) {
			removeRowBgAnsi = rgbToBgAnsi(mixRgb(canvasRgb, removeFgRgb, isDark ? 0.16 : 0.14));
		}
		if (!hunkRowBgAnsi) {
			const accentRgb =
				parseAnsiRgb(tryThemeFgAnsi(piTheme, ["accent"])) ??
				(isDark ? [79, 158, 255] : [0, 88, 173]);
			hunkRowBgAnsi = rgbToBgAnsi(mixRgb(canvasRgb, accentRgb, isDark ? 0.14 : 0.1));
		}

		// Derive subtle intra-line emphasis tints directly from the theme's row bg + diff fg.
		const addRowRgb = parseAnsiRgb(addRowBgAnsi);
		if (addRowRgb) {
			addEmphasisBgAnsi = rgbToBgAnsi(mixRgb(addRowRgb, addFgRgb, 0.25));
		}
		const removeRowRgb = parseAnsiRgb(removeRowBgAnsi);
		if (removeRowRgb) {
			removeEmphasisBgAnsi = rgbToBgAnsi(mixRgb(removeRowRgb, removeFgRgb, 0.25));
		}
	}

	return {
		addRowBgAnsi,
		removeRowBgAnsi,
		hunkRowBgAnsi,
		addEmphasisBgAnsi,
		removeEmphasisBgAnsi,
		outerBgAnsi,
		addFg,
		removeFg,
		contextFg,
		codeFg,
		hunkFg,
		mutedFg,
		dimFg,
		bold,
		italic,
	};
}

function sgrResetsBackground(rawParams: string): boolean {
	if (rawParams === "" || rawParams === "0") return true;
	const parts = rawParams.split(";");
	let i = 0;
	while (i < parts.length) {
		const code = Number.parseInt(parts[i] || "0", 10);
		if (code === 0 || code === 49) return true;
		if (code === 38 || code === 48) {
			const mode = parts[i + 1];
			if (mode === "5") {
				i += 3;
				continue;
			}
			if (mode === "2") {
				i += 5;
				continue;
			}
		}
		i++;
	}
	return false;
}

function keepBackgroundAcrossResets(text: string, rowBg: string): string {
	if (!text || !rowBg) return text;
	return text.replace(ANSI_SGR_RE, (seq, rawParams: string) =>
		sgrResetsBackground(rawParams) ? `${seq}${rowBg}` : seq,
	);
}

/**
 * Overlay intra-line emphasis background onto visible character ranges of an ANSI-styled string,
 * preserving existing syntax foreground codes and restoring `rowBg` outside emphasis spans.
 */
function applyEmphasisSpans(
	ansiText: string,
	spans: readonly DiffSpan[],
	emphasisBg: string,
	rowBg: string,
): string {
	if (!ansiText || spans.length === 0 || !emphasisBg) return ansiText;

	let out = "";
	let visIdx = 0;
	let spanIdx = 0;
	let inSpan = false;
	let i = 0;

	while (i < ansiText.length) {
		if (ansiText.charCodeAt(i) === 0x1b && ansiText[i + 1] === "[") {
			const endM = ansiText.indexOf("m", i + 2);
			if (endM !== -1) {
				const seq = ansiText.slice(i, endM + 1);
				const rawParams = ansiText.slice(i + 2, endM);
				out += seq;
				if (sgrResetsBackground(rawParams)) {
					out += inSpan ? emphasisBg : rowBg;
				}
				i = endM + 1;
				continue;
			}
		}

		while (spanIdx < spans.length && visIdx >= spans[spanIdx]!.end) {
			if (inSpan) {
				out += rowBg || "\x1b[49m";
				inSpan = false;
			}
			spanIdx++;
		}

		const curSpan = spans[spanIdx];
		if (!inSpan && curSpan && visIdx >= curSpan.start && visIdx < curSpan.end) {
			out += emphasisBg;
			inSpan = true;
		}

		out += ansiText[i]!;
		visIdx++;
		i++;
	}

	if (inSpan) {
		out += rowBg || "\x1b[49m";
	}

	return out;
}

// ============================================================================
// Diff parser
// ============================================================================

function replaceTabs(text: string): string {
	return text.replace(/\t/g, "   ");
}

function isFileMetaLine(line: string): boolean {
	for (const prefix of FILE_META_PREFIXES) {
		if (line.startsWith(prefix)) return true;
	}
	return false;
}

export function parseDiff(code: string, langHint?: string): ParsedDiff {
	const rawLines = code.replace(/\r\n/g, "\n").split("\n");
	const defaultLang = langHint ? detectLanguageFromPath(`file.${langHint}`) ?? langHint : undefined;

	const files: ParsedDiffFile[] = [];
	const lines: ParsedDiffLine[] = [];

	let currentFileIndex = -1;
	const ensureFile = (path?: string): number => {
		if (currentFileIndex < 0) {
			currentFileIndex = 0;
			files.push({
				path,
				lang: detectLanguageFromPath(path) ?? defaultLang,
			});
			return currentFileIndex;
		}
		if (path) {
			const cur = files[currentFileIndex]!;
			if (!cur.path) {
				cur.path = path;
				cur.lang = detectLanguageFromPath(path) ?? cur.lang ?? defaultLang;
			} else if (cur.path !== path) {
				// Update path (e.g. rename: `--- a/old` then `+++ b/new` -> prefer new path).
				cur.path = path;
				cur.lang = detectLanguageFromPath(path) ?? cur.lang ?? defaultLang;
			}
		}
		return currentFileIndex;
	};

	const startNewFile = (path?: string): number => {
		currentFileIndex = files.length;
		files.push({
			path,
			lang: detectLanguageFromPath(path) ?? defaultLang,
		});
		return currentFileIndex;
	};

	let inHunk = false;
	let remainingOld = 0;
	let remainingNew = 0;
	let oldLine = 0;
	let newLine = 0;
	let hasLineNumbers = false;
	let maxOldLine = 0;
	let maxNewLine = 0;
	let addedCount = 0;
	let removedCount = 0;
	let prevWasMinusFileHeader = false;
	let prevWasFileHeader = false;

	for (let i = 0; i < rawLines.length; i++) {
		const raw = rawLines[i]!;
		const next = i + 1 < rawLines.length ? rawLines[i + 1]! : undefined;
		const hunkExhausted = inHunk && remainingOld <= 0 && remainingNew <= 0;

		// `diff --git a/... b/...` starts a new file section.
		if (raw.startsWith("diff --git ")) {
			const gitMatch = /^diff --git\s+(?:"?a\/([^"\s]+)"?|a\/(.+?))\s+(?:"?b\/([^"\s]+)"?|b\/(.+))$/.exec(
				raw,
			);
			const path = cleanDiffPath(gitMatch?.[3] ?? gitMatch?.[4] ?? gitMatch?.[1] ?? gitMatch?.[2] ?? "");
			const fi = startNewFile(path);
			lines.push({ kind: "file-header", raw, content: raw, fileIndex: fi });
			inHunk = false;
			remainingOld = 0;
			remainingNew = 0;
			prevWasMinusFileHeader = false;
			prevWasFileHeader = true;
			continue;
		}

		// `--- <file>` file header
		const isMinusHeader =
			raw.startsWith("--- ") &&
			((next !== undefined &&
				next.startsWith("+++ ") &&
				(!inHunk || hunkExhausted || /^--- (?:a\/|\/dev\/null)/.test(raw))) ||
				(!inHunk && /^--- (?:a\/|\/dev\/null)/.test(raw)));
		if (isMinusHeader) {
			const path = cleanDiffPath(raw.slice(4));
			const fi = prevWasFileHeader && currentFileIndex >= 0 ? ensureFile(path) : startNewFile(path);
			lines.push({
				kind: "file-header",
				raw,
				content: raw.slice(4),
				fileIndex: fi,
				headerMarker: "---",
			});
			inHunk = false;
			remainingOld = 0;
			remainingNew = 0;
			prevWasMinusFileHeader = true;
			prevWasFileHeader = true;
			continue;
		}

		// `+++ <file>` file header
		const isPlusHeader =
			raw.startsWith("+++ ") &&
			(prevWasMinusFileHeader || (!inHunk && /^\+\+\+ (?:b\/|\/dev\/null)/.test(raw)));
		if (isPlusHeader) {
			const path = cleanDiffPath(raw.slice(4));
			const fi = ensureFile(path);
			lines.push({
				kind: "file-header",
				raw,
				content: raw.slice(4),
				fileIndex: fi,
				headerMarker: "+++",
			});
			prevWasMinusFileHeader = false;
			prevWasFileHeader = true;
			continue;
		}

		prevWasMinusFileHeader = false;

		// Git extended header metadata (`index ...`, `new file mode ...`, `Binary files ...`, etc.).
		if ((!inHunk || prevWasFileHeader || hunkExhausted) && isFileMetaLine(raw)) {
			const fi = ensureFile();
			lines.push({ kind: "file-header", raw, content: raw, fileIndex: fi });
			prevWasFileHeader = true;
			continue;
		}

		// Standard unified hunk header `@@ -oldStart,oldCount +newStart,newCount @@ context`
		const hunkMatch = HUNK_RE.exec(raw);
		if (hunkMatch) {
			const fi = ensureFile();
			oldLine = Number.parseInt(hunkMatch[2]!, 10);
			remainingOld = hunkMatch[3] !== undefined ? Number.parseInt(hunkMatch[3], 10) : 1;
			newLine = Number.parseInt(hunkMatch[4]!, 10);
			remainingNew = hunkMatch[5] !== undefined ? Number.parseInt(hunkMatch[5], 10) : 1;
			inHunk = true;
			hasLineNumbers = true;
			prevWasFileHeader = false;
			lines.push({
				kind: "hunk",
				raw,
				content: raw,
				fileIndex: fi,
				hunkRange: hunkMatch[1]!,
				hunkContext: hunkMatch[6] || "",
			});
			continue;
		}

		// Combined diff hunk header `@@@ ... @@@`
		const combinedMatch = COMBINED_HUNK_RE.exec(raw);
		if (combinedMatch) {
			const fi = ensureFile();
			inHunk = true;
			prevWasFileHeader = false;
			lines.push({
				kind: "hunk",
				raw,
				content: raw,
				fileIndex: fi,
				hunkRange: combinedMatch[1]!,
				hunkContext: combinedMatch[2] || "",
			});
			continue;
		}

		// `\ No newline at end of file`
		if (raw.startsWith("\\ No newline")) {
			const fi = ensureFile();
			lines.push({ kind: "no-newline", raw, content: raw, fileIndex: fi });
			prevWasFileHeader = false;
			continue;
		}

		const fi = ensureFile();
		prevWasFileHeader = false;

		if (raw.startsWith("+")) {
			addedCount++;
			const lineEntry: ParsedDiffLine = {
				kind: "add",
				raw,
				content: replaceTabs(raw.slice(1)),
				fileIndex: fi,
			};
			if (inHunk && newLine > 0) {
				lineEntry.newLine = newLine;
				if (newLine > maxNewLine) maxNewLine = newLine;
				newLine++;
				if (remainingNew > 0) remainingNew--;
			}
			lines.push(lineEntry);
			continue;
		}

		if (raw.startsWith("-")) {
			removedCount++;
			const lineEntry: ParsedDiffLine = {
				kind: "remove",
				raw,
				content: replaceTabs(raw.slice(1)),
				fileIndex: fi,
			};
			if (inHunk && oldLine > 0) {
				lineEntry.oldLine = oldLine;
				if (oldLine > maxOldLine) maxOldLine = oldLine;
				oldLine++;
				if (remainingOld > 0) remainingOld--;
			}
			lines.push(lineEntry);
			continue;
		}

		// Context / unchanged line.
		const lineEntry: ParsedDiffLine = {
			kind: "context",
			raw,
			content: replaceTabs(raw),
			fileIndex: fi,
		};
		if (inHunk && oldLine > 0 && newLine > 0) {
			lineEntry.oldLine = oldLine;
			lineEntry.newLine = newLine;
			if (oldLine > maxOldLine) maxOldLine = oldLine;
			if (newLine > maxNewLine) maxNewLine = newLine;
			oldLine++;
			newLine++;
			if (remainingOld > 0) remainingOld--;
			if (remainingNew > 0) remainingNew--;
		}
		lines.push(lineEntry);
	}

	// Standard unified diffs prefix context lines with a single leading space.
	// Informal snippet diffs may omit that leading space; only strip the leading space when all
	// non-empty context lines in a file consistently carry it (or inside unified hunks).
	const stripContextSpace = hasLineNumbers || allNonEmptyContextStartWithSpace(lines);
	if (stripContextSpace) {
		for (const line of lines) {
			if (line.kind === "context" && line.raw.startsWith(" ")) {
				line.content = replaceTabs(line.raw.slice(1));
			}
		}
	}

	return {
		lines,
		files,
		hasLineNumbers,
		maxOldLine,
		maxNewLine,
		addedCount,
		removedCount,
	};
}

function allNonEmptyContextStartWithSpace(lines: readonly ParsedDiffLine[]): boolean {
	let found = false;
	for (const line of lines) {
		if (line.kind !== "context" || line.raw.length === 0) continue;
		found = true;
		if (!line.raw.startsWith(" ")) return false;
	}
	return found;
}

// ============================================================================
// Intra-line word-level diff (zero-dependency, bounded DP)
// ============================================================================

interface DiffToken {
	text: string;
	start: number;
	end: number;
}

const WORD_TOKEN_RE = /[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu;

function tokenizeForIntraDiff(text: string): DiffToken[] {
	const tokens: DiffToken[] = [];
	WORD_TOKEN_RE.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = WORD_TOKEN_RE.exec(text)) !== null) {
		tokens.push({
			text: match[0]!,
			start: match.index,
			end: match.index + match[0]!.length,
		});
	}
	return tokens;
}

function mergeSpans(spans: readonly DiffSpan[]): DiffSpan[] {
	if (spans.length <= 1) return spans.slice();
	const out: DiffSpan[] = [{ ...spans[0]! }];
	for (let i = 1; i < spans.length; i++) {
		const cur = spans[i]!;
		const prev = out[out.length - 1]!;
		if (cur.start <= prev.end) {
			prev.end = Math.max(prev.end, cur.end);
		} else {
			out.push({ ...cur });
		}
	}
	return out;
}

export function computeIntraLineDiff(
	oldText: string,
	newText: string,
): { oldSpans: DiffSpan[]; newSpans: DiffSpan[]; similarity: number } {
	if (!oldText || !newText || oldText === newText) {
		return { oldSpans: [], newSpans: [], similarity: oldText === newText ? 1 : 0 };
	}

	const oldTokens = tokenizeForIntraDiff(oldText);
	const newTokens = tokenizeForIntraDiff(newText);

	let prefix = 0;
	while (
		prefix < oldTokens.length &&
		prefix < newTokens.length &&
		oldTokens[prefix]!.text === newTokens[prefix]!.text
	) {
		prefix++;
	}

	let suffix = 0;
	while (
		suffix < oldTokens.length - prefix &&
		suffix < newTokens.length - prefix &&
		oldTokens[oldTokens.length - 1 - suffix]!.text ===
			newTokens[newTokens.length - 1 - suffix]!.text
	) {
		suffix++;
	}

	const oldMid = oldTokens.slice(prefix, oldTokens.length - suffix);
	const newMid = newTokens.slice(prefix, newTokens.length - suffix);

	const oldSpans: DiffSpan[] = [];
	const newSpans: DiffSpan[] = [];

	let sharedChars = 0;
	for (let i = 0; i < prefix; i++) sharedChars += oldTokens[i]!.text.length;
	for (let i = 0; i < suffix; i++) {
		sharedChars += oldTokens[oldTokens.length - 1 - i]!.text.length;
	}

	const m = oldMid.length;
	const n = newMid.length;
	if (m === 0 && n === 0) {
		return { oldSpans: [], newSpans: [], similarity: 1 };
	}

	if (m * n <= 4000 && m > 0 && n > 0) {
		const cols = n + 1;
		const dp = new Uint16Array((m + 1) * cols);
		for (let i = m - 1; i >= 0; i--) {
			const rowOffset = i * cols;
			const nextRowOffset = (i + 1) * cols;
			const oldTok = oldMid[i]!.text;
			for (let j = n - 1; j >= 0; j--) {
				if (oldTok === newMid[j]!.text) {
					dp[rowOffset + j] = dp[nextRowOffset + j + 1]! + 1;
				} else {
					const down = dp[nextRowOffset + j]!;
					const right = dp[rowOffset + j + 1]!;
					dp[rowOffset + j] = down >= right ? down : right;
				}
			}
		}

		let i = 0;
		let j = 0;
		while (i < m && j < n) {
			if (oldMid[i]!.text === newMid[j]!.text) {
				sharedChars += oldMid[i]!.text.length;
				i++;
				j++;
			} else if (dp[(i + 1) * cols + j]! >= dp[i * cols + j + 1]!) {
				oldSpans.push({ start: oldMid[i]!.start, end: oldMid[i]!.end });
				i++;
			} else {
				newSpans.push({ start: newMid[j]!.start, end: newMid[j]!.end });
				j++;
			}
		}
		while (i < m) {
			oldSpans.push({ start: oldMid[i]!.start, end: oldMid[i]!.end });
			i++;
		}
		while (j < n) {
			newSpans.push({ start: newMid[j]!.start, end: newMid[j]!.end });
			j++;
		}
	} else {
		if (m > 0) {
			oldSpans.push({ start: oldMid[0]!.start, end: oldMid[m - 1]!.end });
		}
		if (n > 0) {
			newSpans.push({ start: newMid[0]!.start, end: newMid[n - 1]!.end });
		}
	}

	// Avoid noisy word-level highlights when two paired lines are completely unrelated.
	const maxLen = Math.max(oldText.trim().length, newText.trim().length);
	const commonIndentLen = (() => {
		let k = 0;
		while (k < oldText.length && k < newText.length && oldText[k] === newText[k] && /\s/.test(oldText[k]!)) {
			k++;
		}
		return k;
	})();
	const meaningfulShared = Math.max(0, sharedChars - commonIndentLen);
	const similarity = maxLen > 0 ? meaningfulShared / maxLen : 0;
	if (similarity < 0.25) {
		return { oldSpans: [], newSpans: [], similarity };
	}

	return {
		oldSpans: mergeSpans(oldSpans),
		newSpans: mergeSpans(newSpans),
		similarity,
	};
}

function buildPairedSpans(lines: readonly ParsedDiffLine[]): Map<number, DiffSpan[]> {
	const spanMap = new Map<number, DiffSpan[]>();
	let i = 0;
	while (i < lines.length) {
		if (lines[i]!.kind !== "remove") {
			i++;
			continue;
		}
		const remStart = i;
		while (i < lines.length && lines[i]!.kind === "remove") i++;
		const remEnd = i;
		const addStart = i;
		while (i < lines.length && lines[i]!.kind === "add") i++;
		const addEnd = i;

		const remCount = remEnd - remStart;
		const addCount = addEnd - addStart;
		if (remCount === 0 || addCount === 0) continue;

		if (remCount === addCount && remCount <= 8) {
			for (let k = 0; k < remCount; k++) {
				const remIdx = remStart + k;
				const addIdx = addStart + k;
				const { oldSpans, newSpans } = computeIntraLineDiff(
					lines[remIdx]!.content,
					lines[addIdx]!.content,
				);
				if (oldSpans.length > 0) spanMap.set(remIdx, oldSpans);
				if (newSpans.length > 0) spanMap.set(addIdx, newSpans);
			}
		} else if (remCount === 1 && addCount <= 8) {
			let bestIdx = -1;
			let bestSim = 0;
			let bestOld: DiffSpan[] = [];
			let bestNew: DiffSpan[] = [];
			for (let k = 0; k < addCount; k++) {
				const addIdx = addStart + k;
				const res = computeIntraLineDiff(lines[remStart]!.content, lines[addIdx]!.content);
				if (res.similarity > bestSim && (res.oldSpans.length > 0 || res.newSpans.length > 0)) {
					bestSim = res.similarity;
					bestIdx = addIdx;
					bestOld = res.oldSpans;
					bestNew = res.newSpans;
				}
			}
			if (bestIdx >= 0) {
				if (bestOld.length > 0) spanMap.set(remStart, bestOld);
				if (bestNew.length > 0) spanMap.set(bestIdx, bestNew);
			}
		} else if (addCount === 1 && remCount <= 8) {
			let bestIdx = -1;
			let bestSim = 0;
			let bestOld: DiffSpan[] = [];
			let bestNew: DiffSpan[] = [];
			for (let k = 0; k < remCount; k++) {
				const remIdx = remStart + k;
				const res = computeIntraLineDiff(lines[remIdx]!.content, lines[addStart]!.content);
				if (res.similarity > bestSim && (res.oldSpans.length > 0 || res.newSpans.length > 0)) {
					bestSim = res.similarity;
					bestIdx = remIdx;
					bestOld = res.oldSpans;
					bestNew = res.newSpans;
				}
			}
			if (bestIdx >= 0) {
				if (bestOld.length > 0) spanMap.set(bestIdx, bestOld);
				if (bestNew.length > 0) spanMap.set(addStart, bestNew);
			}
		} else if (Math.min(remCount, addCount) <= 8) {
			const pairs = Math.min(remCount, addCount);
			for (let k = 0; k < pairs; k++) {
				const remIdx = remStart + k;
				const addIdx = addStart + k;
				const { oldSpans, newSpans } = computeIntraLineDiff(
					lines[remIdx]!.content,
					lines[addIdx]!.content,
				);
				if (oldSpans.length > 0) spanMap.set(remIdx, oldSpans);
				if (newSpans.length > 0) spanMap.set(addIdx, newSpans);
			}
		}
	}
	return spanMap;
}

// ============================================================================
// Syntax highlighting per file section
// ============================================================================

function highlightDiffCodeLines(
	parsed: ParsedDiff,
	theme: MarkdownTheme,
): Map<number, string> {
	const highlighted = new Map<number, string>();
	if (typeof theme.highlightCode !== "function") return highlighted;

	for (let fi = 0; fi < parsed.files.length; fi++) {
		const lang = parsed.files[fi]?.lang;
		if (!lang) continue;

		const newIndices: number[] = [];
		const newTexts: string[] = [];
		const oldIndices: number[] = [];
		const oldTexts: string[] = [];

		for (let idx = 0; idx < parsed.lines.length; idx++) {
			const line = parsed.lines[idx]!;
			if (line.fileIndex !== fi) continue;
			if (line.kind === "context" || line.kind === "add") {
				newIndices.push(idx);
				newTexts.push(line.content);
			} else if (line.kind === "remove") {
				oldIndices.push(idx);
				oldTexts.push(line.content);
			}
		}

		if (newTexts.length > 0) {
			try {
				const out = theme.highlightCode(newTexts.join("\n"), lang);
				if (out.length === newIndices.length) {
					for (let k = 0; k < newIndices.length; k++) {
						highlighted.set(newIndices[k]!, out[k]!);
					}
				}
			} catch {
				// Ignore syntax highlighting errors; fall back to plain diff colors.
			}
		}

		if (oldTexts.length > 0) {
			try {
				const out = theme.highlightCode(oldTexts.join("\n"), lang);
				if (out.length === oldIndices.length) {
					for (let k = 0; k < oldIndices.length; k++) {
						highlighted.set(oldIndices[k]!, out[k]!);
					}
				}
			} catch {
				// Ignore syntax highlighting errors; fall back to plain diff colors.
			}
		}
	}

	return highlighted;
}

// ============================================================================
// Diff rendering
// ============================================================================

function buildDiffTitle(parsed: ParsedDiff, lang: string | undefined, palette: DiffPalette): {
	title: string;
	titleSuffix?: TitleSuffix;
} {
	const baseLabel = languageLabel(lang) || "diff";
	const namedFiles: string[] = [];
	const seen = new Set<string>();
	for (const f of parsed.files) {
		if (f.path && !seen.has(f.path)) {
			seen.add(f.path);
			namedFiles.push(f.path);
		}
	}

	let title = baseLabel;
	if (namedFiles.length === 1) {
		title = `${baseLabel} · ${namedFiles[0]!}`;
	} else if (namedFiles.length > 1) {
		title = `${baseLabel} · ${namedFiles.length} files`;
	}

	const statPartsPlain: string[] = [];
	const statPartsStyled: string[] = [];
	if (parsed.addedCount > 0) {
		const s = `+${parsed.addedCount}`;
		statPartsPlain.push(s);
		statPartsStyled.push(palette.addFg(s));
	}
	if (parsed.removedCount > 0) {
		const s = `-${parsed.removedCount}`;
		statPartsPlain.push(s);
		statPartsStyled.push(palette.removeFg(s));
	}

	const titleSuffix =
		statPartsPlain.length > 0
			? { text: statPartsPlain.join(" "), styled: statPartsStyled.join(" ") }
			: undefined;

	return { title, titleSuffix };
}

function buildDiffFrameLines(
	parsed: ParsedDiff,
	innerWidth: number,
	theme: MarkdownTheme,
	palette: DiffPalette,
): FrameLine[] {
	const oldNumW = parsed.hasLineNumbers ? Math.max(2, String(parsed.maxOldLine).length) : 0;
	const newNumW = parsed.hasLineNumbers ? Math.max(2, String(parsed.maxNewLine).length) : 0;
	const fullGutterW = parsed.hasLineNumbers ? oldNumW + 1 + newNumW + 3 + 2 : 2; // `10 10 │ + ` vs `+ `
	const showLineNumbers = parsed.hasLineNumbers && innerWidth - fullGutterW >= 14;
	const signGutterW = innerWidth >= 8 ? 2 : 1;
	const gutterWidth = showLineNumbers ? fullGutterW : signGutterW;
	const codeWidth = Math.max(1, innerWidth - gutterWidth);

	const pairedSpans = buildPairedSpans(parsed.lines);
	const syntaxLines = highlightDiffCodeLines(parsed, theme);
	const out: FrameLine[] = [];

	const makeGutter = (
		kind: "add" | "remove" | "context",
		oldLine: number | undefined,
		newLine: number | undefined,
		continuation: boolean,
		rowBg: string,
	): string => {
		const signChar = continuation ? " " : kind === "add" ? "+" : kind === "remove" ? "-" : " ";
		const styledSign =
			signChar === "+"
				? palette.bold(palette.addFg("+"))
				: signChar === "-"
					? palette.bold(palette.removeFg("-"))
					: " ";
		const signPart = signGutterW >= 2 ? `${styledSign} ` : styledSign;

		if (!showLineNumbers) {
			return keepBackgroundAcrossResets(signPart, rowBg);
		}

		const oldStr =
			!continuation && oldLine !== undefined
				? String(oldLine).padStart(oldNumW, " ")
				: " ".repeat(oldNumW);
		const newStr =
			!continuation && newLine !== undefined
				? String(newLine).padStart(newNumW, " ")
				: " ".repeat(newNumW);

		const styledOld =
			kind === "remove" && !continuation ? palette.removeFg(oldStr) : palette.dimFg(oldStr);
		const styledNew =
			kind === "add" && !continuation ? palette.addFg(newStr) : palette.dimFg(newStr);
		const sep = palette.dimFg("│");
		return keepBackgroundAcrossResets(`${styledOld} ${styledNew} ${sep} ${signPart}`, rowBg);
	};

	for (let idx = 0; idx < parsed.lines.length; idx++) {
		const line = parsed.lines[idx]!;

		if (line.kind === "file-header") {
			let styled: string;
			if (line.headerMarker === "---") {
				styled = `${palette.bold(palette.removeFg("---"))} ${palette.mutedFg(line.content)}`;
			} else if (line.headerMarker === "+++") {
				styled = `${palette.bold(palette.addFg("+++"))} ${palette.mutedFg(line.content)}`;
			} else if (line.raw.startsWith("diff --git ")) {
				styled = palette.bold(palette.codeFg(line.raw));
			} else {
				styled = palette.dimFg(line.raw);
			}
			const wrapped = wrapTextWithAnsi(styled, innerWidth);
			for (const seg of wrapped.length > 0 ? wrapped : [""]) {
				out.push({ text: seg });
			}
			continue;
		}

		if (line.kind === "hunk") {
			const rowBg = palette.hunkRowBgAnsi;
			const rangeStyled = palette.hunkFg(line.hunkRange ?? line.raw);
			const ctxStyled = line.hunkContext ? palette.mutedFg(line.hunkContext) : "";
			const combined = keepBackgroundAcrossResets(`${rangeStyled}${ctxStyled}`, rowBg);
			const wrapped = wrapTextWithAnsi(combined, innerWidth);
			for (const seg of wrapped.length > 0 ? wrapped : [""]) {
				out.push({ text: keepBackgroundAcrossResets(seg, rowBg), bgAnsi: rowBg || undefined });
			}
			continue;
		}

		if (line.kind === "no-newline") {
			const styled = palette.italic(palette.dimFg(line.raw));
			const wrapped = wrapTextWithAnsi(styled, innerWidth);
			for (const seg of wrapped.length > 0 ? wrapped : [""]) {
				out.push({ text: seg });
			}
			continue;
		}

		const isAdd = line.kind === "add";
		const isRemove = line.kind === "remove";
		const rowBg = isAdd
			? palette.addRowBgAnsi
			: isRemove
				? palette.removeRowBgAnsi
				: "";
		const emphasisBg = isAdd
			? palette.addEmphasisBgAnsi
			: isRemove
				? palette.removeEmphasisBgAnsi
				: "";

		const syntaxStyled = syntaxLines.get(idx);
		let styledContent: string;
		if (syntaxStyled !== undefined) {
			styledContent = syntaxStyled;
		} else if (isAdd) {
			styledContent = rowBg ? palette.codeFg(line.content) : palette.addFg(line.content);
		} else if (isRemove) {
			styledContent = rowBg ? palette.codeFg(line.content) : palette.removeFg(line.content);
		} else {
			styledContent = palette.contextFg(line.content);
		}

		styledContent = keepBackgroundAcrossResets(styledContent, rowBg);
		const spans = pairedSpans.get(idx);
		if (spans && spans.length > 0 && emphasisBg) {
			styledContent = applyEmphasisSpans(styledContent, spans, emphasisBg, rowBg);
		}

		const wrappedCode = line.content.length === 0 ? [""] : wrapTextWithAnsi(styledContent, codeWidth);
		const segments = wrappedCode.length > 0 ? wrappedCode : [""];

		for (let s = 0; s < segments.length; s++) {
			const gutter = makeGutter(line.kind, line.oldLine, line.newLine, s > 0, rowBg);
			const seg = keepBackgroundAcrossResets(segments[s]!, rowBg);
			out.push({
				text: `${gutter}${seg}`,
				bgAnsi: rowBg || undefined,
			});
		}
	}

	return out;
}

export function renderDiffBox(options: DiffRenderOptions): string[] | undefined {
	const {
		code,
		lang,
		width,
		theme,
		piTheme,
		buttons = [],
		styleTitle,
		preserveOuterBg = false,
		outerBgAnsi,
	} = options;

	if (width < MIN_BOX_WIDTH) return undefined;
	const innerWidth = width - 4;
	if (innerWidth < 4) return undefined;

	const parsed = parseDiff(code, extractDiffSubLang(lang));
	const palette = resolveDiffPalette(piTheme, theme, { preserveOuterBg, outerBgAnsi });
	const bodyLines = buildDiffFrameLines(parsed, innerWidth, theme, palette);
	const { title, titleSuffix } = buildDiffTitle(parsed, lang, palette);

	const titleFn =
		styleTitle ??
		((t: string) => (typeof theme.quote === "function" ? theme.quote(t) : theme.codeBlockBorder(t)));

	return renderFrame({
		width,
		title,
		titleSuffix,
		bodyLines,
		buttons,
		border: (t) => theme.codeBlockBorder(t),
		styleTitle: titleFn,
		padVertical: false,
		wrapBody: false,
		preserveOuterBg,
		outerBgAnsi: palette.outerBgAnsi || outerBgAnsi,
	});
}

/**
 * Render styled full-width diff lines without an outer rounded box (used when `codeBoxes: false` and `diffs: true`).
 */
export function renderDiffLines(options: DiffRenderOptions): string[] {
	const {
		code,
		lang,
		width,
		theme,
		piTheme,
		preserveOuterBg = false,
		outerBgAnsi,
	} = options;

	const safeWidth = Math.max(4, width);
	const parsed = parseDiff(code, extractDiffSubLang(lang));
	const palette = resolveDiffPalette(piTheme, theme, { preserveOuterBg, outerBgAnsi });
	const frameLines = buildDiffFrameLines(parsed, safeWidth, theme, palette);
	const bgRestore = preserveOuterBg ? palette.outerBgAnsi || "" : "\x1b[49m";
	const resetInner = "\x1b[39;22;23;24;29m";

	return frameLines.map((entry) => {
		const raw = typeof entry === "string" ? entry : entry.text;
		const rowBg = typeof entry === "string" ? undefined : entry.bgAnsi;
		const safe = visibleWidth(raw) > safeWidth ? truncateToWidth(raw, safeWidth, "") : raw;
		const pad = Math.max(0, safeWidth - visibleWidth(safe));
		if (rowBg) {
			return `${rowBg}${safe}${resetInner}${rowBg}${" ".repeat(pad)}${bgRestore}`;
		}
		return `${safe}${resetInner}`;
	});
}

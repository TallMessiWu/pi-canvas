import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	getCapabilities,
	truncateToWidth,
	visibleWidth,
	type MarkdownTheme,
	type Token,
} from "@earendil-works/pi-tui";

export const MERMAID_LANGS = new Set([
	"mermaid",
	"flowchart",
	"graph",
	"sequencediagram",
	"statediagram",
	"statediagram-v2",
	"classdiagram",
	"classdiagram-v2",
	"erdiagram",
	"pie",
	"mindmap",
	"timeline",
	"gitgraph",
	"gantt",
]);

const DIALECT_CANONICAL_HEADER: Record<string, string> = {
	flowchart: "flowchart TD",
	graph: "graph TD",
	sequencediagram: "sequenceDiagram",
	statediagram: "stateDiagram",
	"statediagram-v2": "stateDiagram-v2",
	classdiagram: "classDiagram",
	"classdiagram-v2": "classDiagram",
	erdiagram: "erDiagram",
	pie: "pie",
	mindmap: "mindmap",
	timeline: "timeline",
	gitgraph: "gitGraph",
	gantt: "gantt",
};

const KNOWN_HEADER_RE =
	/^(?:flowchart|graph|sequenceDiagram|stateDiagram(?:-v2)?|classDiagram(?:-v2)?|erDiagram|pie|mindmap|timeline|gitGraph|gantt)\b/i;

const LR_HEADER_RE = /^(\s*(?:flowchart|graph)\s+)(?:LR|RL)\b/im;
const TD_HEADER_RE = /^(\s*(?:flowchart|graph)\s+)(?:TD|TB|BT)\b/im;
const BARE_FLOWCHART_HEADER_RE = /^(\s*(?:flowchart|graph))(?=[ \t]*(?:\r?\n|$))/im;

function buildAlternateOrientation(src: string): { src: string; suffix: "TD" | "LR" } | null {
	if (LR_HEADER_RE.test(src)) {
		return { src: src.replace(LR_HEADER_RE, "$1TD"), suffix: "TD" };
	}
	if (TD_HEADER_RE.test(src)) {
		return { src: src.replace(TD_HEADER_RE, "$1LR"), suffix: "LR" };
	}
	if (BARE_FLOWCHART_HEADER_RE.test(src)) {
		return { src: src.replace(BARE_FLOWCHART_HEADER_RE, "$1 LR"), suffix: "LR" };
	}
	return null;
}

/** Box-drawing and block characters used by terminal Mermaid diagrams. */
const DIAGRAM_GLYPH_RE = /[┌┐└┘├┤┬┴┼─│╭╮╰╯╔╗╚╝═║▶◀▲▼█▓▒░┄┆╌╎△▽◇●○]/;

export function isMermaidLang(lang: string | undefined): boolean {
	if (!lang) return false;
	const token = lang.trim().split(/\s+/, 1)[0]?.toLowerCase() ?? "";
	return MERMAID_LANGS.has(token);
}

interface LovelyStyledSpan {
	text: string;
	role: string;
	classes?: string[];
	href?: string;
}

interface LovelyArt {
	plain: string[];
	styled: LovelyStyledSpan[][];
	width: number;
	warnings: string[];
	classDefs?: Record<string, unknown>;
}

interface LovelyAnsiTheme {
	border?: string;
	text?: string;
	edge?: string;
	edgeLabel?: string;
	title?: string;
}

interface LovelyMermaidModule {
	render: (src: string) => LovelyArt | null;
	toAnsi: (art: LovelyArt, theme?: LovelyAnsiTheme) => string[];
	diagramKind?: (src: string) => string | null;
}

let cachedLovely: LovelyMermaidModule | null | undefined;

function loadLovelyMermaid(): LovelyMermaidModule | null {
	if (cachedLovely !== undefined) return cachedLovely;

	// 1. Local node_modules (when installed via package.json dependencies).
	try {
		const localReq = createRequire(import.meta.url);
		const mod = localReq("lovely-mermaid") as LovelyMermaidModule;
		if (mod && typeof mod.render === "function" && typeof mod.toAnsi === "function") {
			cachedLovely = mod;
			return mod;
		}
	} catch {
		// Fall through to Pi runtime resolution.
	}

	// 2. Relative to @earendil-works/pi-coding-agent (bundled with Pi).
	try {
		const resolved = import.meta.resolve?.("@earendil-works/pi-coding-agent");
		if (resolved && resolved.startsWith("file:")) {
			const agentReq = createRequire(fileURLToPath(resolved));
			const mod = agentReq("lovely-mermaid") as LovelyMermaidModule;
			if (mod && typeof mod.render === "function" && typeof mod.toAnsi === "function") {
				cachedLovely = mod;
				return mod;
			}
		}
	} catch {
		// Fall through to Pi release directory lookup.
	}

	// 3. Pi agent install release directory (~/.pi/agent/install/releases/<ver>/node_modules).
	try {
		const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
		const versionFile = join(agentDir, "install", "current-version");
		if (existsSync(versionFile)) {
			const version = readFileSync(versionFile, "utf8").trim();
			const pkgJson = join(
				agentDir,
				"install",
				"releases",
				version,
				"node_modules",
				"@earendil-works",
				"pi-coding-agent",
				"package.json",
			);
			if (existsSync(pkgJson)) {
				const piReq = createRequire(pkgJson);
				const mod = piReq("lovely-mermaid") as LovelyMermaidModule;
				if (mod && typeof mod.render === "function" && typeof mod.toAnsi === "function") {
					cachedLovely = mod;
					return mod;
				}
			}
		}
	} catch {
		// Ignore.
	}

	// 4. Relative to process.argv[1] (global npm / custom Pi install).
	try {
		if (process.argv[1]) {
			const argvReq = createRequire(join(dirname(process.argv[1]), "package.json"));
			const mod = argvReq("lovely-mermaid") as LovelyMermaidModule;
			if (mod && typeof mod.render === "function" && typeof mod.toAnsi === "function") {
				cachedLovely = mod;
				return mod;
			}
		}
	} catch {
		// Ignore.
	}

	cachedLovely = null;
	return null;
}

function firstNonCommentLine(code: string): string {
	for (const line of code.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith("%%")) continue;
		return trimmed;
	}
	return "";
}

/**
 * Normalize Mermaid source for dialect fences (e.g. ```sequenceDiagram, ```flowchart)
 * where the body may omit the leading diagram-type header.
 */
export function normalizeMermaidSource(code: string, lang: string | undefined): string {
	const trimmed = code.trim();
	if (!trimmed) return "";
	const langKey = (lang ?? "").trim().split(/\s+/, 1)[0]?.toLowerCase() ?? "";
	if (!langKey || langKey === "mermaid") return trimmed;

	const first = firstNonCommentLine(trimmed);
	if (KNOWN_HEADER_RE.test(first)) return trimmed;

	const canonical = DIALECT_CANONICAL_HEADER[langKey];
	if (!canonical) return trimmed;
	return `${canonical}\n${trimmed}`;
}

function extractSgrParam(styleFn: ((t: string) => string) | undefined): string | undefined {
	if (typeof styleFn !== "function") return undefined;
	const sentinel = "\u0000";
	const styled = styleFn(sentinel);
	const idx = styled.indexOf(sentinel);
	if (idx <= 0) return undefined;
	const prefix = styled.slice(0, idx);
	const match = /\x1b\[([0-9;]+)m/.exec(prefix);
	return match?.[1];
}

export interface MermaidPalette {
	border?: string;
	text?: string;
	edge?: string;
	edgeLabel?: string;
	title?: string;
}

export function buildMermaidPalette(
	mdTheme: MarkdownTheme,
	piTheme?: { getFgAnsi?: (color: string) => string },
): MermaidPalette {
	if (piTheme?.getFgAnsi) {
		try {
			const fg = (name: string) => {
				const ansi = piTheme.getFgAnsi!(name);
				return ansi.startsWith("\x1b[") && ansi.endsWith("m") ? ansi.slice(2, -1) : undefined;
			};
			const border = fg("borderMuted");
			const text = fg("text");
			const accent = fg("accent");
			return {
				border,
				text,
				edge: accent,
				edgeLabel: text,
				title: accent ? `1;${accent}` : "1",
			};
		} catch {
			// Fall back to MarkdownTheme below.
		}
	}

	const border = extractSgrParam(mdTheme.codeBlockBorder);
	const text = extractSgrParam(mdTheme.codeBlock);
	const accent = extractSgrParam(mdTheme.heading);
	return {
		border: border ?? "2",
		text,
		edge: accent ?? "36",
		edgeLabel: text,
		title: accent ? `1;${accent}` : "1",
	};
}

function colorizeArt(
	lovely: LovelyMermaidModule,
	art: LovelyArt,
	palette: MermaidPalette,
	preserveOuterBg: boolean,
): string[] {
	const linkLabels = (() => {
		try {
			return getCapabilities().hyperlinks;
		} catch {
			return false;
		}
	})();

	const displayArt: LovelyArt = {
		...art,
		styled: art.styled.map((row) =>
			row.map((span) => {
				if (span.href === undefined || (linkLabels && span.role === "text")) return span;
				const unlinked = { ...span };
				delete unlinked.href;
				return unlinked;
			}),
		),
	};

	const lines = lovely.toAnsi(displayArt, palette);
	if (!preserveOuterBg) return lines;
	// Replace full SGR resets (\x1b[0m) with fg/style-only resets so enclosing message backgrounds stay intact.
	return lines.map((line) => line.replace(/\x1b\[0m/g, "\x1b[39;22;23;24;29m"));
}

// ============================================================================
// Lightweight terminal Gantt chart renderer (lovely-mermaid doesn't cover gantt)
// ============================================================================

interface GanttTask {
	section: string;
	name: string;
	status: "done" | "active" | "crit" | "normal";
	start: number;
	duration: number;
}

function parseDurationDays(token: string): number | undefined {
	const m = /^(\d+(?:\.\d+)?)\s*([dwmh])$/i.exec(token.trim());
	if (!m) return undefined;
	const n = Number.parseFloat(m[1]!);
	if (!Number.isFinite(n) || n <= 0) return undefined;
	const unit = m[2]!.toLowerCase();
	if (unit === "w") return n * 7;
	if (unit === "h") return Math.max(0.25, n / 24);
	if (unit === "m") return Math.max(0.1, n / (24 * 60));
	return n;
}

function parseIsoDay(token: string): number | undefined {
	const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(token.trim());
	if (!m) return undefined;
	const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
	return Number.isFinite(ms) ? ms / 86_400_000 : undefined;
}

function renderGanttChart(
	src: string,
	maxWidth: number,
	mdTheme: MarkdownTheme,
): { lines: string[]; width: number } | undefined {
	if (maxWidth < 24) return undefined;
	const rawLines = src.split(/\r?\n/);
	let title = "";
	let currentSection = "";
	const tasks: GanttTask[] = [];
	const idEnds = new Map<string, number>();
	let cursor = 0;
	let minDay = Number.POSITIVE_INFINITY;

	for (const raw of rawLines) {
		const line = raw.trim();
		if (!line || line.startsWith("%%") || /^gantt\b/i.test(line)) continue;
		if (/^(?:dateFormat|axisFormat|excludes|includes|todayMarker|tickInterval)\b/i.test(line)) {
			continue;
		}
		const titleMatch = /^title\s+(.+)$/i.exec(line);
		if (titleMatch) {
			title = titleMatch[1]!.trim();
			continue;
		}
		const sectionMatch = /^section\s+(.+)$/i.exec(line);
		if (sectionMatch) {
			currentSection = sectionMatch[1]!.trim();
			continue;
		}
		const colonIdx = line.indexOf(":");
		if (colonIdx <= 0) continue;
		const name = line.slice(0, colonIdx).trim();
		const metaParts = line
			.slice(colonIdx + 1)
			.split(",")
			.map((p) => p.trim())
			.filter(Boolean);
		if (!name || metaParts.length === 0) continue;

		let status: GanttTask["status"] = "normal";
		let id: string | undefined;
		let start: number | undefined;
		let end: number | undefined;
		let duration: number | undefined;

		for (const part of metaParts) {
			const lower = part.toLowerCase();
			if (lower === "done" || lower === "active" || lower === "crit") {
				status = lower;
				continue;
			}
			if (lower === "milestone") {
				duration = 0.5;
				continue;
			}
			const afterMatch = /^after\s+(\S+)$/i.exec(part);
			if (afterMatch) {
				const depEnd = idEnds.get(afterMatch[1]!);
				if (depEnd !== undefined) start = depEnd;
				continue;
			}
			const iso = parseIsoDay(part);
			if (iso !== undefined) {
				if (start === undefined) start = iso;
				else end = iso;
				continue;
			}
			const dur = parseDurationDays(part);
			if (dur !== undefined) {
				duration = dur;
				continue;
			}
			if (!id && /^[A-Za-z0-9_-]+$/.test(part)) {
				id = part;
			}
		}

		const resolvedStart = start ?? cursor;
		const resolvedDuration =
			duration ?? (end !== undefined && end > resolvedStart ? end - resolvedStart : 1);
		const resolvedEnd = resolvedStart + resolvedDuration;
		cursor = resolvedEnd;
		if (id) idEnds.set(id, resolvedEnd);
		if (resolvedStart < minDay) minDay = resolvedStart;
		tasks.push({
			section: currentSection,
			name,
			status,
			start: resolvedStart,
			duration: resolvedDuration,
		});
	}

	if (tasks.length === 0 || !Number.isFinite(minDay)) return undefined;

	const maxEnd = Math.max(...tasks.map((t) => t.start + t.duration));
	const totalSpan = Math.max(1, maxEnd - minDay);
	const maxLabelCols = Math.min(20, Math.max(10, Math.floor(maxWidth * 0.35)));
	const labelWidth = Math.min(
		maxLabelCols,
		Math.max(...tasks.map((t) => visibleWidth(t.name))),
	);
	const barWidth = maxWidth - labelWidth - 3; // "<label> │ <bar>"
	if (barWidth < 8) return undefined;

	const lines: string[] = [];
	if (title) {
		lines.push(mdTheme.heading(mdTheme.bold(truncateToWidth(title, maxWidth, "…"))));
	}

	let lastSection = "";
	for (const task of tasks) {
		if (task.section && task.section !== lastSection) {
			if (lines.length > 0) lines.push("");
			lines.push(mdTheme.bold(truncateToWidth(task.section, maxWidth, "…")));
			lastSection = task.section;
		}

		const clippedName =
			visibleWidth(task.name) > labelWidth
				? truncateToWidth(task.name, labelWidth, "…")
				: task.name;
		const namePad = " ".repeat(Math.max(0, labelWidth - visibleWidth(clippedName)));

		const startCol = Math.min(
			barWidth - 1,
			Math.max(0, Math.floor(((task.start - minDay) / totalSpan) * barWidth)),
		);
		const spanCols = Math.max(
			1,
			Math.min(barWidth - startCol, Math.round((task.duration / totalSpan) * barWidth)),
		);
		const glyph = task.status === "done" ? "▓" : task.status === "crit" ? "█" : "█";
		const emptyBefore = " ".repeat(startCol);
		const emptyAfter = " ".repeat(Math.max(0, barWidth - startCol - spanCols));
		const bar = `${emptyBefore}${mdTheme.heading(glyph.repeat(spanCols))}${emptyAfter}`;
		lines.push(`${clippedName}${namePad} ${mdTheme.codeBlockBorder("│")} ${bar}`);
	}

	const width = Math.max(...lines.map((l) => visibleWidth(l)));
	return { lines, width };
}

// ============================================================================
// Public Mermaid renderer with bounded cache + LR->TD auto-reflow
// ============================================================================

const ART_CACHE_MAX = 64;
const artCache = new Map<string, LovelyArt | null>();

function renderArtCached(lovely: LovelyMermaidModule, src: string): LovelyArt | null {
	const existing = artCache.get(src);
	if (existing !== undefined) return existing;
	let art: LovelyArt | null = null;
	try {
		art = lovely.render(src);
	} catch {
		art = null;
	}
	if (artCache.size >= ART_CACHE_MAX) {
		artCache.clear();
	}
	artCache.set(src, art);
	return art;
}

export interface MermaidRenderOptions {
	maxWidth: number;
	theme: MarkdownTheme;
	piTheme?: { getFgAnsi?: (color: string) => string };
	preserveOuterBg?: boolean;
}

export type MermaidRenderResult =
	| {
			ok: true;
			lines: string[];
			width: number;
			reflowed: boolean;
			titleSuffix?: string;
	  }
	| {
			ok: false;
			tooWide: boolean;
			neededWidth?: number;
	  };

/**
 * Render a Mermaid diagram (including dialect fences) to ANSI-styled terminal lines.
 * Automatically retries wide flowcharts in the perpendicular orientation (LR/RL <-> TD)
 * when the original layout exceeds `maxWidth`.
 */
export function renderMermaidDiagram(
	code: string,
	lang: string | undefined,
	options: MermaidRenderOptions,
): MermaidRenderResult {
	const src = normalizeMermaidSource(code, lang);
	if (!src) return { ok: false, tooWide: false };

	const firstLine = firstNonCommentLine(src);
	if (/^gantt\b/i.test(firstLine)) {
		const gantt = renderGanttChart(src, options.maxWidth, options.theme);
		if (gantt) {
			return { ok: true, lines: gantt.lines, width: gantt.width, reflowed: false };
		}
		return { ok: false, tooWide: false };
	}

	const lovely = loadLovelyMermaid();
	if (!lovely) return { ok: false, tooWide: false };

	const art = renderArtCached(lovely, src);
	if (!art || art.plain.length === 0) {
		return { ok: false, tooWide: false };
	}

	const palette = buildMermaidPalette(options.theme, options.piTheme);
	const preserveOuterBg = options.preserveOuterBg === true;

	if (art.width <= options.maxWidth) {
		return {
			ok: true,
			lines: colorizeArt(lovely, art, palette, preserveOuterBg),
			width: art.width,
			reflowed: false,
		};
	}

	// Wide flowchart: try auto-reflowing to perpendicular orientation (LR/RL -> TD, TD/TB/BT -> LR).
	let bestWidth = art.width;
	const alt = buildAlternateOrientation(src);
	if (alt) {
		const altArt = renderArtCached(lovely, alt.src);
		if (altArt && altArt.plain.length > 0) {
			if (altArt.width <= options.maxWidth) {
				return {
					ok: true,
					lines: colorizeArt(lovely, altArt, palette, preserveOuterBg),
					width: altArt.width,
					reflowed: true,
					titleSuffix: alt.suffix,
				};
			}
			bestWidth = Math.min(bestWidth, altArt.width);
		}
	}

	return { ok: false, tooWide: true, neededWidth: bestWidth };
}

/**
 * Returns true if a `codespan` text looks like a pre-rendered Mermaid / ASCII diagram line
 * (either ANSI-colored from Pi's built-in mermaid transformer or plain box-drawing from
 * `pi-cc-extensions` / `grok-mermaid`), so `inlineCodePills` won't highlight it as a code pill.
 */
export function isDiagramCodeSpanText(text: string): boolean {
	if (text.includes("\x1b")) return true;
	if (text.length >= 3 && DIAGRAM_GLYPH_RE.test(text)) {
		// Box-drawing / bar-chart line (not a single arrow inside prose like `A → B`).
		const glyphCount = Array.from(text).filter((ch) => DIAGRAM_GLYPH_RE.test(ch)).length;
		if (glyphCount >= 2 || /^[\s\u00a0]*[┌┐└┘├┤┬┴┼─│╭╮╰╯╔╗╚╝═║]/.test(text)) {
			return true;
		}
	}
	return false;
}

/**
 * Returns true when a `paragraph` token consists exclusively of pre-rendered diagram lines
 * (alternating `codespan` and `br` tokens, e.g. emitted by Pi's `mermaidMarkdownTransformer`
 * or `pi-cc-extensions`'s `grok-mermaid`). Such paragraphs must skip prose wrapping so
 * leading indentation and box-drawing alignment stay exact.
 */
export function isPreRenderedDiagramParagraph(token: Token): boolean {
	if (token.type !== "paragraph" || !("tokens" in token) || !Array.isArray(token.tokens)) {
		return false;
	}
	const children = token.tokens as Token[];
	if (children.length < 3) return false;
	let codeSpanCount = 0;
	let brCount = 0;
	let hasDiagramGlyphOrAnsi = false;

	for (const child of children) {
		if (child.type === "codespan") {
			codeSpanCount++;
			const text = "text" in child && typeof child.text === "string" ? child.text : "";
			if (text.includes("\x1b") || DIAGRAM_GLYPH_RE.test(text)) {
				hasDiagramGlyphOrAnsi = true;
			}
			continue;
		}
		if (child.type === "br") {
			brCount++;
			continue;
		}
		if (child.type === "text" && "text" in child && typeof child.text === "string") {
			if (child.text.trim() === "") continue;
		}
		return false;
	}

	return codeSpanCount >= 2 && brCount >= 1 && hasDiagramGlyphOrAnsi;
}

const MERMAID_WARNING_LINE_RE =
	/^(`+)[ ]?(?:\x1b\[[0-9;]*m)*Mermaid diagram not rendered: [^\n]+(?:\x1b\[[0-9;]*m)*[ ]?\1[ \t]*$/;

/**
 * When Pi's built-in `mermaidMarkdownTransformer` rejects a top-level Mermaid block (due to
 * width on an LR diagram or advisory parser warnings), it leaves the raw ```mermaid fence
 * followed by a `` `Mermaid diagram not rendered: ...` `` warning line (often separated by
 * a blank line because `token.raw` ends with `\n`). If our renderer can render that block
 * within `availableWidth`, strip the stale warning line.
 */
export function stripRedundantMermaidWarnings(markdown: string, availableWidth: number): string {
	if (!markdown.includes("Mermaid diagram not rendered:")) return markdown;
	const lovely = loadLovelyMermaid();
	if (!lovely) return markdown;

	const innerWidth = Math.max(16, availableWidth - 4);
	const lines = markdown.split("\n");
	const out: string[] = [];
	let i = 0;

	while (i < lines.length) {
		const line = lines[i]!;
		const openMatch = /^( {0,3})(`{3,}|~{3,})[ \t]*(\S*)/.exec(line);
		if (openMatch && isMermaidLang(openMatch[3])) {
			const markerChar = openMatch[2]![0]!;
			const markerLen = openMatch[2]!.length;
			let j = i + 1;
			while (j < lines.length) {
				const closeMatch = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(lines[j]!);
				if (closeMatch && closeMatch[1]![0] === markerChar && closeMatch[1]!.length >= markerLen) {
					break;
				}
				j++;
			}
			if (j < lines.length) {
				const blockBody = lines.slice(i + 1, j).join("\n");
				// Pi emits `${token.raw}\n${codeSpan(warning)}  \n`, so there may be blank line(s)
				// between the closing fence and the warning line.
				let warnIdx = j + 1;
				while (warnIdx < lines.length && lines[warnIdx]!.trim() === "") {
					warnIdx++;
				}
				const warnLine = warnIdx < lines.length ? lines[warnIdx]! : "";
				// Emit the code block itself.
				for (let k = i; k <= j; k++) out.push(lines[k]!);
				if (MERMAID_WARNING_LINE_RE.test(warnLine)) {
					const src = normalizeMermaidSource(blockBody, openMatch[3]);
					let canRender = false;
					const art = renderArtCached(lovely, src);
					if (art && art.plain.length > 0 && art.width <= innerWidth) {
						canRender = true;
					} else {
						const alt = buildAlternateOrientation(src);
						if (alt) {
							const altArt = renderArtCached(lovely, alt.src);
							if (altArt && altArt.plain.length > 0 && altArt.width <= innerWidth) {
								canRender = true;
							}
						}
					}
					if (canRender) {
						i = warnIdx + 1;
						continue;
					}
				}
				i = j + 1;
				continue;
			}
		}
		out.push(line);
		i++;
	}

	return out.join("\n");
}

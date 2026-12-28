import {
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi,
	type MarkdownTheme,
} from "@earendil-works/pi-tui";

export const MIN_BOX_WIDTH = 16;

export type ButtonAction = "copy" | "toggle";

export interface BoxButton {
	blockId: number;
	action: ButtonAction;
	label: string;
	styled: string;
}

export interface Hit {
	row: number;
	bottom?: number;
	start: number;
	end: number;
	blockId: number;
	action: ButtonAction;
}

const MARKER_PREFIX = "\x1b_pi:mdr:";
const MARKER_RE = /\x1b_pi:mdr:(\d+):(copy|toggle):(\d+)(?::(\d+))?\x07/g;

export function encodeButtonMarker(blockId: number, action: ButtonAction, visibleLen: number, height?: number): string {
	return `${MARKER_PREFIX}${blockId}:${action}:${visibleLen}${height ? `:${height}` : ""}\x07`;
}

export function stripMarkers(rawLines: string[]): { lines: string[]; hits: Hit[] } {
	const lines: string[] = [];
	const hits: Hit[] = [];

	for (let row = 0; row < rawLines.length; row++) {
		const raw = rawLines[row]!;
		if (!raw.includes(MARKER_PREFIX)) {
			lines.push(raw);
			continue;
		}

		let cleaned = "";
		let lastIndex = 0;
		MARKER_RE.lastIndex = 0;
		let match: RegExpExecArray | null;

		while ((match = MARKER_RE.exec(raw)) !== null) {
			cleaned += raw.slice(lastIndex, match.index);
			const start = visibleWidth(cleaned);
			const blockId = Number.parseInt(match[1]!, 10);
			const action = match[2] as ButtonAction;
			const len = Number.parseInt(match[3]!, 10);
			if (Number.isFinite(blockId) && Number.isFinite(len) && len > 0) {
				const bottom = match[4] ? row + Number(match[4]) - 1 : undefined;
				hits.push({ row, bottom, start, end: start + len, blockId, action });
			}
			lastIndex = match.index + match[0].length;
		}

		cleaned += raw.slice(lastIndex);
		lines.push(cleaned);
	}

	return { lines, hits };
}

export function languageLabel(lang: string | undefined): string {
	if (!lang) return "";
	return lang.trim().split(/\s+/, 1)[0] ?? "";
}

export type FrameLine = string | { text: string; bgAnsi?: string };

export interface TitleSuffix {
	text: string;
	styled: string;
}

function buildTopBorder(
	width: number,
	title: string,
	buttons: BoxButton[],
	border: (text: string) => string,
	styleTitle: (text: string) => string,
	titleSuffix?: TitleSuffix,
	height?: number,
): string {
	// Outer corners take 2 columns: "╭" + inner + "╮".
	const innerSpan = Math.max(2, width - 2);

	// Right-side buttons: "  btn1  btn2  ─"
	let rightRendered = "";
	let rightWidth = 0;
	if (buttons.length > 0) {
		const parts: string[] = [];
		let totalBtnWidth = 0;
		for (const btn of buttons) {
			const w = visibleWidth(btn.label);
			parts.push(`${encodeButtonMarker(btn.blockId, btn.action, w, height)}${btn.styled}`);
			totalBtnWidth += w;
		}
		const gapCount = buttons.length - 1;
		const candidateWidth = 1 + totalBtnWidth + gapCount * 2 + 1 + 1; // " " + btns + " " + "─"
		if (candidateWidth + 4 <= innerSpan) {
			rightRendered = ` ${parts.join("  ")} ${border("─")}`;
			rightWidth = candidateWidth;
		}
	}

	// Left-side title: "─ <title> [suffix] "
	let leftRendered = "";
	let leftWidth = 0;
	if (title.length > 0) {
		const maxLeftWidth = innerSpan - rightWidth - 4; // room for "─ ", " ", and at least 1 fill dash
		if (maxLeftWidth >= 3) {
			const suffixW = titleSuffix ? visibleWidth(titleSuffix.text) : 0;
			const useSuffix =
				Boolean(titleSuffix && suffixW > 0) && maxLeftWidth >= suffixW + 5; // keep >=3 cols for title + "  " gap
			const maxTitleWidth = useSuffix ? maxLeftWidth - suffixW - 2 : maxLeftWidth;
			const clipped =
				visibleWidth(title) > maxTitleWidth
					? truncateToWidth(title, maxTitleWidth, "…")
					: title;
			const clippedWidth = visibleWidth(clipped);
			if (useSuffix && titleSuffix) {
				leftRendered = `${border("─")} ${styleTitle(clipped)}  ${titleSuffix.styled} `;
				leftWidth = 2 + clippedWidth + 2 + suffixW + 1;
			} else {
				leftRendered = `${border("─")} ${styleTitle(clipped)} `;
				leftWidth = 2 + clippedWidth + 1;
			}
		}
	}

	const fillCount = Math.max(0, innerSpan - leftWidth - rightWidth);
	const line = `${border("╭")}${leftRendered}${border("─".repeat(fillCount))}${rightRendered}${border("╮")}`;
	return visibleWidth(line) > width ? truncateToWidth(line, width, "") : line;
}

function padInteriorLine(
	content: string,
	innerWidth: number,
	border: (text: string) => string,
	preserveOuterBg: boolean,
	rowBg?: string,
	outerBgAnsi?: string,
): string {
	let safe = content;
	const w = visibleWidth(safe);
	if (w > innerWidth) {
		safe = truncateToWidth(safe, innerWidth, "");
	}
	const pad = Math.max(0, innerWidth - visibleWidth(safe));
	if (rowBg) {
		const resetInner = "\x1b[39;22;23;24;29m";
		const bgRestore = preserveOuterBg ? (outerBgAnsi ?? "") : "\x1b[49m";
		return `${border("│")}${rowBg} ${safe}${resetInner}${rowBg}${" ".repeat(pad)} ${bgRestore}${border("│")}`;
	}
	// Reset inner styles before padding/right border without nuking an enclosing message background.
	const reset = preserveOuterBg ? "\x1b[39;22;23;24;29m" : "\x1b[39;49;22;23;24;29m";
	return `${border("│")} ${safe}${reset}${" ".repeat(pad)} ${border("│")}`;
}

export interface FrameOptions {
	width: number;
	title: string;
	bodyLines: FrameLine[];
	buttons: BoxButton[];
	border: (text: string) => string;
	styleTitle: (text: string) => string;
	/** Optional pre-styled badge rendered right after the title (e.g. diff `+3 -1` stats). */
	titleSuffix?: TitleSuffix;
	/** Add a subtle blank line at top/bottom inside the frame (great for Markdown preview cards). */
	padVertical?: boolean;
	/** Whether to wrap body lines to innerWidth (true for raw code; false for pre-wrapped Markdown). */
	wrapBody?: boolean;
	/** Keep enclosing background (e.g. userMessageBg) intact across padding and right border. */
	preserveOuterBg?: boolean;
	/** Explicit ANSI background sequence to restore before the right border when preserveOuterBg is true and rows use custom row backgrounds. */
	outerBgAnsi?: string;
}

export function renderFrame(options: FrameOptions): string[] | undefined {
	const {
		width,
		title,
		bodyLines,
		buttons,
		border,
		styleTitle,
		titleSuffix,
		padVertical = false,
		wrapBody = false,
		preserveOuterBg = false,
		outerBgAnsi,
	} = options;

	if (width < MIN_BOX_WIDTH) return undefined;
	const innerWidth = width - 4;
	if (innerWidth < 4) return undefined;

	const lines: string[] = [];
	lines.push(""); // Fill the header once wrapping determines the frame height.

	if (padVertical) {
		lines.push(padInteriorLine("", innerWidth, border, preserveOuterBg, undefined, outerBgAnsi));
	}

	const sourceLines: FrameLine[] = bodyLines.length > 0 ? bodyLines : [""];
	for (const entry of sourceLines) {
		const rawLine = typeof entry === "string" ? entry : entry.text;
		const rowBg = typeof entry === "string" ? undefined : entry.bgAnsi;
		if (wrapBody) {
			const wrapped = wrapTextWithAnsi(rawLine, innerWidth);
			if (wrapped.length === 0) {
				lines.push(padInteriorLine("", innerWidth, border, preserveOuterBg, rowBg, outerBgAnsi));
			} else {
				for (const segment of wrapped) {
					lines.push(padInteriorLine(segment, innerWidth, border, preserveOuterBg, rowBg, outerBgAnsi));
				}
			}
		} else {
			lines.push(padInteriorLine(rawLine, innerWidth, border, preserveOuterBg, rowBg, outerBgAnsi));
		}
	}

	if (padVertical) {
		lines.push(padInteriorLine("", innerWidth, border, preserveOuterBg, undefined, outerBgAnsi));
	}

	lines.push(border(`╰${"─".repeat(Math.max(0, width - 2))}╯`));
	lines[0] = buildTopBorder(width, title, buttons, border, styleTitle, titleSuffix, lines.length);
	return lines;
}

export interface CodeBoxOptions {
	code: string;
	lang: string | undefined;
	width: number;
	theme: MarkdownTheme;
	buttons: BoxButton[];
	titleOverride?: string;
	styleTitle?: (text: string) => string;
	preserveOuterBg?: boolean;
}

export function renderCodeBox(options: CodeBoxOptions): string[] | undefined {
	const {
		code,
		lang,
		width,
		theme,
		buttons,
		titleOverride,
		styleTitle,
		preserveOuterBg = false,
	} = options;
	if (width < MIN_BOX_WIDTH) return undefined;

	const title = titleOverride ?? languageLabel(lang);
	let highlighted: string[];
	if (theme.highlightCode) {
		try {
			highlighted = theme.highlightCode(code, lang);
		} catch {
			highlighted = code.split("\n").map((l) => theme.codeBlock(l));
		}
	} else {
		highlighted = code.split("\n").map((l) => theme.codeBlock(l));
	}

	const titleFn =
		styleTitle ??
		((t: string) => (typeof theme.quote === "function" ? theme.quote(t) : theme.codeBlockBorder(t)));

	return renderFrame({
		width,
		title,
		bodyLines: highlighted,
		buttons,
		border: (t) => theme.codeBlockBorder(t),
		styleTitle: titleFn,
		padVertical: false,
		wrapBody: true,
		preserveOuterBg,
	});
}

export interface PreviewCardOptions {
	renderedLines: string[];
	width: number;
	depth: number;
	theme: MarkdownTheme;
	buttons: BoxButton[];
	preserveOuterBg?: boolean;
}

export function renderMarkdownPreviewCard(options: PreviewCardOptions): string[] | undefined {
	const { renderedLines, width, theme, buttons, preserveOuterBg = false } = options;
	if (width < MIN_BOX_WIDTH) return undefined;

	// Trim trailing empty lines from inner Markdown so vertical padding is balanced.
	const trimmed = renderedLines.slice();
	while (trimmed.length > 1 && trimmed[trimmed.length - 1]!.trim() === "") {
		trimmed.pop();
	}
	while (trimmed.length > 1 && trimmed[0]!.trim() === "") {
		trimmed.shift();
	}

	const title = "markdown";
	const borderFn = (t: string) =>
		typeof theme.quoteBorder === "function" ? theme.quoteBorder(t) : theme.codeBlockBorder(t);
	const titleFn = (t: string) => theme.heading(t);

	return renderFrame({
		width,
		title,
		bodyLines: trimmed,
		buttons,
		border: borderFn,
		styleTitle: titleFn,
		padVertical: true,
		wrapBody: false,
		preserveOuterBg,
	});
}

export interface RichPreviewCardOptions {
	title: string;
	bodyLines: string[];
	width: number;
	theme: MarkdownTheme;
	buttons: BoxButton[];
	styleTitle?: (text: string) => string;
	padVertical?: boolean;
	wrapBody?: boolean;
	preserveOuterBg?: boolean;
}

export function renderRichPreviewCard(options: RichPreviewCardOptions): string[] | undefined {
	const {
		title,
		bodyLines,
		width,
		theme,
		buttons,
		styleTitle,
		padVertical = true,
		wrapBody = false,
		preserveOuterBg = false,
	} = options;
	if (width < MIN_BOX_WIDTH) return undefined;

	const borderFn = (t: string) =>
		typeof theme.quoteBorder === "function" ? theme.quoteBorder(t) : theme.codeBlockBorder(t);
	const titleFn = styleTitle ?? ((t: string) => theme.heading(t));

	return renderFrame({
		width,
		title,
		bodyLines,
		buttons,
		border: borderFn,
		styleTitle: titleFn,
		padVertical,
		wrapBody,
		preserveOuterBg,
	});
}

export interface ImageCardOptions {
	title: string;
	imageLines: string[];
	width: number;
	theme: MarkdownTheme;
	buttons: BoxButton[];
	styleTitle?: (text: string) => string;
}

/**
 * Header + inline terminal image lines + bottom rule (without side `│` borders on image rows,
 * so Kitty/iTerm2 pixel placements remain cleanly aligned and compatible with TuiAltScreen cropping).
 */
export function renderImageCard(options: ImageCardOptions): string[] | undefined {
	const { title, imageLines, width, theme, buttons, styleTitle } = options;
	if (width < MIN_BOX_WIDTH || imageLines.length === 0) return undefined;

	const borderFn = (t: string) =>
		typeof theme.quoteBorder === "function" ? theme.quoteBorder(t) : theme.codeBlockBorder(t);
	const titleFn = styleTitle ?? ((t: string) => theme.heading(t));

	return [
		buildTopBorder(width, title, buttons, borderFn, titleFn),
		...imageLines,
		borderFn(`╰${"─".repeat(Math.max(0, width - 2))}╯`),
	];
}

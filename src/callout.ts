import { visibleWidth, type MarkdownTheme, type Token, type Tokens } from "@earendil-works/pi-tui";
import { wrapRichAnsi } from "./wrap.ts";

export type CalloutKind = "note" | "tip" | "important" | "warning" | "caution";

interface CalloutMeta {
	kind: CalloutKind;
	icon: string;
	label: string;
	themeColor: "accent" | "success" | "warning" | "error";
}

const CALLOUT_META: Record<CalloutKind, CalloutMeta> = {
	note: { kind: "note", icon: "ℹ", label: "Note", themeColor: "accent" },
	tip: { kind: "tip", icon: "✦", label: "Tip", themeColor: "success" },
	important: { kind: "important", icon: "◈", label: "Important", themeColor: "accent" },
	warning: { kind: "warning", icon: "▲", label: "Warning", themeColor: "warning" },
	caution: { kind: "caution", icon: "✕", label: "Caution", themeColor: "error" },
};

const CALLOUT_TAG_RE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:[ \t]*(\r?\n|$)|[ \t]+)?/i;

export interface ParsedCallout {
	meta: CalloutMeta;
	bodyTokens: Token[];
}

/**
 * Detect a GitHub-style callout (`> [!NOTE]`, `> [!WARNING]`, etc.) at the start of a
 * blockquote token, returning cloned body tokens with the `[!KIND]` tag stripped.
 */
export function parseCallout(token: Tokens.Blockquote): ParsedCallout | undefined {
	const children = token.tokens;
	if (!children || children.length === 0) return undefined;

	const first = children[0]!;
	if (first.type !== "paragraph" || !("tokens" in first) || !Array.isArray(first.tokens)) {
		return undefined;
	}

	const inlineTokens = first.tokens as Token[];
	if (inlineTokens.length === 0) return undefined;

	const lead = inlineTokens[0]!;
	if (lead.type !== "text" || typeof lead.text !== "string") return undefined;

	const match = CALLOUT_TAG_RE.exec(lead.text);
	if (!match) return undefined;

	const kind = match[1]!.toLowerCase() as CalloutKind;
	const meta = CALLOUT_META[kind];
	if (!meta) return undefined;

	const remainder = lead.text.slice(match[0].length);
	const newInline: Token[] = [];
	if (remainder.length > 0) {
		newInline.push({ ...lead, text: remainder, raw: remainder } as Token);
	}
	for (let i = 1; i < inlineTokens.length; i++) {
		const tok = inlineTokens[i]!;
		// Drop an immediate soft/hard line break right after `[!NOTE]`.
		if (newInline.length === 0 && tok.type === "br") continue;
		newInline.push(tok);
	}

	const bodyTokens: Token[] = [];
	if (newInline.length > 0) {
		bodyTokens.push({
			...first,
			tokens: newInline,
		} as Token);
	}
	for (let i = 1; i < children.length; i++) {
		bodyTokens.push(children[i]!);
	}

	return { meta, bodyTokens };
}

export interface CalloutStyleContext {
	renderToken: (token: Token, width: number, nextTokenType?: string) => string[];
	theme: MarkdownTheme;
	styleSemantic: (
		color: CalloutMeta["themeColor"],
		text: string,
		mdTheme: MarkdownTheme,
	) => string;
}

/**
 * Render a GitHub callout with a colored thick left bar (`┃ `), bold semantic icon + label,
 * and properly wrapped inner Markdown content (lists, math, code boxes, mermaid, etc.).
 */
export function renderCallout(
	parsed: ParsedCallout,
	width: number,
	nextTokenType: string | undefined,
	ctx: CalloutStyleContext,
): string[] {
	if (width < 6) {
		const fallback: string[] = [];
		for (let i = 0; i < parsed.bodyTokens.length; i++) {
			fallback.push(
				...ctx.renderToken(parsed.bodyTokens[i]!, width, parsed.bodyTokens[i + 1]?.type),
			);
		}
		return fallback;
	}

	const colorize = (text: string) => ctx.styleSemantic(parsed.meta.themeColor, text, ctx.theme);
	const bar = colorize("┃ ");
	const barWidth = visibleWidth(bar);
	const innerWidth = Math.max(1, width - barWidth);

	const lines: string[] = [];
	const header = colorize(ctx.theme.bold(`${parsed.meta.icon} ${parsed.meta.label}`));
	for (const wrappedHeader of wrapRichAnsi(header, innerWidth)) {
		lines.push(bar + wrappedHeader);
	}

	const bodyLines: string[] = [];
	for (let i = 0; i < parsed.bodyTokens.length; i++) {
		const child = parsed.bodyTokens[i]!;
		const childNext = parsed.bodyTokens[i + 1]?.type;
		const rendered = ctx.renderToken(child, innerWidth, childNext);
		for (const line of rendered) {
			if (line === "") {
				bodyLines.push("");
			} else if (visibleWidth(line) <= innerWidth) {
				bodyLines.push(line);
			} else {
				bodyLines.push(...wrapRichAnsi(line, innerWidth));
			}
		}
	}

	// Trim trailing blank lines inside callout so the left bar ends cleanly.
	while (bodyLines.length > 0 && bodyLines[bodyLines.length - 1] === "") {
		bodyLines.pop();
	}

	for (const line of bodyLines) {
		lines.push(bar + line);
	}

	if (nextTokenType && nextTokenType !== "space") {
		lines.push("");
	}
	return lines;
}

// ============================================================================
// Safe inline HTML normalization (<br>, <sup>, <sub>, <kbd>)
// ============================================================================

const SUPERSCRIPT_MAP: Record<string, string> = {
	"0": "⁰",
	"1": "¹",
	"2": "²",
	"3": "³",
	"4": "⁴",
	"5": "⁵",
	"6": "⁶",
	"7": "⁷",
	"8": "⁸",
	"9": "⁹",
	"+": "⁺",
	"-": "⁻",
	"=": "⁼",
	"(": "⁽",
	")": "⁾",
	a: "ᵃ",
	b: "ᵇ",
	c: "ᶜ",
	d: "ᵈ",
	e: "ᵉ",
	f: "ᶠ",
	g: "ᵍ",
	h: "ʰ",
	i: "ⁱ",
	j: "ʲ",
	k: "ᵏ",
	l: "ˡ",
	m: "ᵐ",
	n: "ⁿ",
	o: "ᵒ",
	p: "ᵖ",
	r: "ʳ",
	s: "ˢ",
	t: "ᵗ",
	u: "ᵘ",
	v: "ᵛ",
	w: "ʷ",
	x: "ˣ",
	y: "ʸ",
	z: "ᶻ",
};

const SUBSCRIPT_MAP: Record<string, string> = {
	"0": "₀",
	"1": "₁",
	"2": "₂",
	"3": "₃",
	"4": "₄",
	"5": "₅",
	"6": "₆",
	"7": "₇",
	"8": "₈",
	"9": "₉",
	"+": "₊",
	"-": "₋",
	"=": "₌",
	"(": "₍",
	")": "₎",
	a: "ₐ",
	e: "ₑ",
	h: "ₕ",
	i: "ᵢ",
	j: "ⱼ",
	k: "ₖ",
	l: "ₗ",
	m: "ₘ",
	n: "ₙ",
	o: "ₒ",
	p: "ₚ",
	r: "ᵣ",
	s: "ₛ",
	t: "ₜ",
	u: "ᵤ",
	v: "ᵥ",
	x: "ₓ",
};

function toUnicodeScript(text: string, kind: "sup" | "sub"): string {
	const map = kind === "sup" ? SUPERSCRIPT_MAP : SUBSCRIPT_MAP;
	const trimmed = text.trim();
	if (!trimmed) return "";
	let converted = "";
	for (const ch of trimmed) {
		const mapped = map[ch];
		if (!mapped) {
			return kind === "sup" ? `^(${trimmed})` : `_${trimmed}`;
		}
		converted += mapped;
	}
	return converted;
}

const BR_TAG_RE = /^<br\s*\/?>$/i;
const OPEN_TAG_RE = /^<(sup|sub|kbd)>$/i;
const CLOSE_TAG_RE = /^<\/(sup|sub|kbd)>$/i;

/**
 * Transform safe inline HTML tags (`<br>`, `<sup>...</sup>`, `<sub>...</sub>`, `<kbd>...</kbd>`)
 * inside a marked inline token array without mutating the input array or touching code spans.
 */
export function normalizeInlineHtmlTokens(tokens: Token[]): Token[] {
	let hasCandidate = false;
	for (const tok of tokens) {
		if (tok.type === "html") {
			hasCandidate = true;
			break;
		}
	}
	if (!hasCandidate) return tokens;

	const out: Token[] = [];
	let i = 0;

	while (i < tokens.length) {
		const tok = tokens[i]!;
		if (tok.type === "html" && typeof tok.raw === "string") {
			const rawTrimmed = tok.raw.trim();
			if (BR_TAG_RE.test(rawTrimmed)) {
				out.push({ type: "br", raw: tok.raw } as Token);
				i++;
				continue;
			}

			const openMatch = OPEN_TAG_RE.exec(rawTrimmed);
			if (openMatch) {
				const tag = openMatch[1]!.toLowerCase() as "sup" | "sub" | "kbd";
				// Scan forward for matching closing tag (only plain text/codespan content).
				let closeIdx = -1;
				let collected = "";
				for (let j = i + 1; j < tokens.length; j++) {
					const inner = tokens[j]!;
					if (inner.type === "html" && typeof inner.raw === "string") {
						const closeMatch = CLOSE_TAG_RE.exec(inner.raw.trim());
						if (closeMatch && closeMatch[1]!.toLowerCase() === tag) {
							closeIdx = j;
							break;
						}
						break;
					}
					if ("text" in inner && typeof inner.text === "string") {
						collected += inner.text;
					} else {
						break;
					}
				}

				if (closeIdx > i) {
					if (tag === "kbd") {
						const label = collected.trim();
						if (label) {
							out.push({ type: "codespan", raw: `\`${label}\``, text: label } as Token);
						}
					} else {
						const script = toUnicodeScript(collected, tag);
						if (script) {
							out.push({ type: "text", raw: script, text: script } as Token);
						}
					}
					i = closeIdx + 1;
					continue;
				}
			}
		}

		out.push(tok);
		i++;
	}

	return out;
}

import { copyToClipboard, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
	Markdown,
	TuiAltScreen,
	visibleWidth,
	type MarkdownTheme,
	type Token,
	type Tokens,
	type TUI,
	type TuiMouseEvent,
	type TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import {
	languageLabel,
	renderCodeBox,
	renderImageCard,
	renderMarkdownPreviewCard,
	renderRichPreviewCard,
	stripMarkers,
	type BoxButton,
	type Hit,
} from "./box.ts";
import { normalizeInlineHtmlTokens, parseCallout, renderCallout } from "./callout.ts";
import type { MarkdownRenderConfig } from "./config.ts";
import {
	detectImplicitDiff,
	inferLanguageFromMarkdownContext,
	isDiffLang,
	renderDiffBox,
	renderDiffLines,
	type DiffThemeLike,
} from "./diff.ts";
import { isMarkdownLang } from "./fence-repair.ts";
import {
	isClosedCodeFence,
	renderMathImage,
	renderMermaidImage,
	resolveGraphicsPalette,
	shouldUseMathImage,
	supportsTerminalImages,
} from "./graphics.ts";
import {
	isMathLang,
	preprocessMarkdownMath,
	renderEnhancedLatex,
	stripOuterMathDelimiters,
} from "./math.ts";
import {
	isDiagramCodeSpanText,
	isMermaidLang,
	isPreRenderedDiagramParagraph,
	renderMermaidDiagram,
} from "./mermaid.ts";
import { installScrollResizeAnchor } from "./scroll-anchor.ts";
import { installStickyHeader } from "./sticky-header.ts";
import { wrapRichAnsi } from "./wrap.ts";

const SLOT_KEY = Symbol.for("pi.canvas.slot.v1");
const STATE_KEY = Symbol.for("pi.canvas.state.v1");
const DEPTH_KEY = Symbol.for("pi.canvas.depth.v1");
const ROOT_STATE_KEY = Symbol.for("pi.canvas.root-state.v1");
const PILL_WRAPPED_KEY = Symbol.for("pi.canvas.pill-wrapped.v1");

const COPIED_FEEDBACK_MS = 1500;

const UNORDERED_BULLETS = ["• ", "◦ ", "▪ "] as const;

interface InlineStyleContext {
	applyText: (text: string) => string;
	stylePrefix: string;
}

interface MarkdownInternals {
	text?: string;
	paddingX?: number;
	theme: MarkdownTheme;
	defaultTextStyle?: {
		color?: (text: string) => string;
		bgColor?: (text: string) => string;
		bold?: boolean;
		italic?: boolean;
		strikethrough?: boolean;
		underline?: boolean;
	};
	options?: {
		preserveOrderedListMarkers?: boolean;
		preserveBackslashEscapes?: boolean;
		renderLatex?: boolean;
		transform?: (text: string, width: number) => string;
	};
	invalidate(): void;
	render(width: number): string[];
	renderToken(
		token: Token,
		width: number,
		nextTokenType?: string,
		styleContext?: InlineStyleContext,
	): string[];
	renderInlineTokens(tokens: Token[], styleContext?: InlineStyleContext): string;
	renderList(
		token: Tokens.List,
		depth: number,
		width: number,
		styleContext?: InlineStyleContext,
	): string[];
	wrapCellText?(text: string, maxWidth: number, stylePrefix?: string): string[];
	getStylePrefix(styleFn: (text: string) => string): string;
	applyBlockTextStyle?(text: string, styleContext?: InlineStyleContext): string;
	getOrderedListMarker?(item: Tokens.ListItem): string | undefined;
	handleMouse?(event: TuiMouseEvent): TuiMouseEventResult | undefined;
	[STATE_KEY]?: RootState;
	[DEPTH_KEY]?: number;
	[ROOT_STATE_KEY]?: RootState;
}

interface BlockEntry {
	code: string;
	lang: string | undefined;
	isMarkdown: boolean;
}

interface PressedButton {
	x: number;
	y: number;
	blockId: number;
	action: Hit["action"];
}

interface RootState {
	nextId: number;
	ids: Map<string, number>;
	blocks: Map<number, BlockEntry>;
	rawBlocks: Set<number>;
	copiedBlockId: number | undefined;
	copiedTimer: ReturnType<typeof setTimeout> | undefined;
	pressed: PressedButton | undefined;
	full: boolean | undefined;
	version: number;
	out?: {
		raw: string[];
		lines: string[];
		hits: Hit[];
		copiedBlockId: number | undefined;
		rawKey: string;
	};
}

interface PatchHandlers {
	render(this: MarkdownInternals, width: number): string[];
	renderToken(
		this: MarkdownInternals,
		token: Token,
		width: number,
		nextTokenType?: string,
		styleContext?: InlineStyleContext,
	): string[];
	renderInlineTokens(
		this: MarkdownInternals,
		tokens: Token[],
		styleContext?: InlineStyleContext,
	): string;
	renderList(
		this: MarkdownInternals,
		token: Tokens.List,
		depth: number,
		width: number,
		styleContext?: InlineStyleContext,
	): string[];
	wrapCellText(
		this: MarkdownInternals,
		text: string,
		maxWidth: number,
		stylePrefix?: string,
	): string[];
	handleMouse(this: MarkdownInternals, event: TuiMouseEvent): TuiMouseEventResult | undefined;
}

interface PatchSlot {
	original: {
		render: MarkdownInternals["render"];
		renderToken: MarkdownInternals["renderToken"];
		renderInlineTokens: MarkdownInternals["renderInlineTokens"];
		renderList: MarkdownInternals["renderList"];
		wrapCellText?: MarkdownInternals["wrapCellText"];
		handleMouse: MarkdownInternals["handleMouse"];
	};
	handlers?: PatchHandlers;
}

export type SemanticColor = "accent" | "success" | "warning" | "error";

export interface PatchRuntime {
	getConfig: () => MarkdownRenderConfig;
	getPillBgAnsi: () => string;
	/** Optional live Pi theme accessor for theme-native diff/diagram palette resolution. */
	getPiTheme?: () => DiffThemeLike | undefined;
	/** Optional theme-aware stylers for secondary UI text (code box titles, buttons, H4 marker) and copy feedback. */
	styleMuted?: (text: string, mdTheme: MarkdownTheme) => string;
	styleSuccess?: (text: string, mdTheme: MarkdownTheme) => string;
	styleSemantic?: (color: SemanticColor, text: string, mdTheme: MarkdownTheme) => string;
	/** When true, only style transcript Markdown components (which carry options.transform) and their recursive preview children, leaving dialog/popup Markdown widgets untouched. */
	onlyTranscriptMarkdown?: boolean;
	isFullscreen?: () => boolean;
	copy?: (text: string) => Promise<void>;
	requestRender?: () => void;
	notifyError?: (message: string) => void;
	feedbackMs?: number;
}

const VERSION_KEY = Symbol.for("pi.canvas.version.v1");

let activeTui: TUI | undefined;
let activeCtx: ExtensionContext | undefined;

function getRenderVersion(): number {
	const g = globalThis as Record<symbol, number | undefined>;
	return g[VERSION_KEY] ?? 0;
}

function nextRenderVersion(): number {
	const g = globalThis as Record<symbol, number | undefined>;
	const next = (g[VERSION_KEY] ?? 0) + 1;
	g[VERSION_KEY] = next;
	return next;
}

export function setActiveTui(tui: TUI | undefined): void {
	activeTui = tui;
}

export function setActiveContext(ctx: ExtensionContext | undefined): void {
	activeCtx = ctx;
}

export function bumpRenderVersion(): void {
	nextRenderVersion();
	activeTui?.invalidate?.();
	activeTui?.requestRender?.();
}

export function defaultIsFullscreen(): boolean {
	return activeTui === undefined || activeTui instanceof TuiAltScreen;
}

function isEffectiveBgAnsi(ansi: string | undefined): ansi is string {
	return Boolean(ansi) && ansi !== "\x1b[49m" && ansi !== "\x1b[0m";
}

function extractOuterBgAnsi(bgColor?: (text: string) => string): string {
	if (typeof bgColor !== "function") return "";
	try {
		const probe = bgColor("\x00");
		const idx = probe.indexOf("\x00");
		if (idx <= 0) return "";
		const prefix = probe.slice(0, idx);
		return isEffectiveBgAnsi(prefix) ? prefix : "";
	} catch {
		return "";
	}
}

function extractPrecedingMarkdownSlice(source: string | undefined, codeToken: Tokens.Code): string {
	if (!source) return "";
	const normalized = source.replace(/\t/g, "   ");
	let idx = codeToken.raw ? normalized.indexOf(codeToken.raw) : -1;
	if (idx < 0 && codeToken.text) {
		const firstLine = codeToken.text.split("\n").find((l) => l.trim().length > 0);
		if (firstLine) {
			const lineIdx = normalized.indexOf(firstLine);
			if (lineIdx > 0) {
				const before = normalized.slice(0, lineIdx);
				const fenceIdx = Math.max(before.lastIndexOf("```"), before.lastIndexOf("~~~"));
				if (fenceIdx >= 0) idx = fenceIdx;
			}
		}
	}
	if (idx <= 0) return "";
	const start = Math.max(0, idx - 600);
	const slice = normalized.slice(start, idx);
	// Stop at the previous fenced code block so unrelated earlier diffs/code don't leak hints.
	const prevFence = Math.max(slice.lastIndexOf("\n```"), slice.lastIndexOf("\n~~~"));
	return prevFence >= 0 ? slice.slice(prevFence + 4) : slice;
}

export function defaultPillBgAnsi(): string {
	const theme = activeCtx?.ui?.theme;
	if (!theme) return "";
	try {
		const pending = theme.getBgAnsi("toolPendingBg");
		if (isEffectiveBgAnsi(pending)) return pending;
		const userBg = theme.getBgAnsi("userMessageBg");
		if (isEffectiveBgAnsi(userBg)) return userBg;
		return "";
	} catch {
		return "";
	}
}

export function defaultStyleMuted(text: string, mdTheme: MarkdownTheme): string {
	const theme = activeCtx?.ui?.theme;
	if (theme) {
		try {
			return theme.fg("muted", text);
		} catch {
			// Fall back to MarkdownTheme quote color below.
		}
	}
	return typeof mdTheme.quote === "function" ? mdTheme.quote(text) : mdTheme.codeBlockBorder(text);
}

export function defaultStyleSuccess(text: string, mdTheme: MarkdownTheme): string {
	const theme = activeCtx?.ui?.theme;
	if (theme) {
		try {
			return theme.fg("success", text);
		} catch {
			// Fall back to MarkdownTheme heading color below.
		}
	}
	return mdTheme.heading(text);
}

export function defaultStyleSemantic(
	color: SemanticColor,
	text: string,
	mdTheme: MarkdownTheme,
): string {
	const theme = activeCtx?.ui?.theme;
	if (theme) {
		try {
			return theme.fg(color, text);
		} catch {
			// Fall back to MarkdownTheme heading color below.
		}
	}
	return mdTheme.heading(text);
}

function getRootState(md: MarkdownInternals): RootState {
	if (md[ROOT_STATE_KEY]) return md[ROOT_STATE_KEY];
	if (!md[STATE_KEY]) {
		md[STATE_KEY] = {
			nextId: 1,
			ids: new Map(),
			blocks: new Map(),
			rawBlocks: new Set(),
			copiedBlockId: undefined,
			copiedTimer: undefined,
			pressed: undefined,
			full: undefined,
			version: getRenderVersion(),
		};
	}
	return md[STATE_KEY];
}

function isEligibleMarkdown(md: MarkdownInternals, onlyTranscript: boolean): boolean {
	if (!onlyTranscript) return true;
	return (md[DEPTH_KEY] ?? 0) > 0 || typeof md.options?.transform === "function";
}

function idForToken(state: RootState, token: Token): number {
	const key = token.raw ?? "";
	let id = state.ids.get(key);
	if (id === undefined) {
		id = state.nextId++;
		state.ids.set(key, id);
	}
	return id;
}

function rawSetKey(rawBlocks: Set<number>): string {
	if (rawBlocks.size === 0) return "";
	return Array.from(rawBlocks)
		.sort((a, b) => a - b)
		.join(",");
}

function renderRichHeading(
	md: MarkdownInternals,
	token: Tokens.Heading,
	width: number,
	nextTokenType: string | undefined,
	styleMuted: (text: string, mdTheme: MarkdownTheme) => string,
): string[] {
	const depth = token.depth;
	const headingStyleFn =
		depth === 1
			? (text: string) => md.theme.heading(md.theme.bold(md.theme.underline(text)))
			: (text: string) => md.theme.heading(md.theme.bold(text));

	const stylePrefix =
		typeof md.getStylePrefix === "function" ? md.getStylePrefix(headingStyleFn) : "";
	const headingStyleContext: InlineStyleContext = {
		applyText: headingStyleFn,
		stylePrefix,
	};

	const headingText = md.renderInlineTokens(token.tokens || [], headingStyleContext);
	const lines: string[] = [];

	if (depth === 1) {
		const wrapped = wrapRichAnsi(headingText, width);
		lines.push(...wrapped);
		const ruleWidth = Math.min(width, Math.max(12, visibleWidth(wrapped[0] ?? headingText)));
		lines.push(md.theme.hr("━".repeat(ruleWidth)));
	} else {
		const prefix =
			depth === 2
				? md.theme.heading(md.theme.bold("▌ "))
				: depth === 3
					? md.theme.heading("▎ ")
					: styleMuted("▸ ", md.theme);
		const prefixWidth = visibleWidth(prefix);
		const wrapped = wrapRichAnsi(headingText, Math.max(1, width - prefixWidth));
		const cont = " ".repeat(prefixWidth);
		for (let i = 0; i < wrapped.length; i++) {
			lines.push((i === 0 ? prefix : cont) + wrapped[i]!);
		}
	}

	if (nextTokenType && nextTokenType !== "space") {
		lines.push("");
	}
	return lines;
}

function renderRichList(
	md: MarkdownInternals,
	token: Tokens.List,
	depth: number,
	width: number,
	styleContext: InlineStyleContext | undefined,
	indentCols: number = depth * 2,
): string[] {
	const lines: string[] = [];
	const indent = " ".repeat(indentCols);
	const startNumber = typeof token.start === "number" ? token.start : 1;

	for (let i = 0; i < token.items.length; i++) {
		const item = token.items[i]!;
		const isLastItem = i === token.items.length - 1;

		let marker: string;
		if (item.task) {
			marker = item.checked ? "☑ " : "☐ ";
		} else if (token.ordered) {
			const preserved = md.options?.preserveOrderedListMarkers
				? md.getOrderedListMarker?.(item)
				: undefined;
			marker = preserved ?? `${startNumber + i}. `;
		} else {
			marker = UNORDERED_BULLETS[Math.min(depth, UNORDERED_BULLETS.length - 1)]!;
		}

		const markerWidth = visibleWidth(marker);
		const firstPrefix = indent + md.theme.listBullet(marker) + (styleContext?.stylePrefix ?? "");
		const continuationPrefix = indent + " ".repeat(markerWidth);
		const itemWidth = Math.max(1, width - indentCols - markerWidth);
		let renderedAnyLine = false;

		for (const itemToken of item.tokens ?? []) {
			if (itemToken.type === "list") {
				lines.push(
					...renderRichList(
						md,
						itemToken as Tokens.List,
						depth + 1,
						width,
						styleContext,
						indentCols + markerWidth,
					),
				);
				renderedAnyLine = true;
				continue;
			}
			const itemLines = md.renderToken(itemToken, itemWidth, undefined, styleContext);
			for (const line of itemLines) {
				for (const wrappedLine of wrapRichAnsi(line, itemWidth)) {
					const linePrefix = renderedAnyLine ? continuationPrefix : firstPrefix;
					lines.push(linePrefix + wrappedLine);
					renderedAnyLine = true;
				}
			}
		}

		if (!renderedAnyLine) {
			lines.push(firstPrefix);
		}
		if (token.loose && !isLastItem) {
			lines.push("");
		}
	}

	return lines;
}

export function installMarkdownPatch(runtime: PatchRuntime): () => void {
	const proto = Markdown.prototype as unknown as MarkdownInternals & { [SLOT_KEY]?: PatchSlot };
	if (typeof proto.render !== "function" || typeof proto.renderToken !== "function") {
		return () => {};
	}

	let slot = proto[SLOT_KEY];
	if (!slot) {
		slot = {
			original: {
				render: proto.render,
				renderToken: proto.renderToken,
				renderInlineTokens: proto.renderInlineTokens,
				renderList: proto.renderList,
				handleMouse: proto.handleMouse,
			},
		};
		proto[SLOT_KEY] = slot;

		proto.render = function (this: MarkdownInternals, width: number) {
			if (slot!.handlers) return slot!.handlers.render.call(this, width);
			return slot!.original.render.call(this, width);
		};
		proto.renderToken = function (this: MarkdownInternals, token, width, nextTokenType, styleContext) {
			if (slot!.handlers) {
				return slot!.handlers.renderToken.call(this, token, width, nextTokenType, styleContext);
			}
			return slot!.original.renderToken.call(this, token, width, nextTokenType, styleContext);
		};
		proto.renderInlineTokens = function (this: MarkdownInternals, tokens, styleContext) {
			if (slot!.handlers) {
				return slot!.handlers.renderInlineTokens.call(this, tokens, styleContext);
			}
			return slot!.original.renderInlineTokens.call(this, tokens, styleContext);
		};
		proto.renderList = function (this: MarkdownInternals, token, depth, width, styleContext) {
			if (slot!.handlers) {
				return slot!.handlers.renderList.call(this, token, depth, width, styleContext);
			}
			return slot!.original.renderList.call(this, token, depth, width, styleContext);
		};
		proto.handleMouse = function (this: MarkdownInternals, event: TuiMouseEvent) {
			if (slot!.handlers) return slot!.handlers.handleMouse.call(this, event);
			return slot!.original.handleMouse?.call(this, event);
		};
	}

	if (!slot.original.wrapCellText && typeof proto.wrapCellText === "function") {
		slot.original.wrapCellText = proto.wrapCellText;
		proto.wrapCellText = function (this: MarkdownInternals, text, maxWidth, stylePrefix) {
			if (slot!.handlers?.wrapCellText) {
				return slot!.handlers.wrapCellText.call(this, text, maxWidth, stylePrefix);
			}
			return slot!.original.wrapCellText!.call(this, text, maxWidth, stylePrefix);
		};
	}

	const onlyTranscript = runtime.onlyTranscriptMarkdown === true;
	const getPiTheme = runtime.getPiTheme ?? (() => activeCtx?.ui?.theme);
	const styleMuted = runtime.styleMuted ?? defaultStyleMuted;
	const styleSuccess = runtime.styleSuccess ?? defaultStyleSuccess;
	const styleSemantic = runtime.styleSemantic ?? defaultStyleSemantic;
	const isFullscreen = runtime.isFullscreen ?? defaultIsFullscreen;
	const copy = runtime.copy ?? copyToClipboard;
	const requestRender = runtime.requestRender ?? (() => activeTui?.requestRender?.());
	const notifyError =
		runtime.notifyError ??
		((msg: string) => activeCtx?.ui?.notify?.(msg, "error"));
	const feedbackMs = runtime.feedbackMs ?? COPIED_FEEDBACK_MS;
	let renderTokenDepth = 0;

	const enhanceInlineTokens = (
		tokens: Token[],
		config: MarkdownRenderConfig,
		allowLatex: boolean,
	): Token[] => {
		let cur = config.callouts ? normalizeInlineHtmlTokens(tokens) : tokens;
		if (!config.math || !allowLatex) return cur;

		let hasLatex = false;
		for (const tok of cur) {
			if (tok.type === "latex") {
				hasLatex = true;
				break;
			}
		}
		if (!hasLatex) return cur;

		return cur.map((tok) => {
			if (tok.type !== "latex") return tok;
			const latexTok = tok as Token & { text?: string; pending?: boolean };
			if (latexTok.pending || typeof latexTok.text !== "string") return tok;
			const rendered = renderEnhancedLatex(latexTok.text, { display: false });
			if (!rendered) return tok;
			return { type: "text", raw: rendered.text, text: rendered.text } as Token;
		});
	};

	const handlers: PatchHandlers = {
		render(this: MarkdownInternals, width: number): string[] {
			if (!isEligibleMarkdown(this, onlyTranscript)) {
				return slot!.original.render.call(this, width);
			}

			const depth = this[DEPTH_KEY] ?? 0;
			// Child preview Markdown instances return raw lines with APC markers intact
			// so the root Markdown collects hit coordinates for nested buttons too.
			if (depth > 0) {
				return slot!.original.render.call(this, width);
			}

			const config = runtime.getConfig();
			const state = getRootState(this);
			const full = isFullscreen();

			const curVersion = getRenderVersion();
			if (state.version !== curVersion || (state.full !== undefined && state.full !== full)) {
				state.version = curVersion;
				state.full = full;
				state.out = undefined;
				this.invalidate();
			} else {
				state.full = full;
			}

			if (!config.enabled) {
				state.out = undefined;
				return slot!.original.render.call(this, width);
			}

			const raw = slot!.original.render.call(this, width);
			const rKey = rawSetKey(state.rawBlocks);

			if (
				!state.out ||
				state.out.raw !== raw ||
				state.out.copiedBlockId !== state.copiedBlockId ||
				state.out.rawKey !== rKey
			) {
				const stripped = stripMarkers(raw);
				state.out = {
					raw,
					lines: stripped.lines,
					hits: stripped.hits,
					copiedBlockId: state.copiedBlockId,
					rawKey: rKey,
				};
				// Prune stale block payloads from older streamed versions.
				const liveIds = new Set(stripped.hits.map((h) => h.blockId));
				for (const id of state.blocks.keys()) {
					if (!liveIds.has(id) && !state.rawBlocks.has(id)) {
						state.blocks.delete(id);
					}
				}
			}

			return state.out.lines;
		},

		renderToken(this: MarkdownInternals, token, width, nextTokenType, styleContext): string[] {
			const config = runtime.getConfig();
			if (!config.enabled || !isEligibleMarkdown(this, onlyTranscript)) {
				return slot!.original.renderToken.call(this, token, width, nextTokenType, styleContext);
			}

			const isTopLevelBlock = (this[DEPTH_KEY] ?? 0) === 0 && renderTokenDepth === 0;
			renderTokenDepth++;
			try {
			if (token.type === "heading") {
				if (config.richProse) {
					return renderRichHeading(this, token as Tokens.Heading, width, nextTokenType, styleMuted);
				}
				if (config.inlineCodePills) {
					const rawLines = slot!.original.renderToken.call(
						this,
						token,
						width,
						nextTokenType,
						styleContext,
					);
					return rawLines.flatMap((line) => (line === "" ? [""] : wrapRichAnsi(line, width)));
				}
			}

			if (
				(token.type === "paragraph" || token.type === "text") &&
				(config.richProse || config.inlineCodePills)
			) {
				// Preserve exact line alignment for pre-rendered Mermaid / ASCII diagram paragraphs.
				if (isPreRenderedDiagramParagraph(token)) {
					return slot!.original.renderToken.call(this, token, width, nextTokenType, styleContext);
				}
				const rawLines = slot!.original.renderToken.call(
					this,
					token,
					width,
					nextTokenType,
					styleContext,
				);
				const out: string[] = [];
				for (const line of rawLines) {
					if (line === "") {
						out.push("");
					} else {
						out.push(...wrapRichAnsi(line, width));
					}
				}
				return out;
			}

			if (token.type === "latexBlock" && config.math && this.options?.renderLatex !== false) {
				const latexToken = token as Token & { raw: string; text: string; pending?: boolean };
				if (!latexToken.pending && typeof latexToken.text === "string") {
					const depth = this[DEPTH_KEY] ?? 0;
					const paddingX = typeof this.paddingX === "number" ? this.paddingX : 0;
					const indent = width >= 24 ? "  " : "";
					const availWidth = Math.max(1, width - indent.length);
					const rendered = renderEnhancedLatex(latexToken.text, {
						display: true,
						maxWidth: availWidth,
					});

					if (isTopLevelBlock && shouldUseMathImage(latexToken.text, rendered, config.images)) {
						const img = renderMathImage(latexToken.text, {
							maxWidthCells: availWidth,
							palette: resolveGraphicsPalette(activeCtx?.ui?.theme),
							indentCols: paddingX + indent.length,
						});
						if (img.status === "ready") {
							const out = img.lines.slice();
							if (nextTokenType && nextTokenType !== "space") {
								out.push("");
							}
							return out;
						}
					}

					if (rendered) {
						const applyStyle = (text: string) =>
							typeof this.applyBlockTextStyle === "function"
								? this.applyBlockTextStyle(text, styleContext)
								: styleContext
									? styleContext.applyText(text)
									: text;
						const out: string[] = [];
						for (const line of rendered.text.split("\n")) {
							const styled = applyStyle(line);
							if (rendered.is2D || visibleWidth(styled) <= availWidth) {
								out.push(indent + styled);
							} else {
								for (const wrapped of wrapRichAnsi(styled, availWidth)) {
									out.push(indent + wrapped);
								}
							}
						}
						if (nextTokenType && nextTokenType !== "space") {
							out.push("");
						}
						return out;
					}
				}
				return slot!.original.renderToken.call(this, token, width, nextTokenType, styleContext);
			}

			if (token.type === "blockquote" && config.callouts) {
				const parsedCallout = parseCallout(token as Tokens.Blockquote);
				if (parsedCallout) {
					return renderCallout(parsedCallout, width, nextTokenType, {
						renderToken: (child, childWidth, childNext) =>
							this.renderToken(child, childWidth, childNext),
						theme: this.theme,
						styleSemantic,
					});
				}
			}

			if (token.type === "code") {
				const codeToken = token as Tokens.Code;
				const depth = this[DEPTH_KEY] ?? 0;
				const rootState = getRootState(this);
				const blockId = idForToken(rootState, token);
				const isMd = isMarkdownLang(codeToken.lang);
				const isMermaid = isMermaidLang(codeToken.lang);
				const isMath = isMathLang(codeToken.lang);
				const isDiff = isDiffLang(codeToken.lang);

				rootState.blocks.set(blockId, {
					code: codeToken.text,
					lang: codeToken.lang,
					isMarkdown: isMd,
				});

				const full = isFullscreen();
				const isCopied = rootState.copiedBlockId === blockId;
				const innerWidth = width - 4;
				const paddingX = typeof this.paddingX === "number" ? this.paddingX : 0;
				const preserveOuterBg = Boolean(this.defaultTextStyle?.bgColor);
				const outerBgAnsi = preserveOuterBg
					? extractOuterBgAnsi(this.defaultTextStyle?.bgColor)
					: "";
				const styleCodeTitle = (t: string) => styleMuted(t, this.theme);

				const makeCopyButton = (): BoxButton => {
					const label = isCopied ? "✓ copied" : "⧉ copy";
					const styled = isCopied
						? styleSuccess(label, this.theme)
						: styleMuted(label, this.theme);
					return { blockId, action: "copy", label, styled };
				};

				const makeToggleButton = (showingPreview: boolean, previewLabel = "preview"): BoxButton => {
					const label = showingPreview ? "raw" : previewLabel;
					const styled = styleMuted(label, this.theme);
					return { blockId, action: "toggle", label, styled };
				};

				if (isMermaid) {
					if (config.mermaid && innerWidth >= 16) {
						const isRaw = rootState.rawBlocks.has(blockId);
						const canUseImg =
							isTopLevelBlock &&
							config.images !== "off" &&
							supportsTerminalImages() &&
							isClosedCodeFence(codeToken.raw);
						const preferImgFirst = canUseImg && config.images === "always";

						const tryMermaidImg = () =>
							renderMermaidImage(codeToken.text, codeToken.lang, {
								maxWidthCells: Math.max(12, width - 2),
								palette: resolveGraphicsPalette(activeCtx?.ui?.theme),
								indentCols: paddingX + 1,
								onReady: () => {
									this.invalidate();
									requestRender();
								},
							});

						if (preferImgFirst) {
							if (!isRaw) {
								const img = tryMermaidImg();
								if (img.status === "ready") {
									const buttons: BoxButton[] = full
										? [makeToggleButton(true, "image"), makeCopyButton()]
										: [];
									const card = renderImageCard({
										title: "mermaid (img)",
										imageLines: img.lines,
										width,
										theme: this.theme,
										buttons,
									});
									if (card) {
										if (nextTokenType && nextTokenType !== "space") card.push("");
										return card;
									}
								}
								if (img.status === "pending" && config.codeBoxes) {
									const buttons: BoxButton[] = full ? [makeCopyButton()] : [];
									const boxed = renderCodeBox({
										code: codeToken.text,
										lang: codeToken.lang,
										width,
										theme: this.theme,
										buttons,
										titleOverride: "mermaid · rendering…",
										styleTitle: styleCodeTitle,
										preserveOuterBg,
									});
									if (boxed) {
										if (nextTokenType && nextTokenType !== "space") boxed.push("");
										return boxed;
									}
								}
							} else if (config.codeBoxes) {
								const buttons: BoxButton[] = full
									? [makeToggleButton(false, "image"), makeCopyButton()]
									: [];
								const boxed = renderCodeBox({
									code: codeToken.text,
									lang: codeToken.lang,
									width,
									theme: this.theme,
									buttons,
									titleOverride: languageLabel(codeToken.lang) || "mermaid",
									styleTitle: styleCodeTitle,
									preserveOuterBg,
								});
								if (boxed) {
									if (nextTokenType && nextTokenType !== "space") boxed.push("");
									return boxed;
								}
							}
						}

						const diagram = renderMermaidDiagram(codeToken.text, codeToken.lang, {
							maxWidth: innerWidth,
							theme: this.theme,
							piTheme: activeCtx?.ui?.theme,
							preserveOuterBg,
						});
						const canDiagram = diagram.ok;
						// In `auto` image mode, if Unicode Mermaid either failed or had to flip
						// orientation (TD <-> LR) to fit, upgrade to a crisp PNG that preserves
						// the diagram's original layout.
						const preferAutoImg =
							canUseImg && !preferImgFirst && (!canDiagram || Boolean(diagram.titleSuffix));

						let imgPending = false;
						let canImgFallback = false;
						if (preferAutoImg) {
							if (!isRaw) {
								const img = tryMermaidImg();
								if (img.status === "ready") {
									const buttons: BoxButton[] = full
										? [makeToggleButton(true, "image"), makeCopyButton()]
										: [];
									const card = renderImageCard({
										title: "mermaid (img)",
										imageLines: img.lines,
										width,
										theme: this.theme,
										buttons,
									});
									if (card) {
										if (nextTokenType && nextTokenType !== "space") card.push("");
										return card;
									}
								} else if (img.status === "pending") {
									imgPending = true;
								}
							} else {
								canImgFallback = true;
							}
						}

						const showDiagram = canDiagram && !isRaw && !imgPending;

						if (showDiagram && diagram.ok) {
							const buttons: BoxButton[] = full
								? [makeToggleButton(true, "diagram"), makeCopyButton()]
								: [];
							const title = diagram.titleSuffix ? `mermaid (${diagram.titleSuffix})` : "mermaid";
							const card = renderRichPreviewCard({
								title,
								bodyLines: diagram.lines,
								width,
								theme: this.theme,
								buttons,
								padVertical: true,
								wrapBody: false,
								preserveOuterBg,
							});
							if (card) {
								if (nextTokenType && nextTokenType !== "space") card.push("");
								return card;
							}
						}

						if (config.codeBoxes) {
							const buttons: BoxButton[] = [];
							if (full) {
								if (canImgFallback) buttons.push(makeToggleButton(false, "image"));
								else if (canDiagram && !imgPending) buttons.push(makeToggleButton(false, "diagram"));
								buttons.push(makeCopyButton());
							}
							const titleOverride = imgPending
								? "mermaid · rendering…"
								: !diagram.ok && diagram.tooWide && diagram.neededWidth
									? `mermaid · ${diagram.neededWidth} cols`
									: languageLabel(codeToken.lang) || "mermaid";
							const boxed = renderCodeBox({
								code: codeToken.text,
								lang: codeToken.lang,
								width,
								theme: this.theme,
								buttons,
								titleOverride,
								styleTitle: styleCodeTitle,
								preserveOuterBg,
							});
							if (boxed) {
								if (nextTokenType && nextTokenType !== "space") boxed.push("");
								return boxed;
							}
						}
					}

					if (!config.mermaid) {
						return slot!.original.renderToken.call(this, token, width, nextTokenType, styleContext);
					}
					if (config.codeBoxes) {
						const buttons: BoxButton[] = full ? [makeCopyButton()] : [];
						const boxed = renderCodeBox({
							code: codeToken.text,
							lang: codeToken.lang,
							width,
							theme: this.theme,
							buttons,
							styleTitle: styleCodeTitle,
							preserveOuterBg,
						});
						if (boxed) {
							if (nextTokenType && nextTokenType !== "space") boxed.push("");
							return boxed;
						}
					}
					return slot!.original.renderToken.call(this, token, width, nextTokenType, styleContext);
				}

				if (isMath && config.math && this.options?.renderLatex !== false) {
					const expr = stripOuterMathDelimiters(codeToken.text);
					const rendered =
						innerWidth >= 12
							? renderEnhancedLatex(expr, { display: true, maxWidth: innerWidth })
							: undefined;
					const wantImg =
						isTopLevelBlock &&
						innerWidth >= 12 &&
						isClosedCodeFence(codeToken.raw) &&
						shouldUseMathImage(expr, rendered, config.images);
					const imgOutcome =
						wantImg && !rootState.rawBlocks.has(blockId)
							? renderMathImage(expr, {
									maxWidthCells: innerWidth,
									palette: resolveGraphicsPalette(activeCtx?.ui?.theme),
									indentCols: paddingX + 2,
								})
							: undefined;
					const canPreview = Boolean(rendered) || imgOutcome?.status === "ready" || wantImg;
					const showPreview = canPreview && !rootState.rawBlocks.has(blockId);

					const buttons: BoxButton[] = [];
					if (full) {
						if (canPreview) buttons.push(makeToggleButton(showPreview, "preview"));
						buttons.push(makeCopyButton());
					}

					if (showPreview && imgOutcome?.status === "ready") {
						const card = renderImageCard({
							title: "math (img)",
							imageLines: imgOutcome.lines,
							width,
							theme: this.theme,
							buttons,
						});
						if (card) {
							if (nextTokenType && nextTokenType !== "space") card.push("");
							return card;
						}
					}

					if (showPreview && rendered) {
						const applyStyle = (text: string) =>
							typeof this.applyBlockTextStyle === "function"
								? this.applyBlockTextStyle(text, styleContext)
								: styleContext
									? styleContext.applyText(text)
									: text;
						const bodyLines: string[] = [];
						for (const line of rendered.text.split("\n")) {
							const styled = applyStyle(line);
							if (rendered.is2D || visibleWidth(styled) <= innerWidth) {
								bodyLines.push(styled);
							} else {
								bodyLines.push(...wrapRichAnsi(styled, innerWidth));
							}
						}
						const card = renderRichPreviewCard({
							title: "math",
							bodyLines,
							width,
							theme: this.theme,
							buttons,
							padVertical: true,
							wrapBody: false,
							preserveOuterBg,
						});
						if (card) {
							if (nextTokenType && nextTokenType !== "space") card.push("");
							return card;
						}
					}

					if (config.codeBoxes) {
						const boxed = renderCodeBox({
							code: codeToken.text,
							lang: codeToken.lang,
							width,
							theme: this.theme,
							buttons,
							titleOverride: languageLabel(codeToken.lang) || "math",
							styleTitle: styleCodeTitle,
							preserveOuterBg,
						});
						if (boxed) {
							if (nextTokenType && nextTokenType !== "space") boxed.push("");
							return boxed;
						}
					}
				}

				if (isMd) {
					const canPreview =
						depth < config.maxMarkdownDepth && innerWidth >= config.minPreviewWidth;
					const showPreview = canPreview && !rootState.rawBlocks.has(blockId);

					const buttons: BoxButton[] = [];
					if (full) {
						if (canPreview) buttons.push(makeToggleButton(showPreview));
						buttons.push(makeCopyButton());
					}

					if (showPreview) {
						const childOptions = this.options
							? {
									preserveOrderedListMarkers: this.options.preserveOrderedListMarkers,
									preserveBackslashEscapes: this.options.preserveBackslashEscapes,
									renderLatex: this.options.renderLatex,
								}
							: undefined;
						const childSource = config.math
							? preprocessMarkdownMath(codeToken.text)
							: codeToken.text;
						const child = new Markdown(
							childSource,
							0,
							0,
							this.theme,
							this.defaultTextStyle,
							childOptions,
						) as unknown as MarkdownInternals;
						child[DEPTH_KEY] = depth + 1;
						child[ROOT_STATE_KEY] = rootState;

						const renderedInner = child.render(innerWidth);
						const card = renderMarkdownPreviewCard({
							renderedLines: renderedInner,
							width,
							depth: depth + 1,
							theme: this.theme,
							buttons,
							preserveOuterBg,
						});
						if (card) {
							if (nextTokenType && nextTokenType !== "space") card.push("");
							return card;
						}
					}

					if (config.codeBoxes) {
						const boxed = renderCodeBox({
							code: codeToken.text,
							lang: codeToken.lang,
							width,
							theme: this.theme,
							buttons,
							titleOverride: "markdown",
							styleTitle: styleCodeTitle,
							preserveOuterBg,
						});
						if (boxed) {
							if (nextTokenType && nextTokenType !== "space") boxed.push("");
							return boxed;
						}
					}

					return slot!.original.renderToken.call(this, token, width, nextTokenType, styleContext);
				}

				const implicitDiff =
					!isDiff && config.diffs ? detectImplicitDiff(codeToken.text, codeToken.lang) : undefined;
				if ((isDiff || implicitDiff) && config.diffs) {
					const piTheme = getPiTheme();
					const effectiveDiffLang = isDiff
						? codeToken.lang
						: implicitDiff?.langHint
							? `diff:${implicitDiff.langHint}`
							: "diff";
					const contextLangHint = inferLanguageFromMarkdownContext(
						extractPrecedingMarkdownSlice(this.text, codeToken),
					);
					if (config.codeBoxes) {
						const buttons: BoxButton[] = full ? [makeCopyButton()] : [];
						const boxed = renderDiffBox({
							code: codeToken.text,
							lang: effectiveDiffLang,
							contextLangHint,
							width,
							theme: this.theme,
							piTheme,
							buttons,
							styleTitle: styleCodeTitle,
							preserveOuterBg,
							outerBgAnsi,
						});
						if (boxed) {
							if (nextTokenType && nextTokenType !== "space") boxed.push("");
							return boxed;
						}
					} else {
						const rendered = renderDiffLines({
							code: codeToken.text,
							lang: effectiveDiffLang,
							contextLangHint,
							width,
							theme: this.theme,
							piTheme,
							preserveOuterBg,
							outerBgAnsi,
						});
						if (nextTokenType && nextTokenType !== "space") rendered.push("");
						return rendered;
					}
				}

				if (config.codeBoxes) {
					const buttons: BoxButton[] = full ? [makeCopyButton()] : [];
					const boxed = renderCodeBox({
						code: codeToken.text,
						lang: codeToken.lang,
						width,
						theme: this.theme,
						buttons,
						styleTitle: styleCodeTitle,
						preserveOuterBg,
					});
					if (boxed) {
						if (nextTokenType && nextTokenType !== "space") boxed.push("");
						return boxed;
					}
				}
			}

			return slot!.original.renderToken.call(this, token, width, nextTokenType, styleContext);
			} finally {
				renderTokenDepth--;
			}
		},

		renderInlineTokens(this: MarkdownInternals, tokens, styleContext): string {
			const config = runtime.getConfig();
			if (!config.enabled || !isEligibleMarkdown(this, onlyTranscript)) {
				return slot!.original.renderInlineTokens.call(this, tokens, styleContext);
			}

			const preparedTokens = enhanceInlineTokens(
				tokens,
				config,
				this.options?.renderLatex !== false,
			);

			if (
				!config.inlineCodePills ||
				this.defaultTextStyle?.bgColor ||
				!this.theme ||
				typeof this.theme.code !== "function" ||
				(this.theme as unknown as Record<symbol, boolean>)[PILL_WRAPPED_KEY]
			) {
				return slot!.original.renderInlineTokens.call(this, preparedTokens, styleContext);
			}

			const pillBg = runtime.getPillBgAnsi();
			if (!pillBg) {
				return slot!.original.renderInlineTokens.call(this, preparedTokens, styleContext);
			}

			const origTheme = this.theme;
			const origCode = origTheme.code.bind(origTheme);
			const wrappedTheme: MarkdownTheme & { [PILL_WRAPPED_KEY]?: true } = {
				...origTheme,
				[PILL_WRAPPED_KEY]: true,
				code(text: string): string {
					// Keep ANSI-bearing and box-drawing diagram code spans untouched.
					if (isDiagramCodeSpanText(text)) return origCode(text);
					return `${pillBg}${origCode(text)}\x1b[49m`;
				},
			};
			this.theme = wrappedTheme;
			try {
				return slot!.original.renderInlineTokens.call(this, preparedTokens, styleContext);
			} finally {
				this.theme = origTheme;
			}
		},

		renderList(this: MarkdownInternals, token, depth, width, styleContext): string[] {
			const config = runtime.getConfig();
			if (!config.enabled || !config.richProse || !isEligibleMarkdown(this, onlyTranscript)) {
				return slot!.original.renderList.call(this, token, depth, width, styleContext);
			}
			return renderRichList(this, token, depth, width, styleContext);
		},

		wrapCellText(this: MarkdownInternals, text, maxWidth, stylePrefix = ""): string[] {
			const config = runtime.getConfig();
			if (
				!config.enabled ||
				(!config.richProse && !config.inlineCodePills) ||
				!isEligibleMarkdown(this, onlyTranscript)
			) {
				return slot!.original.wrapCellText!.call(this, text, maxWidth, stylePrefix);
			}
			const lines = wrapRichAnsi(text, Math.max(1, maxWidth));
			return lines.map((line, index) => {
				// Reset text styles after each non-final fragment, then restore the surrounding style
				// before padding and borders. Background pills are already closed by wrapRichAnsi().
				const styleReset = index < lines.length - 1 ? "\x1b[22;23;24;25;27;28;29;39m" : "";
				return `${line}${styleReset}${stylePrefix}`;
			});
		},

		handleMouse(this: MarkdownInternals, event: TuiMouseEvent): TuiMouseEventResult | undefined {
			const config = runtime.getConfig();
			if (config.enabled && isEligibleMarkdown(this, onlyTranscript)) {
				const state = getRootState(this);
				if (
					state.pressed &&
					(event.type === "drag" || event.type === "release") &&
					(event.x !== state.pressed.x || event.y !== state.pressed.y)
				) {
					state.pressed = undefined;
				}

				const hits = state.out?.hits;
				const row = hits ? sticky.hitRow(hits, event.y) : event.y;
				const hit = hits?.find(
					(h) => h.row === row && event.x >= h.start && event.x < h.end,
				);

				// Fullscreen TUI only synthesizes a click on release after press is captured.
				if (event.type === "press" && event.button === "left" && hit) {
					state.pressed = {
						x: event.x,
						y: event.y,
						blockId: hit.blockId,
						action: hit.action,
					};
					return { handled: true };
				}

				if (event.type === "click" && event.button === "left" && hit) {
					const pressed = state.pressed;
					state.pressed = undefined;
					if (
						pressed &&
						(pressed.blockId !== hit.blockId || pressed.action !== hit.action)
					) {
						return { handled: true };
					}
					const block = state.blocks.get(hit.blockId);
					if (hit.action === "toggle") {
						if (state.rawBlocks.has(hit.blockId)) {
							state.rawBlocks.delete(hit.blockId);
						} else {
							state.rawBlocks.add(hit.blockId);
						}
						this.invalidate();
						requestRender();
						return { handled: true, render: true };
					}
					if (hit.action === "copy" && block) {
						void Promise.resolve()
							.then(() => copy(block.code))
							.then(
								() => {
									if (state.copiedTimer) clearTimeout(state.copiedTimer);
									state.copiedBlockId = hit.blockId;
									this.invalidate();
									requestRender();
									state.copiedTimer = setTimeout(() => {
										if (state.copiedBlockId !== hit.blockId) return;
										state.copiedBlockId = undefined;
										state.copiedTimer = undefined;
										this.invalidate();
										requestRender();
									}, feedbackMs);
								},
								(err) => {
									notifyError(
										`Copy failed: ${err instanceof Error ? err.message : String(err)}`,
									);
								},
							);
						return { handled: true };
					}
				}
			}
			// Always chain to any underlying mouse handler (e.g. pi-cc-extensions tableCopy).
			return slot!.original.handleMouse?.call(this, event);
		},
	};

	slot.handlers = handlers;
	nextRenderVersion();
	const sticky = installStickyHeader((component) =>
		runtime.getConfig().enabled ? (component as MarkdownInternals)[STATE_KEY]?.out?.hits : undefined,
	);
	const uninstallScrollAnchor = installScrollResizeAnchor(() => runtime.getConfig().enabled);

	return () => {
		sticky.uninstall();
		uninstallScrollAnchor();
		if (slot && slot.handlers === handlers) {
			slot.handlers = undefined;
		}
	};
}

import {
	ScrollView,
	stripTerminalSequences,
	type Component,
} from "@earendil-works/pi-tui";

const SCROLL_SLOT_KEY = Symbol.for("pi.markdown-render.scroll-anchor.slot.v1");

interface ScrollViewInternals {
	child?: Component;
	currentScrollTop: number;
	contentHeight: number;
	currentViewportHeight: number;
	followingEnd: boolean;
	readonly scrollTop: number;
	readonly isFollowingEnd: boolean;
	getContentWidth(width: number): number;
	updateLayout(contentHeight: number, viewportHeight: number, requestRender?: () => void): void;
}

interface TextAnchor {
	needle: string;
	offset: number;
}

interface PendingResize {
	prevWidth: number;
	nextWidth: number;
	prevScrollTop: number;
	prevContentHeight: number;
	anchor?: TextAnchor;
}

interface ScrollAnchorState {
	lastWidth: number;
	lastContentHeight: number;
	pendingResize?: PendingResize;
}

interface ScrollAnchorSlot {
	original: {
		getContentWidth: ScrollViewInternals["getContentWidth"];
		updateLayout: ScrollViewInternals["updateLayout"];
	};
	isEnabled: (() => boolean) | undefined;
	states: WeakMap<object, ScrollAnchorState>;
}

const DECORATION_ONLY_RE = /^[╭╰╮╯─━═│┃┌└┐┘┬┴┼├┤•◦▪·\s]+$/;
const GENERIC_CARD_HEADER_RE = /^╭─\s*(?:mermaid|math|markdown|text|code)\b/i;

function isImageSeqLine(line: string): boolean {
	return line.includes("\x1b_G") || line.includes("\x1b]1337;File=");
}

function normalizeAnchorLine(rawLine: string | undefined): string {
	if (!rawLine || isImageSeqLine(rawLine)) return "";
	const plain = stripTerminalSequences(rawLine).replace(/\s+/g, " ").trim();
	if (plain.length < 4) return "";
	if (DECORATION_ONLY_RE.test(plain)) return "";
	return plain;
}

function extractTextAnchor(lines: string[], scrollTop: number, maxLookahead: number): TextAnchor | undefined {
	let fallback: TextAnchor | undefined;
	const end = Math.min(lines.length, scrollTop + maxLookahead);
	for (let row = scrollTop; row < end; row++) {
		const clean = normalizeAnchorLine(lines[row]);
		if (!clean) continue;
		const candidate: TextAnchor = {
			needle: clean.slice(0, 32),
			offset: row - scrollTop,
		};
		if (!GENERIC_CARD_HEADER_RE.test(clean)) {
			return candidate;
		}
		if (!fallback) fallback = candidate;
	}
	// If the viewport top starts inside a tall image, look a few rows upward for its header/text.
	const backStart = Math.max(0, scrollTop - 16);
	for (let row = scrollTop - 1; row >= backStart; row--) {
		const clean = normalizeAnchorLine(lines[row]);
		if (!clean) continue;
		const candidate: TextAnchor = {
			needle: clean.slice(0, 32),
			offset: row - scrollTop,
		};
		if (!GENERIC_CARD_HEADER_RE.test(clean)) {
			return candidate;
		}
		if (!fallback) fallback = candidate;
	}
	return fallback;
}

function matchesAnchor(candidate: string, needle: string): boolean {
	if (!candidate) return false;
	if (candidate.includes(needle)) return true;
	// Handle lines that wrapped shorter when narrowed.
	if (needle.length >= 12 && candidate.length >= 10) {
		const prefixLen = Math.min(candidate.length, 20);
		if (needle.startsWith(candidate.slice(0, prefixLen))) return true;
	}
	// Handle previously wrapped lines that grew wider when expanded.
	if (needle.length >= 12 && candidate.startsWith(needle.slice(0, 12))) {
		return true;
	}
	return false;
}

function findAnchorRow(lines: string[], anchor: TextAnchor, centerRow: number): number {
	if (lines.length === 0) return -1;
	const clampedCenter = Math.max(0, Math.min(lines.length - 1, centerRow));
	const maxRadius = Math.max(160, Math.round(lines.length * 0.45));

	for (let delta = 0; delta <= maxRadius; delta++) {
		const down = clampedCenter + delta;
		if (down < lines.length && matchesAnchor(normalizeAnchorLine(lines[down]), anchor.needle)) {
			return down;
		}
		if (delta > 0) {
			const up = clampedCenter - delta;
			if (up >= 0 && matchesAnchor(normalizeAnchorLine(lines[up]), anchor.needle)) {
				return up;
			}
		}
	}
	return -1;
}

function installOnPrototype(): ScrollAnchorSlot | undefined {
	const proto = ScrollView?.prototype as unknown as ScrollViewInternals | undefined;
	if (
		!proto ||
		typeof proto.getContentWidth !== "function" ||
		typeof proto.updateLayout !== "function"
	) {
		return undefined;
	}

	const g = globalThis as Record<symbol, ScrollAnchorSlot | undefined>;
	let slot = g[SCROLL_SLOT_KEY];
	if (slot) return slot;

	slot = {
		original: {
			getContentWidth: proto.getContentWidth,
			updateLayout: proto.updateLayout,
		},
		isEnabled: undefined,
		states: new WeakMap(),
	};
	g[SCROLL_SLOT_KEY] = slot;

	const activeSlot = slot;

	proto.getContentWidth = function (this: ScrollViewInternals, width: number): number {
		const nextWidth = activeSlot.original.getContentWidth.call(this, width);
		if (!activeSlot.isEnabled?.()) return nextWidth;

		const st = activeSlot.states.get(this);
		if (!st) {
			activeSlot.states.set(this, {
				lastWidth: nextWidth,
				lastContentHeight: this.contentHeight,
			});
			return nextWidth;
		}

		if (
			st.lastWidth > 0 &&
			st.lastWidth !== nextWidth &&
			st.pendingResize?.nextWidth !== nextWidth
		) {
			const prevScrollTop = this.scrollTop;
			const prevContentHeight = st.lastContentHeight || this.contentHeight;
			let anchor: TextAnchor | undefined;
			if (!this.isFollowingEnd && prevScrollTop > 0 && prevContentHeight > 0 && this.child) {
				try {
					const prevLines = this.child.render(st.lastWidth);
					anchor = extractTextAnchor(prevLines, prevScrollTop, Math.max(12, Math.min(24, this.currentViewportHeight || 16)));
				} catch {
					// Best-effort text anchoring; fall back to proportional ratio.
				}
			}
			st.pendingResize = {
				prevWidth: st.lastWidth,
				nextWidth,
				prevScrollTop,
				prevContentHeight,
				anchor,
			};
		}

		return nextWidth;
	};

	proto.updateLayout = function (
		this: ScrollViewInternals,
		contentHeight: number,
		viewportHeight: number,
		requestRender?: () => void,
	): void {
		activeSlot.original.updateLayout.call(this, contentHeight, viewportHeight, requestRender);
		if (!activeSlot.isEnabled?.()) return;

		const st = activeSlot.states.get(this);
		if (!st) return;

		const req = st.pendingResize;
		if (req) {
			st.pendingResize = undefined;
			st.lastWidth = req.nextWidth;

			const maxScrollTop = Math.max(0, contentHeight - viewportHeight);
			if (!this.isFollowingEnd && req.prevScrollTop > 0 && req.prevContentHeight > 0 && maxScrollTop > 0) {
				const estTop = Math.round((req.prevScrollTop / req.prevContentHeight) * contentHeight);
				let targetTop = Math.max(0, Math.min(maxScrollTop, estTop));

				if (req.anchor && this.child) {
					try {
						const newLines = this.child.render(req.nextWidth);
						const foundRow = findAnchorRow(newLines, req.anchor, estTop + req.anchor.offset);
						if (foundRow >= 0) {
							targetTop = Math.max(0, Math.min(maxScrollTop, foundRow - req.anchor.offset));
						}
					} catch {
						// Keep proportional fallback.
					}
				}

				this.currentScrollTop = targetTop;
				this.followingEnd = false;
			}
		}

		st.lastContentHeight = contentHeight;
	};

	return slot;
}

/**
 * Enable viewport scroll-anchoring on horizontal `ScrollView` resizes (e.g. toggling a terminal sidebar).
 * Returns a cleanup callback that disables the hook on extension unload/reload.
 */
export function installScrollResizeAnchor(isEnabled: () => boolean = () => true): () => void {
	const slot = installOnPrototype();
	if (!slot) return () => {};
	slot.isEnabled = isEnabled;
	return () => {
		if (slot.isEnabled === isEnabled) {
			slot.isEnabled = undefined;
		}
	};
}

import {
	ScrollView,
	stripTerminalSequences,
	type Component,
} from "@earendil-works/pi-tui";

const LEGACY_SCROLL_SLOT_KEY = Symbol.for("pi.canvas.scroll-anchor.slot.v1");
const SCROLL_SLOT_KEY = Symbol.for("pi.canvas.scroll-anchor.slot.v2");

const RESIZE_BURST_WINDOW_MS = 600;
const MAX_VIEWPORT_ANCHORS = 5;
const NEEDLE_MAX_LEN = 28;
const MAX_MATCHES_PER_ANCHOR = 3;
const CLUSTER_TOLERANCE = 8;

interface ScrollViewInternals {
	child?: Component;
	currentScrollTop: number;
	contentHeight: number;
	currentViewportHeight: number;
	followEnd?: boolean;
	followingEnd: boolean;
	followSuppressedAtEnd?: boolean;
	readonly scrollTop: number;
	readonly isFollowingEnd: boolean;
	getContentWidth(width: number): number;
	updateLayout(contentHeight: number, viewportHeight: number, requestRender?: () => void): void;
}

interface ViewportAnchor {
	needles: string[];
	offset: number;
}

interface ResizeBurst {
	anchors: ViewportAnchor[];
	ratio: number;
	prevScrollTop: number;
	prevContentHeight: number;
	lastAppliedScrollTop: number;
	lastWidth: number;
	timestamp: number;
}

interface PendingResize {
	prevWidth: number;
	nextWidth: number;
	prevScrollTop: number;
	prevContentHeight: number;
	wasFollowingEnd: boolean;
	ratio: number;
	anchors: ViewportAnchor[];
	burst?: ResizeBurst;
}

interface ScrollAnchorState {
	lastWidth: number;
	lastContentHeight: number;
	pendingResize?: PendingResize;
	activeBurst?: ResizeBurst;
}

interface ScrollAnchorHandlers {
	getContentWidth(this: ScrollViewInternals, width: number): number;
	updateLayout(
		this: ScrollViewInternals,
		contentHeight: number,
		viewportHeight: number,
		requestRender?: () => void,
	): void;
}

interface LegacyScrollAnchorSlot {
	original: {
		getContentWidth: ScrollViewInternals["getContentWidth"];
		updateLayout: ScrollViewInternals["updateLayout"];
	};
	isEnabled: (() => boolean) | undefined;
}

interface ScrollAnchorSlot {
	original: {
		getContentWidth: ScrollViewInternals["getContentWidth"];
		updateLayout: ScrollViewInternals["updateLayout"];
	};
	handlers: ScrollAnchorHandlers | undefined;
	isEnabled: (() => boolean) | undefined;
	states: WeakMap<object, ScrollAnchorState>;
}

const DECORATION_ONLY_RE = /^[╭╰╮╯─━═│┃┌└┐┘┬┴┼├┤▌▎▏║•◦▪·\s]+$/;
const GENERIC_CARD_HEADER_RE = /^╭─\s*(?:mermaid|math|markdown|text|code)\b/i;
const GUTTER_SPLIT_RE = /[│┃▌▎▏║]+/;
const LEADING_GUTTER_RE = /^[+-]\s*(?:\d+\s+)?/;
const PURE_NOISE_SEGMENT_RE = /^(?:\d+|[+-]|\.{2,}|[,.;:()[\]{}<>=/*\\|]+|\s)+$/;

function isImageSeqLine(line: string): boolean {
	return line.includes("\x1b_G") || line.includes("\x1b]1337;File=");
}

function extractRowSegments(rawLine: string | undefined): { segments: string[]; isGenericHeader: boolean } {
	if (!rawLine || isImageSeqLine(rawLine)) {
		return { segments: [], isGenericHeader: false };
	}
	const plain = stripTerminalSequences(rawLine).replace(/\s+/g, " ").trim();
	if (plain.length < 4 || DECORATION_ONLY_RE.test(plain)) {
		return { segments: [], isGenericHeader: false };
	}
	const isGenericHeader = GENERIC_CARD_HEADER_RE.test(plain);

	const parts = plain.split(GUTTER_SPLIT_RE);
	const segments: string[] = [];
	for (const part of parts) {
		const cleaned = part.trim().replace(LEADING_GUTTER_RE, "").trim();
		if (cleaned.length < 4) continue;
		if (DECORATION_ONLY_RE.test(cleaned) || PURE_NOISE_SEGMENT_RE.test(cleaned)) continue;
		if (!segments.includes(cleaned)) {
			segments.push(cleaned);
		}
	}

	if (segments.length <= 2) {
		return { segments, isGenericHeader };
	}

	// For wide multi-column rows (e.g. tables), keep the 2 most informative (longest) cells.
	const ranked = segments
		.map((text, idx) => ({ text, idx }))
		.sort((a, b) => b.text.length - a.text.length)
		.slice(0, 2)
		.sort((a, b) => a.idx - b.idx)
		.map((item) => item.text);
	return { segments: ranked, isGenericHeader };
}

function buildNeedles(segments: string[]): string[] {
	const needles: string[] = [];
	for (const s of segments) {
		const primary = s.slice(0, NEEDLE_MAX_LEN);
		if (!needles.includes(primary)) needles.push(primary);
		// Also strip a bare leading line number (e.g. unified diff context `754 assert ...`)
		// so it still matches when widening switches to a `754 │ assert ...` split diff.
		const numTail = /^\d{1,6}\s+(.{6,})/.exec(s);
		if (numTail) {
			const secondary = numTail[1].slice(0, NEEDLE_MAX_LEN);
			if (!needles.includes(secondary)) needles.push(secondary);
		}
	}
	return needles;
}

function extractViewportAnchors(lines: string[], scrollTop: number, viewportHeight: number): ViewportAnchor[] {
	const windowHeight = Math.max(12, Math.min(32, viewportHeight || 20));
	const end = Math.min(lines.length, scrollTop + windowHeight);

	const candidates: ViewportAnchor[] = [];
	const seenPrimary = new Set<string>();
	let fallback: ViewportAnchor | undefined;

	for (let row = scrollTop; row < end; row++) {
		const { segments, isGenericHeader } = extractRowSegments(lines[row]);
		if (segments.length === 0) continue;
		const needles = buildNeedles(segments);
		const entry: ViewportAnchor = { needles, offset: row - scrollTop };

		if (isGenericHeader) {
			if (!fallback) fallback = entry;
			continue;
		}
		if (seenPrimary.has(needles[0])) continue;
		seenPrimary.add(needles[0]);
		candidates.push(entry);
	}

	if (candidates.length > 0) {
		if (candidates.length <= MAX_VIEWPORT_ANCHORS) {
			return candidates;
		}
		// Keep the top 3 anchors for pinpoint top-of-viewport alignment, plus 2 spread through
		// the rest of the viewport for consensus disambiguation.
		const picked = candidates.slice(0, 3);
		const rest = candidates.slice(3);
		const midIdx = Math.floor(rest.length / 2);
		picked.push(rest[midIdx]);
		if (rest.length > 1) {
			const tailIdx = rest.length - 1;
			if (tailIdx !== midIdx) picked.push(rest[tailIdx]);
		}
		return picked;
	}

	// If the viewport top starts inside a tall inline image, look upward for its header/prose.
	const backStart = Math.max(0, scrollTop - 40);
	const backAnchors: ViewportAnchor[] = [];
	for (let row = scrollTop - 1; row >= backStart && backAnchors.length < 2; row--) {
		const { segments, isGenericHeader } = extractRowSegments(lines[row]);
		if (segments.length === 0) continue;
		const needles = buildNeedles(segments);
		const entry: ViewportAnchor = { needles, offset: row - scrollTop };

		if (isGenericHeader) {
			if (!fallback) fallback = entry;
			continue;
		}
		if (seenPrimary.has(needles[0])) continue;
		seenPrimary.add(needles[0]);
		backAnchors.push(entry);
	}

	if (backAnchors.length > 0) return backAnchors;
	return fallback ? [fallback] : [];
}

function matchesRowNeedle(
	row: number,
	needle: string,
	getSegments: (row: number) => string[],
	lineCount: number,
): boolean {
	const segs = getSegments(row);
	if (segs.length === 0) return false;

	for (const seg of segs) {
		if (seg.includes(needle)) return true;
		// Handle lines that wrapped shorter than `needle` when narrowed.
		if (seg.length >= 10 && seg.length < needle.length && needle.startsWith(seg)) {
			return true;
		}
	}

	// Handle needles that straddle a wrap boundary between `row` and `row + 1`
	// (common when widening unwraps a narrow continuation line across two wider lines,
	// or when narrowing splits a wider line across two narrower lines).
	if (row + 1 < lineCount && needle.length >= 8) {
		const nextSegs = getSegments(row + 1);
		if (nextSegs.length > 0) {
			for (const seg of segs) {
				for (const nextSeg of nextSegs) {
					if (seg.length + nextSeg.length + 1 < needle.length) continue;
					const withSpaceIdx = `${seg} ${nextSeg}`.indexOf(needle);
					if (withSpaceIdx >= 0 && withSpaceIdx < seg.length) return true;
					const directIdx = `${seg}${nextSeg}`.indexOf(needle);
					if (directIdx >= 0 && directIdx < seg.length) return true;
				}
			}
		}
	}

	return false;
}

function matchesRowAnchor(
	row: number,
	anchor: ViewportAnchor,
	getSegments: (row: number) => string[],
	lineCount: number,
): boolean {
	for (const needle of anchor.needles) {
		if (matchesRowNeedle(row, needle, getSegments, lineCount)) {
			return true;
		}
	}
	return false;
}

function resolveTargetScrollTop(
	lines: string[],
	anchors: ViewportAnchor[],
	estTop: number,
	heightRatio: number,
	maxScrollTop: number,
): number | undefined {
	if (lines.length === 0 || anchors.length === 0) return undefined;

	const segmentCache = new Map<number, string[]>();
	const getSegments = (row: number): string[] => {
		let cached = segmentCache.get(row);
		if (cached === undefined) {
			cached = extractRowSegments(lines[row]).segments;
			segmentCache.set(row, cached);
		}
		return cached;
	};

	const clampedRatio = Math.max(0.4, Math.min(2.5, Number.isFinite(heightRatio) ? heightRatio : 1));
	const scaleOffset = (offset: number): number =>
		Math.abs(offset) <= 2 ? offset : Math.round(offset * clampedRatio);

	const maxRadius = Math.max(240, Math.round(lines.length * 0.65));
	const matches: Array<{ anchorIdx: number; offset: number; impliedTop: number; dist: number }> = [];

	for (let anchorIdx = 0; anchorIdx < anchors.length; anchorIdx++) {
		const anchor = anchors[anchorIdx];
		const scaledOffset = scaleOffset(anchor.offset);
		const center = Math.max(0, Math.min(lines.length - 1, estTop + scaledOffset));

		let foundForAnchor = 0;
		let searchLimit = maxRadius;

		for (let delta = 0; delta <= searchLimit && foundForAnchor < MAX_MATCHES_PER_ANCHOR; delta++) {
			const down = center + delta;
			if (down < lines.length && matchesRowAnchor(down, anchor, getSegments, lines.length)) {
				if (foundForAnchor === 0) {
					searchLimit = Math.min(maxRadius, delta + 240);
				}
				foundForAnchor++;
				matches.push({
					anchorIdx,
					offset: anchor.offset,
					impliedTop: down - scaledOffset,
					dist: delta,
				});
				if (foundForAnchor >= MAX_MATCHES_PER_ANCHOR) break;
			}
			if (delta > 0) {
				const up = center - delta;
				if (up >= 0 && matchesRowAnchor(up, anchor, getSegments, lines.length)) {
					if (foundForAnchor === 0) {
						searchLimit = Math.min(maxRadius, delta + 240);
					}
					foundForAnchor++;
					matches.push({
						anchorIdx,
						offset: anchor.offset,
						impliedTop: up - scaledOffset,
						dist: delta,
					});
				}
			}
		}
	}

	if (matches.length === 0) return undefined;

	let best = matches[0];
	let bestSupport = -1;

	for (const candidate of matches) {
		const supporters = new Set<number>();
		for (const other of matches) {
			if (Math.abs(other.impliedTop - candidate.impliedTop) <= CLUSTER_TOLERANCE) {
				supporters.add(other.anchorIdx);
			}
		}
		const support = supporters.size;
		const better =
			support > bestSupport ||
			(support === bestSupport &&
				(Math.abs(candidate.offset) < Math.abs(best.offset) ||
					(Math.abs(candidate.offset) === Math.abs(best.offset) && candidate.dist < best.dist)));
		if (better) {
			best = candidate;
			bestSupport = support;
		}
	}

	return Math.max(0, Math.min(maxScrollTop, best.impliedTop));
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

	const g = globalThis as Record<symbol, unknown>;
	let slot = g[SCROLL_SLOT_KEY] as ScrollAnchorSlot | undefined;
	if (slot) return slot;

	// If an older v1 slot was installed prior to `/reload`, disable it and reuse its true originals.
	const legacy = g[LEGACY_SCROLL_SLOT_KEY] as LegacyScrollAnchorSlot | undefined;
	const original = legacy?.original
		? {
				getContentWidth: legacy.original.getContentWidth,
				updateLayout: legacy.original.updateLayout,
			}
		: {
				getContentWidth: proto.getContentWidth,
				updateLayout: proto.updateLayout,
			};
	if (legacy) {
		legacy.isEnabled = undefined;
	}

	slot = {
		original,
		handlers: undefined,
		isEnabled: undefined,
		states: new WeakMap(),
	};
	g[SCROLL_SLOT_KEY] = slot;

	const activeSlot = slot;

	proto.getContentWidth = function (this: ScrollViewInternals, width: number): number {
		if (activeSlot.handlers) {
			return activeSlot.handlers.getContentWidth.call(this, width);
		}
		return activeSlot.original.getContentWidth.call(this, width);
	};

	proto.updateLayout = function (
		this: ScrollViewInternals,
		contentHeight: number,
		viewportHeight: number,
		requestRender?: () => void,
	): void {
		if (activeSlot.handlers) {
			activeSlot.handlers.updateLayout.call(this, contentHeight, viewportHeight, requestRender);
			return;
		}
		activeSlot.original.updateLayout.call(this, contentHeight, viewportHeight, requestRender);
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

	const handlers: ScrollAnchorHandlers = {
		getContentWidth(this: ScrollViewInternals, width: number): number {
			const nextWidth = slot.original.getContentWidth.call(this, width);
			let st = slot.states.get(this);
			if (!st) {
				st = {
					lastWidth: nextWidth,
					lastContentHeight: this.contentHeight,
				};
				slot.states.set(this, st);
				return nextWidth;
			}

			if (!slot.isEnabled?.()) {
				st.lastWidth = nextWidth;
				st.pendingResize = undefined;
				st.activeBurst = undefined;
				return nextWidth;
			}

			if (
				st.lastWidth > 0 &&
				st.lastWidth !== nextWidth &&
				st.pendingResize?.nextWidth !== nextWidth
			) {
				const wasFollowingEnd = this.isFollowingEnd;
				const prevScrollTop = this.scrollTop;
				const prevContentHeight = st.lastContentHeight || this.contentHeight;
				const now = Date.now();

				const burst = st.activeBurst;
				const canReuseBurst =
					!wasFollowingEnd &&
					burst !== undefined &&
					now - burst.timestamp <= RESIZE_BURST_WINDOW_MS &&
					prevScrollTop === burst.lastAppliedScrollTop &&
					burst.prevContentHeight > 0;

				if (canReuseBurst && burst) {
					st.pendingResize = {
						prevWidth: st.lastWidth,
						nextWidth,
						prevScrollTop: burst.prevScrollTop,
						prevContentHeight: burst.prevContentHeight,
						wasFollowingEnd: false,
						ratio: burst.ratio,
						anchors: burst.anchors,
						burst,
					};
				} else {
					st.activeBurst = undefined;
					let anchors: ViewportAnchor[] = [];
					if (!wasFollowingEnd && prevScrollTop > 0 && prevContentHeight > 0 && this.child) {
						try {
							const prevLines = this.child.render(st.lastWidth);
							anchors = extractViewportAnchors(prevLines, prevScrollTop, this.currentViewportHeight);
						} catch {
							// Best-effort text anchoring; fall back to proportional ratio.
						}
					}
					const ratio = prevContentHeight > 0 ? prevScrollTop / prevContentHeight : 0;
					const nextBurst: ResizeBurst | undefined =
						!wasFollowingEnd && prevScrollTop > 0 && prevContentHeight > 0
							? {
									anchors,
									ratio,
									prevScrollTop,
									prevContentHeight,
									lastAppliedScrollTop: prevScrollTop,
									lastWidth: nextWidth,
									timestamp: now,
								}
							: undefined;

					st.pendingResize = {
						prevWidth: st.lastWidth,
						nextWidth,
						prevScrollTop,
						prevContentHeight,
						wasFollowingEnd,
						ratio,
						anchors,
						burst: nextBurst,
					};
				}
			}

			return nextWidth;
		},

		updateLayout(
			this: ScrollViewInternals,
			contentHeight: number,
			viewportHeight: number,
			requestRender?: () => void,
		): void {
			slot.original.updateLayout.call(this, contentHeight, viewportHeight, requestRender);

			const st = slot.states.get(this);
			if (!st) return;

			if (!slot.isEnabled?.()) {
				st.pendingResize = undefined;
				st.activeBurst = undefined;
				st.lastContentHeight = contentHeight;
				return;
			}

			const req = st.pendingResize;
			if (req) {
				st.pendingResize = undefined;
				st.lastWidth = req.nextWidth;

				const maxScrollTop = Math.max(0, contentHeight - viewportHeight);
				// Note: check `req.wasFollowingEnd` captured BEFORE `original.updateLayout`!
				// When widening shrinks `contentHeight`, `original.updateLayout` clamps the old
				// `currentScrollTop` to the smaller `maxScrollTop` and prematurely flips
				// `this.followingEnd = true` whenever `prevScrollTop >= maxScrollTop`.
				if (!req.wasFollowingEnd) {
					if (req.prevScrollTop <= 0 || maxScrollTop === 0) {
						this.currentScrollTop = 0;
						this.followingEnd = false;
						this.followSuppressedAtEnd = maxScrollTop === 0;
					} else if (req.prevContentHeight > 0) {
						const heightRatio = contentHeight / req.prevContentHeight;
						const estTop = Math.round(req.ratio * contentHeight);
						let targetTop = Math.max(0, Math.min(maxScrollTop, estTop));

						if (req.anchors.length > 0 && this.child) {
							try {
								const newLines = this.child.render(req.nextWidth);
								const resolved = resolveTargetScrollTop(
									newLines,
									req.anchors,
									estTop,
									heightRatio,
									maxScrollTop,
								);
								if (resolved !== undefined) {
									targetTop = resolved;
								}
							} catch {
								// Keep proportional fallback.
							}
						}

						this.currentScrollTop = targetTop;
						this.followingEnd = false;
						this.followSuppressedAtEnd = targetTop === maxScrollTop;
					}

					if (req.burst) {
						req.burst.lastAppliedScrollTop = this.currentScrollTop;
						req.burst.lastWidth = req.nextWidth;
						req.burst.timestamp = Date.now();
						st.activeBurst = req.burst;
					}
				} else {
					st.activeBurst = undefined;
				}
			}

			st.lastContentHeight = contentHeight;
		},
	};

	slot.handlers = handlers;
	slot.isEnabled = isEnabled;

	return () => {
		if (slot.handlers === handlers) {
			slot.handlers = undefined;
		}
		if (slot.isEnabled === isEnabled) {
			slot.isEnabled = undefined;
		}
	};
}

import { sliceByColumn, stripTerminalSequences, TuiAltScreen, type ScrollView } from "@earendil-works/pi-tui";
import type { Hit } from "./box.ts";

// Private fullscreen layout hooks. If Pi changes these, leave the normal header alone.
interface LayoutBox {
	component: object;
	rect: { x: number; y: number; width: number; height: number };
	children: LayoutBox[];
	scrollView?: ScrollView;
	scrollContentLines?: readonly string[];
}
interface Frame {
	lines: string[];
	root: LayoutBox;
	primaryScrollView?: ScrollView;
	width: number;
}
interface Screen {
	activeSearch?: unknown;
	hasOverlay(): boolean;
	applySelection(lines: string[], layout?: Frame): string[];
}
interface ChildLayout {
	children: object[];
	parts?: readonly string[][];
	entries?: Array<{ kind: "lines"; lines: string[] } | { kind: "nested"; childLines: { height: number } }>;
}

function findView(box: LayoutBox, view: ScrollView): LayoutBox | undefined {
	if (box.scrollView === view) return box;
	for (const child of box.children) {
		const found = findView(child, view);
		if (found) return found;
	}
}

// Follow the same cached child offsets as Container/Box.handleMouse. Never render
// the transcript again on scroll, or identify a message by matching its text.
function locate(component: object, row: number): { component: object; row: number } | undefined {
	const { childLines, paddingY } = component as { childLines?: ChildLayout; paddingY?: number };
	if (!childLines?.children) return { component, row };
	row -= paddingY ?? 0;
	if (row < 0) return;
	for (const [i, child] of childLines.children.entries()) {
		const entry = childLines.entries?.[i];
		const height = entry?.kind === "nested" ? entry.childLines.height : (entry?.lines ?? childLines.parts?.[i])?.length;
		if (height === undefined) return;
		if (row < height) return locate(child, row);
		row -= height;
	}
}

export function installStickyHeader(getHits: (component: object) => Hit[] | undefined) {
	const proto = TuiAltScreen.prototype as unknown as Screen;
	const original = proto.applySelection;
	let pinned: { hits: Hit[]; row: number; header: number } | undefined;

	// Paint after scroll indicators: pi-cc-extensions can pin a user prompt there.
	// Keep the original layout intact for selection, search and resize anchors.
	function paint(this: Screen, lines: string[], frame?: Frame): string[] {
		pinned = undefined;
		const screen = original.call(this, lines, frame);
		if (!frame?.root || this.activeSearch || this.hasOverlay()) return screen;
		const view = frame.primaryScrollView;
		if (!view?.scrollTop) return screen;
		const box = findView(frame.root, view);
		if (!box?.scrollContentLines || box.rect.height < 2) return screen;
		const { x, y: top, width } = box.rect;
		const before = frame.lines[top] ?? "";
		const after = screen[top] ?? "";
		const occupied = before !== after && stripTerminalSequences(before) !== stripTerminalSequences(after);
		const offset = occupied ? 1 : 0;
		if (box.rect.height - offset < 2) return screen;
		const y = top + offset;
		const contentRow = view.scrollTop + offset;
		// Pi keeps a selection anchor after a plain click. Only step aside when
		// applySelection actually highlighted the row we would paint over.
		if (screen[y] !== lines[y]) return screen;
		const line = screen[y];
		if (x !== 0 || width !== frame.width || !line || /\x1b(?:_G|\]1337;File=)/.test(line)) return screen;
		const document = box.children[0];
		if (!document) return screen;
		const target = locate(document.component, contentRow);
		if (!target) return screen;
		const hits = getHits(target.component);
		if (!hits) return screen;
		const { row } = target;
		// Prefer the innermost card, but never cover another header or the last body line.
		const hit = hits.findLast((h) => h.row <= row && h.bottom !== undefined && row < h.bottom);
		if (!hit || hit.row === row || row + 1 >= hit.bottom!) return screen;
		const header = box.scrollContentLines[contentRow - row + hit.row];
		if (!header) return screen;
		const contentWidth = document.rect.width;
		const suffix = contentWidth < width ? sliceByColumn(line, contentWidth, width - contentWidth) : "";
		const result = screen.slice();
		result[y] = header.replace(/\x1b\]133;[ABC]\x07/g, "") + suffix;
		pinned = { hits, row, header: hit.row };
		return result;
	}

	if (typeof original === "function") proto.applySelection = paint;
	return {
		hitRow(hits: Hit[], row: number) {
			return pinned?.hits === hits && pinned.row === row ? pinned.header : row;
		},
		uninstall() {
			if (proto.applySelection === paint) proto.applySelection = original;
			pinned = undefined;
		},
	};
}

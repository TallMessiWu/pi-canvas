import { visibleWidth } from "@earendil-works/pi-tui";

const CJK_CHAR_RE =
	/[\p{Script_Extensions=Han}\p{Script_Extensions=Hiragana}\p{Script_Extensions=Katakana}\p{Script_Extensions=Hangul}\p{Script_Extensions=Bopomofo}]/u;

// Kinsoku (line-start forbidden): closing / terminating punctuation must stay attached to the preceding token.
const NO_LINE_START_RE = /^[，。、；：！？）】》」』”’.,;:!?)\]}]+$/;

// Kinsoku (line-end forbidden): opening brackets/quotes should stay attached to the following token.
const NO_LINE_END_RE = /^[（【《「『“‘(\[{]+$/;

const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

interface AnsiState {
	bold: boolean;
	dim: boolean;
	italic: boolean;
	underline: boolean;
	strikethrough: boolean;
	fg: string | null;
	bg: string | null;
	hyperlink: { seq: string; close: string } | null;
}

function createState(): AnsiState {
	return {
		bold: false,
		dim: false,
		italic: false,
		underline: false,
		strikethrough: false,
		fg: null,
		bg: null,
		hyperlink: null,
	};
}

function resetState(state: AnsiState): void {
	state.bold = false;
	state.dim = false;
	state.italic = false;
	state.underline = false;
	state.strikethrough = false;
	state.fg = null;
	state.bg = null;
}

/**
 * Matches one ANSI escape sequence starting at index `start`:
 * - CSI (\x1b[...m or other CSI)
 * - OSC (\x1b]...(\x07|\x1b\\))
 * - APC (\x1b_...(\x07|\x1b\\))
 */
function readAnsiSequence(text: string, start: number): string | null {
	if (text.charCodeAt(start) !== 0x1b || start + 1 >= text.length) return null;
	const next = text[start + 1];

	// CSI: \x1b[ ... final byte (0x40-0x7e)
	if (next === "[") {
		let i = start + 2;
		while (i < text.length) {
			const code = text.charCodeAt(i);
			if (code >= 0x40 && code <= 0x7e) {
				return text.slice(start, i + 1);
			}
			i++;
		}
		return null;
	}

	// OSC (\x1b]) or APC (\x1b_) terminated by BEL (\x07) or ST (\x1b\\)
	if (next === "]" || next === "_") {
		let i = start + 2;
		while (i < text.length) {
			if (text.charCodeAt(i) === 0x07) {
				return text.slice(start, i + 1);
			}
			if (text.charCodeAt(i) === 0x1b && text[i + 1] === "\\") {
				return text.slice(start, i + 2);
			}
			i++;
		}
		return null;
	}

	return null;
}

function applyAnsiToState(seq: string, state: AnsiState): void {
	// OSC 8 hyperlink
	if (seq.startsWith("\x1b]8;")) {
		const isBel = seq.endsWith("\x07");
		const close = isBel ? "\x1b]8;;\x07" : "\x1b]8;;\x1b\\";
		const body = isBel ? seq.slice(4, -1) : seq.slice(4, -2);
		const sep = body.indexOf(";");
		const url = sep >= 0 ? body.slice(sep + 1) : "";
		state.hyperlink = url.length > 0 ? { seq, close } : null;
		return;
	}

	if (!seq.startsWith("\x1b[") || !seq.endsWith("m")) return;
	const params = seq.slice(2, -1);
	if (params === "" || params === "0") {
		resetState(state);
		return;
	}

	const parts = params.split(";");
	let i = 0;
	while (i < parts.length) {
		const code = Number.parseInt(parts[i]!, 10);
		if (code === 0) {
			resetState(state);
		} else if (code === 1) {
			state.bold = true;
		} else if (code === 2) {
			state.dim = true;
		} else if (code === 3) {
			state.italic = true;
		} else if (code === 4) {
			state.underline = true;
		} else if (code === 9) {
			state.strikethrough = true;
		} else if (code === 22) {
			state.bold = false;
			state.dim = false;
		} else if (code === 23) {
			state.italic = false;
		} else if (code === 24) {
			state.underline = false;
		} else if (code === 29) {
			state.strikethrough = false;
		} else if (code === 39) {
			state.fg = null;
		} else if (code === 49) {
			state.bg = null;
		} else if ((code >= 30 && code <= 37) || (code >= 90 && code <= 97)) {
			state.fg = String(code);
		} else if ((code >= 40 && code <= 47) || (code >= 100 && code <= 107)) {
			state.bg = String(code);
		} else if (code === 38 || code === 48) {
			const mode = parts[i + 1];
			if (mode === "5" && parts[i + 2] !== undefined) {
				const full = `${code};5;${parts[i + 2]}`;
				if (code === 38) state.fg = full;
				else state.bg = full;
				i += 3;
				continue;
			}
			if (mode === "2" && parts[i + 4] !== undefined) {
				const full = `${code};2;${parts[i + 2]};${parts[i + 3]};${parts[i + 4]}`;
				if (code === 38) state.fg = full;
				else state.bg = full;
				i += 5;
				continue;
			}
		}
		i++;
	}
}

function updateStateFromText(text: string, state: AnsiState): void {
	let i = 0;
	while (i < text.length) {
		if (text.charCodeAt(i) === 0x1b) {
			const seq = readAnsiSequence(text, i);
			if (seq) {
				applyAnsiToState(seq, state);
				i += seq.length;
				continue;
			}
		}
		i++;
	}
}

function getLineEndReset(state: AnsiState): string {
	let out = "";
	if (state.hyperlink) out += state.hyperlink.close;
	const sgr: string[] = [];
	if (state.underline) sgr.push("24");
	if (state.strikethrough) sgr.push("29");
	if (state.bg) sgr.push("49");
	if (sgr.length > 0) out += `\x1b[${sgr.join(";")}m`;
	return out;
}

function getActivePrefix(state: AnsiState): string {
	const sgr: string[] = [];
	if (state.bold) sgr.push("1");
	if (state.dim) sgr.push("2");
	if (state.italic) sgr.push("3");
	if (state.underline) sgr.push("4");
	if (state.strikethrough) sgr.push("9");
	if (state.fg) sgr.push(state.fg);
	if (state.bg) sgr.push(state.bg);
	let out = sgr.length > 0 ? `\x1b[${sgr.join(";")}m` : "";
	if (state.hyperlink) out += state.hyperlink.seq;
	return out;
}

function extractAllAnsi(text: string): string {
	let out = "";
	let i = 0;
	while (i < text.length) {
		if (text.charCodeAt(i) === 0x1b) {
			const seq = readAnsiSequence(text, i);
			if (seq) {
				out += seq;
				i += seq.length;
				continue;
			}
		}
		i++;
	}
	return out;
}

interface RawToken {
	text: string;
	visible: string;
	isSpace: boolean;
}

function tokenizeKinsoku(line: string): RawToken[] {
	const raw: RawToken[] = [];
	let pendingAnsi = "";
	let curText = "";
	let curVisible = "";
	let curKind: "space" | "word" | null = null;

	const flush = () => {
		if (!curText) return;
		raw.push({ text: curText, visible: curVisible, isSpace: curKind === "space" });
		curText = "";
		curVisible = "";
		curKind = null;
	};

	let i = 0;
	while (i < line.length) {
		if (line.charCodeAt(i) === 0x1b) {
			const seq = readAnsiSequence(line, i);
			if (seq) {
				pendingAnsi += seq;
				i += seq.length;
				continue;
			}
		}

		let end = line.indexOf("\x1b", i + 1);
		if (end === -1) end = line.length;
		const chunk = line.slice(i, end);

		for (const { segment } of graphemeSegmenter.segment(chunk)) {
			const isSpace = segment === " " || segment === "\t";
			if (isSpace) {
				if (curKind && curKind !== "space") flush();
				curText += pendingAnsi + segment;
				curVisible += segment;
				pendingAnsi = "";
				curKind = "space";
				continue;
			}

			// Standalone CJK characters or CJK punctuation become individual tokens before kinsoku merging.
			if (
				CJK_CHAR_RE.test(segment) ||
				NO_LINE_START_RE.test(segment) ||
				NO_LINE_END_RE.test(segment)
			) {
				flush();
				raw.push({
					text: pendingAnsi + segment,
					visible: segment,
					isSpace: false,
				});
				pendingAnsi = "";
				continue;
			}

			if (curKind && curKind !== "word") flush();
			curText += pendingAnsi + segment;
			curVisible += segment;
			pendingAnsi = "";
			curKind = "word";
		}

		i = end;
	}

	flush();
	if (pendingAnsi) {
		if (raw.length > 0) {
			raw[raw.length - 1]!.text += pendingAnsi;
		} else {
			raw.push({ text: pendingAnsi, visible: "", isSpace: false });
		}
	}

	// Pass 1: attach line-start-forbidden punctuation (e.g. ； 。 ， ）) to the preceding non-space token.
	const pass1: RawToken[] = [];
	for (const tok of raw) {
		if (
			!tok.isSpace &&
			NO_LINE_START_RE.test(tok.visible) &&
			pass1.length > 0 &&
			!pass1[pass1.length - 1]!.isSpace
		) {
			const prev = pass1[pass1.length - 1]!;
			prev.text += tok.text;
			prev.visible += tok.visible;
		} else {
			pass1.push({ ...tok });
		}
	}

	// Pass 2: attach line-end-forbidden opening brackets/quotes (e.g. （ 【) to the following non-space token.
	const merged: RawToken[] = [];
	let idx = 0;
	while (idx < pass1.length) {
		const cur = pass1[idx]!;
		if (
			!cur.isSpace &&
			NO_LINE_END_RE.test(cur.visible) &&
			idx + 1 < pass1.length &&
			!pass1[idx + 1]!.isSpace
		) {
			const next = pass1[idx + 1]!;
			next.text = cur.text + next.text;
			next.visible = cur.visible + next.visible;
			idx++;
			continue;
		}
		merged.push(cur);
		idx++;
	}

	return merged;
}

function breakLongToken(token: string, width: number, state: AnsiState): string[] {
	const lines: string[] = [];
	let cur = getActivePrefix(state);
	let curWidth = 0;
	let i = 0;

	while (i < token.length) {
		if (token.charCodeAt(i) === 0x1b) {
			const seq = readAnsiSequence(token, i);
			if (seq) {
				cur += seq;
				applyAnsiToState(seq, state);
				i += seq.length;
				continue;
			}
		}

		let end = token.indexOf("\x1b", i + 1);
		if (end === -1) end = token.length;
		const chunk = token.slice(i, end);

		for (const { segment } of graphemeSegmenter.segment(chunk)) {
			const segWidth = visibleWidth(segment);
			if (curWidth + segWidth > width && curWidth > 0) {
				lines.push(cur + getLineEndReset(state));
				cur = getActivePrefix(state) + segment;
				curWidth = segWidth;
			} else {
				cur += segment;
				curWidth += segWidth;
			}
		}

		i = end;
	}

	if (cur) lines.push(cur);
	return lines;
}

function wrapSingleLineKinsoku(line: string, width: number): string[] {
	if (!line) return [""];
	if (visibleWidth(line) <= width) {
		if (!line.includes("\x1b")) return [line];
		const endState = createState();
		updateStateFromText(line, endState);
		const reset = getLineEndReset(endState);
		return [reset ? line + reset : line];
	}

	const tokens = tokenizeKinsoku(line);
	const state = createState();
	const out: string[] = [];
	let cur = "";
	let curWidth = 0;

	for (const tok of tokens) {
		const tokWidth = visibleWidth(tok.text);

		if (tokWidth > width && !tok.isSpace) {
			if (curWidth > 0) {
				out.push(cur.trimEnd() + getLineEndReset(state));
				cur = "";
				curWidth = 0;
			}
			const broken = breakLongToken(tok.text, width, state);
			for (let b = 0; b < broken.length - 1; b++) {
				out.push(broken[b]!);
			}
			cur = broken[broken.length - 1] ?? "";
			curWidth = visibleWidth(cur);
			continue;
		}

		if (curWidth + tokWidth > width && curWidth > 0) {
			let finished = cur.trimEnd();
			if (tok.isSpace) {
				finished += extractAllAnsi(tok.text);
				updateStateFromText(tok.text, state);
			}
			finished += getLineEndReset(state);
			out.push(finished);

			if (tok.isSpace) {
				cur = getActivePrefix(state);
				curWidth = 0;
				continue;
			}
			cur = getActivePrefix(state) + tok.text;
			curWidth = tokWidth;
			updateStateFromText(tok.text, state);
			continue;
		}

		if (tok.isSpace && curWidth === 0) {
			// Skip leading whitespace after a wrap, keeping any ANSI transitions.
			const codes = extractAllAnsi(tok.text);
			if (codes) {
				cur += codes;
				updateStateFromText(codes, state);
			}
			continue;
		}

		cur += tok.text;
		curWidth += tokWidth;
		updateStateFromText(tok.text, state);
	}

	if (cur && (curWidth > 0 || out.length === 0)) {
		out.push(cur.trimEnd() + getLineEndReset(state));
	}
	return out.length > 0 ? out : [""];
}

/**
 * CJK kinsoku-aware ANSI line wrapper:
 * - Prevents closing/terminating punctuation (； 。 ， 、 ） 】) from starting a wrapped line
 * - Prevents opening brackets (（ 【 《) from being stranded at the end of a wrapped line
 * - Resets inline background pills (\x1b[49m) and OSC-8 hyperlinks cleanly at wrapped line ends
 *   and re-opens them on the continuation line so backgrounds never bleed to the right margin.
 */
export function wrapRichAnsi(text: string, width: number): string[] {
	if (!text) return [""];
	const safeWidth = Math.max(1, width);
	const inputLines = text.split(/\r\n|\r|\n/);
	const result: string[] = [];
	const state = createState();

	for (const inputLine of inputLines) {
		const prefix = result.length > 0 ? getActivePrefix(state) : "";
		const wrapped = wrapSingleLineKinsoku(prefix + inputLine, safeWidth);
		for (const w of wrapped) {
			result.push(w);
		}
		updateStateFromText(inputLine, state);
	}

	return result.length > 0 ? result : [""];
}

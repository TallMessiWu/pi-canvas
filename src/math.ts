import { renderLatex, visibleWidth } from "@earendil-works/pi-tui";

const MATH_LANGS = new Set(["math", "latex", "tex", "katex"]);

export function isMathLang(lang: string | undefined): boolean {
	if (!lang) return false;
	const token = lang.trim().split(/\s+/, 1)[0]?.toLowerCase() ?? "";
	return MATH_LANGS.has(token);
}

const BLACKBOARD_ALL: Record<string, string> = {
	A: "𝔸",
	B: "𝔹",
	C: "ℂ",
	D: "𝔻",
	E: "𝔼",
	F: "𝔽",
	G: "𝔾",
	H: "ℍ",
	I: "𝕀",
	J: "𝕁",
	K: "𝕂",
	L: "𝕃",
	M: "𝕄",
	N: "ℕ",
	O: "𝕆",
	P: "ℙ",
	Q: "ℚ",
	R: "ℝ",
	S: "𝕊",
	T: "𝕋",
	U: "𝕌",
	V: "𝕍",
	W: "𝕎",
	X: "𝕏",
	Y: "𝕐",
	Z: "ℤ",
	"0": "𝟘",
	"1": "𝟙",
	"2": "𝟚",
	"3": "𝟛",
	"4": "𝟜",
	"5": "𝟝",
	"6": "𝟞",
	"7": "𝟟",
	"8": "𝟠",
	"9": "𝟡",
};

/** Commands mapped to pi-tui-supported commands or Unicode symbols before renderLatex runs. */
const COMMAND_ALIASES: Record<string, string> = {
	implies: "\\Rightarrow",
	impliedby: "\\Leftarrow",
	iff: "\\Leftrightarrow",
	coloneqq: " ≔ ",
	coloneq: " ≔ ",
	eqqcolon: " ≕ ",
	eqcolon: " ≕ ",
	triangleq: " ≜ ",
	cfrac: "\\frac",
	dotsb: "\\cdots",
	dotsm: "\\cdots",
	dotsi: "\\cdots",
	dotsc: "\\ldots",
	dotso: "\\ldots",
	hdots: "\\ldots",
	bigm: "\\big",
	Bigm: "\\Big",
	biggm: "\\bigg",
	Biggm: "\\Bigg",
	because: "∵",
	therefore: "∴",
	blacksquare: "∎",
	qed: "∎",
	square: "□",
	Box: "□",
	triangle: "△",
	angle: "∠",
	measuredangle: "∡",
	degree: "°",
	checkmark: "✓",
	nexists: "∄",
	varnothing: "∅",
	smallsetminus: "\\setminus",
	nmid: " ∤ ",
	shortmid: " ∣ ",
	llbracket: "⟦",
	rrbracket: "⟧",
	llangle: "⟪",
	rrangle: "⟫",
	colon: ":",
	ldotp: ".",
	cdotp: "·",
	vDash: " ⊨ ",
	Vdash: " ⊩ ",
	nVdash: " ⊮ ",
	nvDash: " ⊭ ",
	mapsfrom: " ↤ ",
	longmapsfrom: " ⟻ ",
	rightrightarrows: " ⇉ ",
	leftleftarrows: " ⇇ ",
	leftrightarrows: " ⇆ ",
	rightleftarrows: " ⇄ ",
	looparrowright: " ↬ ",
	looparrowleft: " ↫ ",
	curvearrowright: " ↷ ",
	curvearrowleft: " ↶ ",
	circlearrowright: " ↻ ",
	circlearrowleft: " ↺ ",
	subsetneq: " ⊊ ",
	supsetneq: " ⊋ ",
	nsubseteq: " ⊈ ",
	nsupseteq: " ⊉ ",
	lesssim: " ≲ ",
	gtrsim: " ≳ ",
	lessapprox: " ⪅ ",
	gtrapprox: " ⪆ ",
	triangleqed: " ≜ ",
	bumpeq: " ≏ ",
	Bumpeq: " ≎ ",
	circeq: " ≗ ",
	fallingdotseq: " ≒ ",
	risingdotseq: " ≓ ",
	backsim: " ∽ ",
	backsimeq: " ⋍ ",
	pitchfork: " ⋔ ",
	between: " ≬ ",
	intercal: " ⊺ ",
	veebar: " ⊻ ",
	barwedge: " ⊼ ",
	doublebarwedge: " ⌆ ",
	ltimes: " ⋉ ",
	rtimes: " ⋊ ",
	boxplus: " ⊞ ",
	boxminus: " ⊟ ",
	boxtimes: " ⊠ ",
	boxdot: " ⊡ ",
	circledast: " ⊛ ",
	circledcirc: " ⊚ ",
	circleddash: " ⊝ ",
	dotplus: " ∔ ",
	divideontimes: " ⋇ ",
	centerdot: " · ",
	lozenge: "◊",
	blacklozenge: "◆",
	blacktriangle: "▲",
	blacktriangledown: "▼",
	bigstar: "★",
	maltese: "✠",
	complement: "∁",
	eth: "ð",
	mho: "℧",
	Finv: "Ⅎ",
	Game: "⅁",
	Bbbk: "𝕜",
	diagup: "╱",
	diagdown: "╲",
	ulcorner: "⌜",
	urcorner: "⌝",
	llcorner: "⌞",
	lrcorner: "⌟",
	vdots: "⋮",
	ddots: "⋱",
	iddots: "⋰",
	dots: "…",
};

/** Zero-argument commands that should be stripped cleanly. */
const STRIP_NO_ARG_COMMANDS = new Set([
	"nonumber",
	"notag",
	"allowbreak",
	"strut",
	"mathstrut",
	"hfill",
	"vfill",
	"noindent",
	"centering",
	"relax",
	"protect",
	"ensuremath",
]);

/** Single-argument commands whose content should be unwrapped directly. */
const UNWRAP_ONE_ARG_COMMANDS = new Set([
	"cancel",
	"bcancel",
	"xcancel",
	"sout",
	"mathclap",
	"mathllap",
	"mathrlap",
	"clap",
	"llap",
	"rlap",
	"mathop",
	"mathbin",
	"mathrel",
	"mathord",
	"mathopen",
	"mathclose",
	"mathpunct",
	"mathinner",
	"underline",
	"displaystyle",
	"textstyle",
	"ensure",
]);

/** Single-argument commands that should be dropped completely (or replaced by space). */
const DROP_ONE_ARG_COMMANDS = new Set(["label", "color", "pagecolor", "vspace"]);
const SPACE_ONE_ARG_COMMANDS = new Set(["phantom", "hphantom", "hspace", "mspace"]);
const DROP_ZERO_SPACE_COMMANDS = new Set(["vphantom"]);

const ENV_ALIASES: Record<string, string> = {
	dcases: "cases",
	"dcases*": "cases*",
	rcases: "cases",
	"rcases*": "cases*",
	"gather*": "gather",
	flalign: "align",
	"flalign*": "align*",
	eqnarray: "align",
	"eqnarray*": "align*",
	Bmatrix: "Bmatrix",
};

function readBalancedGroup(
	src: string,
	pos: number,
	openChar: "{" | "[",
	closeChar: "}" | "]",
): { content: string; end: number } | undefined {
	let i = pos;
	while (i < src.length && (src[i] === " " || src[i] === "\t")) i++;
	if (src[i] !== openChar) return undefined;
	i++;
	const start = i;
	let depth = 1;
	while (i < src.length && depth > 0) {
		const ch = src[i]!;
		if (ch === "\\") {
			i += 2;
			continue;
		}
		if (ch === openChar) depth++;
		else if (ch === closeChar) depth--;
		if (depth > 0) i++;
	}
	if (depth !== 0) return undefined;
	return { content: src.slice(start, i), end: i + 1 };
}

function readSingleTokenOrGroup(src: string, pos: number): { content: string; end: number } | undefined {
	const group = readBalancedGroup(src, pos, "{", "}");
	if (group) return group;
	let i = pos;
	while (i < src.length && (src[i] === " " || src[i] === "\t")) i++;
	if (i >= src.length) return undefined;
	if (src[i] === "\\") {
		let j = i + 1;
		while (j < src.length && /[A-Za-z]/.test(src[j]!)) j++;
		if (j === i + 1 && j < src.length) j++;
		return { content: src.slice(i, j), end: j };
	}
	return { content: src[i]!, end: i + 1 };
}

/**
 * Strip redundant outer `$$...$$` or `\[...\]` wrappers when an author puts
 * display-math delimiters inside a fenced ```math / ```latex block.
 */
export function stripOuterMathDelimiters(code: string): string {
	const trimmed = code.trim();
	if (trimmed.startsWith("$$") && trimmed.endsWith("$$") && trimmed.length > 4) {
		return trimmed.slice(2, -2).trim();
	}
	if (trimmed.startsWith("\\[") && trimmed.endsWith("\\]") && trimmed.length > 4) {
		return trimmed.slice(2, -2).trim();
	}
	if (trimmed.startsWith("\\(") && trimmed.endsWith("\\)") && trimmed.length > 4) {
		return trimmed.slice(2, -2).trim();
	}
	return trimmed;
}

/**
 * Convert simple infix TeX `{a \over b}` and `{n \choose k}` inside brace groups
 * into `\frac{a}{b}` and `\binom{n}{k}`.
 */
function rewriteInfixTeX(source: string): string {
	if (!source.includes("\\over") && !source.includes("\\choose")) return source;
	let out = "";
	let i = 0;
	while (i < source.length) {
		if (source[i] === "{") {
			const group = readBalancedGroup(source, i, "{", "}");
			if (group) {
				const inner = rewriteInfixTeX(group.content);
				// Find top-level \over or \choose inside this group (depth 0).
				let splitIdx = -1;
				let kind: "over" | "choose" | null = null;
				let depth = 0;
				for (let k = 0; k < inner.length; k++) {
					const ch = inner[k]!;
					if (ch === "\\") {
						if (depth === 0) {
							if (inner.startsWith("\\over", k) && !/[A-Za-z]/.test(inner[k + 5] ?? "")) {
								splitIdx = k;
								kind = "over";
								break;
							}
							if (inner.startsWith("\\choose", k) && !/[A-Za-z]/.test(inner[k + 7] ?? "")) {
								splitIdx = k;
								kind = "choose";
								break;
							}
						}
						k++;
						continue;
					}
					if (ch === "{") depth++;
					else if (ch === "}") depth--;
				}
				if (kind && splitIdx >= 0) {
					const cmdLen = kind === "over" ? 5 : 7;
					const lhs = inner.slice(0, splitIdx).trim();
					const rhs = inner.slice(splitIdx + cmdLen).trim();
					out += kind === "over" ? `\\frac{${lhs}}{${rhs}}` : `\\binom{${lhs}}{${rhs}}`;
				} else {
					out += `{${inner}}`;
				}
				i = group.end;
				continue;
			}
		}
		out += source[i]!;
		i++;
	}
	return out;
}

/**
 * Normalize LaTeX expressions so common commands/environments that pi-tui's
 * built-in `renderLatex` rejects (causing a full fallback to raw source) are
 * cleanly mapped to supported equivalents or Unicode symbols.
 */
export function normalizeLatex(source: string): string {
	let src = rewriteInfixTeX(source);

	// Strip subequations wrapper while keeping inner math.
	src = src.replace(/\\begin\{subequations\}\s*/g, "").replace(/\s*\\end\{subequations\}/g, "");

	// Normalize unsupported environment aliases (e.g. dcases -> cases, gather* -> gather).
	src = src.replace(/\\(begin|end)\{([^}]+)\}/g, (full, kind: string, env: string) => {
		const mapped = ENV_ALIASES[env];
		return mapped ? `\\${kind}{${mapped}}` : full;
	});

	let out = "";
	let i = 0;
	while (i < src.length) {
		if (src[i] !== "\\") {
			out += src[i]!;
			i++;
			continue;
		}

		// Handle `\\` line breaks with optional `*` and/or `[4pt]` vertical spacing.
		if (src[i + 1] === "\\") {
			i += 2;
			if (src[i] === "*") i++;
			const opt = readBalancedGroup(src, i, "[", "]");
			if (opt && /^[\d.\-+a-zA-Z\s]+$/.test(opt.content)) {
				i = opt.end;
			}
			out += "\\\\";
			continue;
		}

		// Non-letter escape (e.g. `\,`, `\;`, `\|`, `\{`, `\ `) -> keep as-is.
		const next = src[i + 1];
		if (!next || !/[A-Za-z]/.test(next)) {
			out += src.slice(i, i + 2);
			i += 2;
			continue;
		}

		let j = i + 1;
		while (j < src.length && /[A-Za-z]/.test(src[j]!)) j++;
		const cmd = src.slice(i + 1, j);
		const isStarred = src[j] === "*";

		if (STRIP_NO_ARG_COMMANDS.has(cmd)) {
			i = j + (isStarred ? 1 : 0);
			continue;
		}

		if (cmd === "tag") {
			const arg = readBalancedGroup(src, j + (isStarred ? 1 : 0), "{", "}");
			if (arg) {
				const inner = normalizeLatex(arg.content).trim();
				out += isStarred ? ` \\quad ${inner}` : ` \\quad (${inner})`;
				i = arg.end;
				continue;
			}
		}

		if (cmd === "eqref") {
			const arg = readBalancedGroup(src, j, "{", "}");
			if (arg) {
				out += `(\\text{${arg.content.trim()}})`;
				i = arg.end;
				continue;
			}
		}

		if (cmd === "textcolor" || cmd === "colorbox" || cmd === "fcolorbox") {
			// Skip color argument(s), keep the body.
			let cursor = j;
			const opt = readBalancedGroup(src, cursor, "[", "]");
			if (opt) cursor = opt.end;
			const colorArg = readBalancedGroup(src, cursor, "{", "}");
			if (colorArg) {
				cursor = colorArg.end;
				if (cmd === "fcolorbox") {
					const bgArg = readBalancedGroup(src, cursor, "{", "}");
					if (bgArg) cursor = bgArg.end;
				}
				const bodyArg = readBalancedGroup(src, cursor, "{", "}");
				if (bodyArg) {
					out += normalizeLatex(bodyArg.content);
					i = bodyArg.end;
					continue;
				}
			}
		}

		if (cmd === "mathbb") {
			const arg = readSingleTokenOrGroup(src, j);
			if (arg) {
				const mapped = Array.from(arg.content.trim(), (ch) => BLACKBOARD_ALL[ch] ?? ch).join("");
				out += mapped;
				i = arg.end;
				continue;
			}
		}

		if (
			cmd === "xrightarrow" ||
			cmd === "xleftarrow" ||
			cmd === "xRightarrow" ||
			cmd === "xLeftarrow" ||
			cmd === "xleftrightarrow" ||
			cmd === "xlongequal"
		) {
			let cursor = j;
			const below = readBalancedGroup(src, cursor, "[", "]");
			if (below) cursor = below.end;
			const above = readBalancedGroup(src, cursor, "{", "}");
			if (above) {
				const arrow =
					cmd === "xrightarrow"
						? "\\longrightarrow"
						: cmd === "xleftarrow"
							? "\\longleftarrow"
							: cmd === "xRightarrow"
								? "\\Longrightarrow"
								: cmd === "xLeftarrow"
									? "\\Longleftarrow"
									: cmd === "xleftrightarrow"
										? "\\longleftrightarrow"
										: "=";
				const aboveNorm = normalizeLatex(above.content).trim();
				const belowNorm = below ? normalizeLatex(below.content).trim() : "";
				let expr = arrow;
				if (aboveNorm) expr = `\\overset{${aboveNorm}}{${expr}}`;
				if (belowNorm) expr = `\\underset{${belowNorm}}{${expr}}`;
				out += ` ${expr} `;
				i = above.end;
				continue;
			}
		}

		if (cmd === "kern" || cmd === "mkern") {
			// Consume dimension token like `2mu`, `-1pt`, `0.5em`.
			const dimMatch = /^\s*[-+]?[\d.]+\s*[a-zA-Z]+/.exec(src.slice(j));
			i = j + (dimMatch ? dimMatch[0].length : 0);
			out += " ";
			continue;
		}

		if (DROP_ONE_ARG_COMMANDS.has(cmd)) {
			let cursor = j;
			if (cmd === "color") {
				const opt = readBalancedGroup(src, cursor, "[", "]");
				if (opt) cursor = opt.end;
			}
			const arg = readBalancedGroup(src, cursor, "{", "}");
			if (arg) {
				i = arg.end;
				continue;
			}
		}

		if (DROP_ZERO_SPACE_COMMANDS.has(cmd)) {
			const arg = readBalancedGroup(src, j, "{", "}");
			if (arg) {
				i = arg.end;
				continue;
			}
		}

		if (SPACE_ONE_ARG_COMMANDS.has(cmd)) {
			const arg = readBalancedGroup(src, j + (isStarred ? 1 : 0), "{", "}");
			if (arg) {
				out += " ";
				i = arg.end;
				continue;
			}
		}

		if (UNWRAP_ONE_ARG_COMMANDS.has(cmd)) {
			const arg = readBalancedGroup(src, j, "{", "}");
			if (arg) {
				out += `{${normalizeLatex(arg.content)}}`;
				i = arg.end;
				continue;
			}
		}

		if (cmd === "text" || cmd === "textrm" || cmd === "textbf" || cmd === "textit" || cmd === "mbox") {
			// Keep pi-tui's text command intact so nested math doesn't get mangled, just advance past it.
			const arg = readBalancedGroup(src, j, "{", "}");
			if (arg) {
				out += `\\${cmd}{${arg.content}}`;
				i = arg.end;
				continue;
			}
		}

		const alias = COMMAND_ALIASES[cmd];
		if (alias !== undefined) {
			out += alias;
			i = j;
			continue;
		}

		out += `\\${cmd}`;
		i = j;
	}

	return out;
}

/**
 * Best-effort sanitization when an exotic unknown LaTeX command still causes
 * `renderLatex` to return `undefined`: unwraps unknown `\unknown{x}` -> `x`
 * and drops unknown zero-arg `\unknown` -> `unknown`, then retries `renderLatex`.
 */
function sanitizeUnknownCommands(source: string): string {
	// Replace remaining unknown `\begin{env}...\end{env}` with their body.
	let s = source.replace(/\\begin\{[^}]+\}(?:\[[^\]]*\])?/g, "").replace(/\\end\{[^}]+\}/g, "");
	// Keep known pi-tui commands intact? Easier: probe by checking if a command alone renders in renderLatex.
	let out = "";
	let i = 0;
	while (i < s.length) {
		if (s[i] !== "\\") {
			out += s[i]!;
			i++;
			continue;
		}
		if (s[i + 1] === "\\") {
			out += "\\\\";
			i += 2;
			continue;
		}
		const next = s[i + 1];
		if (!next || !/[A-Za-z]/.test(next)) {
			out += s.slice(i, i + 2);
			i += 2;
			continue;
		}
		let j = i + 1;
		while (j < s.length && /[A-Za-z]/.test(s[j]!)) j++;
		const cmd = s.slice(i + 1, j);

		// Check whether pi-tui recognizes this command (with or without args).
		const probe = renderLatex(`\\${cmd}`);
		if (probe !== undefined) {
			out += `\\${cmd}`;
			i = j;
			continue;
		}
		// Check common multi-arg commands that fail 0-arg probe.
		if (
			cmd === "frac" ||
			cmd === "dfrac" ||
			cmd === "tfrac" ||
			cmd === "sqrt" ||
			cmd === "binom" ||
			cmd === "dbinom" ||
			cmd === "tbinom" ||
			cmd === "overset" ||
			cmd === "underset" ||
			cmd === "stackrel" ||
			cmd === "operatorname" ||
			cmd === "boxed" ||
			cmd === "fbox" ||
			cmd === "pmod" ||
			cmd === "pod" ||
			cmd === "not" ||
			cmd === "text" ||
			cmd === "textbf" ||
			cmd === "textit" ||
			cmd === "textrm" ||
			cmd === "textsf" ||
			cmd === "texttt" ||
			cmd === "textnormal" ||
			cmd === "mathrm" ||
			cmd === "mathbf" ||
			cmd === "mathit" ||
			cmd === "mathcal" ||
			cmd === "mathfrak" ||
			cmd === "mathscr" ||
			cmd === "mathsf" ||
			cmd === "mathtt" ||
			cmd === "boldsymbol" ||
			cmd === "bm" ||
			cmd === "mbox" ||
			cmd === "hat" ||
			cmd === "bar" ||
			cmd === "tilde" ||
			cmd === "vec" ||
			cmd === "dot" ||
			cmd === "ddot" ||
			cmd === "overline" ||
			cmd === "widehat" ||
			cmd === "widetilde" ||
			cmd === "overrightarrow" ||
			cmd === "overleftarrow" ||
			cmd === "overbrace" ||
			cmd === "underbrace" ||
			cmd === "substack" ||
			cmd === "smash" ||
			cmd === "emph" ||
			cmd === "pmb"
		) {
			out += `\\${cmd}`;
			i = j;
			continue;
		}

		// Unknown command: unwrap `{arg}` if present, otherwise emit command name as plain text.
		const arg = readBalancedGroup(s, j, "{", "}");
		if (arg) {
			out += sanitizeUnknownCommands(arg.content);
			i = arg.end;
		} else {
			out += `\\text{${cmd}}`;
			i = j;
		}
	}
	return out;
}

export interface EnhancedLatexOptions {
	display?: boolean;
	maxWidth?: number;
}

export interface EnhancedLatexResult {
	text: string;
	/** True when 2D display layout fit cleanly (should NOT be word-wrapped). */
	is2D: boolean;
	/** True when 2D display math exceeded `maxWidth` and degraded to compact inline form. */
	degradedFrom2D?: boolean;
}

/**
 * Enhanced terminal LaTeX renderer built on `@earendil-works/pi-tui`'s `renderLatex`:
 * 1. Normalizes common LaTeX commands/environments that pi-tui does not natively recognize.
 * 2. When 2D display math exceeds `maxWidth`, gracefully degrades to compact inline Unicode math
 *    (which wraps cleanly) instead of dumping raw LaTeX source.
 * 3. When unknown macros still cause a failure, sanitizes unknown commands and retries so
 *    known math constructs still render cleanly.
 */
export function renderEnhancedLatex(
	source: string,
	options: EnhancedLatexOptions = {},
): EnhancedLatexResult | undefined {
	const trimmed = source.trim();
	if (!trimmed) return undefined;

	const normalized = normalizeLatex(trimmed);
	const display = options.display === true;
	const maxWidth = options.maxWidth;

	const fits = (rendered: string): boolean => {
		if (maxWidth === undefined) return true;
		return rendered.split("\n").every((line) => visibleWidth(line) <= maxWidth);
	};

	const tryRender = (expr: string): EnhancedLatexResult | undefined => {
		if (display) {
			const twoD = renderLatex(expr, { display: true });
			if (twoD !== undefined) {
				if (fits(twoD)) {
					return { text: twoD, is2D: twoD.includes("\n") };
				}
				// Too wide for 2D stacked layout -> fall back to compact Unicode form that wraps cleanly.
				const compact = renderLatex(expr, { display: false });
				if (compact !== undefined) {
					return { text: compact, is2D: false, degradedFrom2D: true };
				}
				return { text: twoD, is2D: false, degradedFrom2D: true };
			}
			const compact = renderLatex(expr, { display: false });
			if (compact !== undefined) {
				return { text: compact, is2D: false };
			}
			return undefined;
		}
		const inline = renderLatex(expr, { display: false });
		return inline !== undefined ? { text: inline, is2D: false } : undefined;
	};

	const direct = tryRender(normalized);
	if (direct) return direct;

	// Second pass: sanitize exotic unknown macros and retry.
	const sanitized = sanitizeUnknownCommands(normalized);
	if (sanitized !== normalized) {
		const retried = tryRender(sanitized);
		if (retried) return retried;
	}

	return undefined;
}

// ============================================================================
// Markdown math preprocessor (fence-aware & inline-code-aware)
// ============================================================================

const FENCE_OPEN_RE = /^( {0,3}(?:>\s*)*)(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE_RE = /^( {0,3}(?:>\s*)*)(`{3,}|~{3,})[ \t]*$/;

/**
 * Returns true if the body of a `$ ... $` span with boundary spaces clearly looks
 * like a mathematical expression rather than currency (e.g. `$ 5 and $ 10`).
 */
function looksLikeSpacedInlineMath(body: string): boolean {
	const trimmed = body.trim();
	if (!trimmed || trimmed.includes("\n") || trimmed.includes("`")) return false;
	// Currency guard: "$ 100" or "$ 5.50"
	if (/^\d+(?:[.,]\d+)?(?:\s*(?:k|m|b|usd|rmb|cny|eur|gbp|元|美元))?$/i.test(trimmed)) {
		return false;
	}
	// Single math variable (e.g. "$ x $", "$ n $", "$ α $")
	if (/^[A-Za-zα-ωΑ-Ω]$/.test(trimmed)) return true;
	// Explicit LaTeX command (e.g. \alpha, \frac, \sum)
	if (/\\[A-Za-z]+/.test(trimmed)) return true;
	// Subscript / superscript on an identifier (e.g. x_i, x^2, a_{n+1})
	if (/[A-Za-z0-9)\]}][_^](?:\{[^}]+\}|[A-Za-z0-9+-])/.test(trimmed)) return true;
	// Equation / inequality with math operators and identifiers (e.g. x + y = z, a <= b)
	if (/[A-Za-zα-ωΑ-Ω]/.test(trimmed) && /[=<>≤≥≠≈∈±×÷]/.test(trimmed)) return true;
	// Algebraic expression with binary operators (e.g. a + b, x / 2) — reject plain hyphenated words
	if (/[A-Za-zα-ωΑ-Ω0-9]\s+[+\-*/]\s+[A-Za-zα-ωΑ-Ω0-9]/.test(trimmed) && /[A-Za-zα-ωΑ-Ω]/.test(trimmed)) {
		return true;
	}
	return false;
}

/**
 * Normalize inline `$ expr $` (with boundary spaces) outside inline code spans
 * so pi-tui's `tokenizeInlineLatex` accepts them.
 */
function normalizeSpacedInlineMathInLine(line: string): string {
	if (!line.includes("$")) return line;
	let out = "";
	let i = 0;

	while (i < line.length) {
		// Skip inline code spans (matching backtick run).
		if (line[i] === "`") {
			let run = 0;
			while (i + run < line.length && line[i + run] === "`") run++;
			const delim = "`".repeat(run);
			const closeIdx = line.indexOf(delim, i + run);
			if (closeIdx >= 0) {
				out += line.slice(i, closeIdx + run);
				i = closeIdx + run;
				continue;
			}
			out += delim;
			i += run;
			continue;
		}

		// Skip escaped `\$`.
		if (line[i] === "\\" && line[i + 1] === "$") {
			out += "\\$";
			i += 2;
			continue;
		}

		// Skip `$$` (handled as display/double-dollar math).
		if (line[i] === "$" && line[i + 1] === "$") {
			out += "$$";
			i += 2;
			continue;
		}

		if (line[i] === "$") {
			// Find next unescaped single `$` (not `$$`).
			let close = -1;
			let k = i + 1;
			while (k < line.length) {
				if (line[k] === "\\" && k + 1 < line.length) {
					k += 2;
					continue;
				}
				if (line[k] === "`") {
					// Backtick inside -> bail out on this candidate.
					break;
				}
				if (line[k] === "$") {
					if (line[k + 1] === "$") {
						k += 2;
						continue;
					}
					close = k;
					break;
				}
				k++;
			}

			if (close > i + 1) {
				const rawInner = line.slice(i + 1, close);
				const hasBoundarySpace = /^[ \t]/.test(rawInner) || /[ \t]$/.test(rawInner);
				const afterClose = line[close + 1] ?? "";
				if (hasBoundarySpace && !/^\d/.test(afterClose) && looksLikeSpacedInlineMath(rawInner)) {
					out += `$${rawInner.trim()}$`;
					i = close + 1;
					continue;
				}
			}
		}

		out += line[i]!;
		i++;
	}

	return out;
}

function countUnescapedDoubleDollars(text: string): number {
	let count = 0;
	for (let i = 0; i < text.length - 1; i++) {
		if (text[i] === "\\") {
			i++;
			continue;
		}
		if (text[i] === "$" && text[i + 1] === "$") {
			count++;
			i++;
		}
	}
	return count;
}

/**
 * Fence-aware Markdown math preprocessor:
 * 1. Trims boundary whitespace in clearly mathematical `$ x + y = z $` spans so pi-tui parses them.
 * 2. Promotes mid-paragraph multi-line `$$...$$` and `\[...\]` onto standalone block lines so
 *    `marked` tokenizes them as `latexBlock` instead of failing inline.
 */
export function preprocessMarkdownMath(markdown: string): string {
	if (!markdown.includes("$") && !markdown.includes("\\[")) return markdown;

	const lines = markdown.split("\n");
	const out: string[] = [];
	let fence: { char: "`" | "~"; len: number } | undefined;
	let inDisplayMath: "$$" | "\\[" | undefined;

	for (let idx = 0; idx < lines.length; idx++) {
		const line = lines[idx]!;

		// Track fenced code blocks so we never touch code.
		if (fence) {
			out.push(line);
			const close = FENCE_CLOSE_RE.exec(line);
			if (close && close[2]![0] === fence.char && close[2]!.length >= fence.len) {
				fence = undefined;
			}
			continue;
		}

		if (!inDisplayMath) {
			const open = FENCE_OPEN_RE.exec(line);
			if (open) {
				const marker = open[2]!;
				const info = open[3] ?? "";
				if (!(marker[0] === "`" && info.includes("`"))) {
					fence = { char: marker[0] as "`" | "~", len: marker.length };
					out.push(line);
					continue;
				}
			}
		}

		// Handle multi-line display math opened on a prior line.
		if (inDisplayMath) {
			const closeDelim = inDisplayMath === "$$" ? "$$" : "\\]";
			const trimmed = line.trim();
			if (trimmed === closeDelim) {
				out.push(line);
				inDisplayMath = undefined;
				continue;
			}
			const closePos = line.indexOf(closeDelim);
			if (closePos >= 0) {
				const before = line.slice(0, closePos).trimEnd();
				const after = line.slice(closePos + closeDelim.length).trim();
				if (!after && /^ {0,3}(?:>\s*)*$/.test(line.slice(0, closePos))) {
					out.push(line);
					inDisplayMath = undefined;
					continue;
				}
				if (before) out.push(before);
				out.push(closeDelim);
				if (after) {
					out.push("");
					out.push(normalizeSpacedInlineMathInLine(after));
				}
				inDisplayMath = undefined;
				continue;
			}
			out.push(line);
			continue;
		}

		// Standalone `$$` or `\[` opener line (including inside blockquotes like `> $$`) ->
		// enter display math without mutating interior lines.
		const standaloneOpen = /^ {0,3}(?:>\s*)*(\$\$|\\\[)[ \t]*$/.exec(line);
		if (standaloneOpen) {
			const delim = standaloneOpen[1] as "$$" | "\\[";
			const closeDelim = delim === "$$" ? "$$" : "\\]";
			let foundClose = false;
			for (let k = idx + 1; k < lines.length; k++) {
				if (lines[k]!.includes(closeDelim)) {
					foundClose = true;
					break;
				}
			}
			if (foundClose) {
				out.push(line);
				inDisplayMath = delim;
				continue;
			}
		}

		// Detect display math opener `$$` or `\[` at the end of a non-empty prose line
		// (e.g. `看这个 $$`, `如下：$$`, or `Formula:\[`), followed by formula lines and closer.
		// Guard against single-line self-closed `$$...$$` (where `prefix` has an odd count of `$$`).
		const trailingOpen = /^(.*?\S)[ \t]*(\$\$|\\\[)[ \t]*$/.exec(line);
		if (
			trailingOpen &&
			!trailingOpen[1]!.includes("`") &&
			!trailingOpen[1]!.endsWith("\\") &&
			!trailingOpen[1]!.endsWith("$")
		) {
			const prefix = trailingOpen[1]!;
			const delim = trailingOpen[2] as "$$" | "\\[";
			const isBalancedBeforeTrailing =
				delim !== "$$" || countUnescapedDoubleDollars(prefix) % 2 === 0;
			if (isBalancedBeforeTrailing) {
				const closeDelim = delim === "$$" ? "$$" : "\\]";
				// Verify a matching closer exists on a subsequent line before splitting.
				let foundClose = false;
				for (let k = idx + 1; k < lines.length; k++) {
					if (lines[k]!.includes(closeDelim)) {
						foundClose = true;
						break;
					}
				}
				if (foundClose) {
					out.push(normalizeSpacedInlineMathInLine(prefix));
					out.push("");
					out.push(delim);
					inDisplayMath = delim;
					continue;
				}
			}
		}

		out.push(normalizeSpacedInlineMathInLine(line));
	}

	return out.join("\n");
}

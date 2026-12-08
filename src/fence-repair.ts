const MARKDOWN_LANGS = new Set(["markdown", "md", "gfm", "mdx"]);

// Conservative language token check for inner fences inside ```markdown blocks.
const LANG_TOKEN_RE = /^[A-Za-z][A-Za-z0-9_.+-]*$/;
const FENCE_LINE_RE = /^( {0,3})(`{3,}|~{3,})([ \t]*)(.*)$/;

export function isMarkdownLang(lang: string | undefined): boolean {
	if (!lang) return false;
	const token = lang.trim().split(/\s+/, 1)[0]?.toLowerCase() ?? "";
	return MARKDOWN_LANGS.has(token);
}

interface ParsedFence {
	indent: string;
	char: "`" | "~";
	len: number;
	ws: string;
	info: string;
	lang: string;
	isClosing: boolean;
}

function parseFenceLine(line: string): ParsedFence | null {
	const match = FENCE_LINE_RE.exec(line);
	if (!match) return null;
	const indent = match[1]!;
	const marker = match[2]!;
	const ws = match[3]!;
	const rawInfo = match[4] ?? "";
	const char = marker[0] as "`" | "~";
	const len = marker.length;
	const trimmedInfo = rawInfo.trim();

	// CommonMark: backtick info strings cannot contain backticks.
	if (char === "`" && trimmedInfo.includes("`")) return null;

	const isClosing = trimmedInfo.length === 0;
	const lang = isClosing ? "" : (trimmedInfo.split(/\s+/, 1)[0] ?? "").toLowerCase();

	return {
		indent,
		char,
		len,
		ws,
		info: rawInfo,
		lang,
		isClosing,
	};
}

interface Frame {
	openIndex: number;
	openFence: ParsedFence;
	isMarkdown: boolean;
	maxInnerLen: number;
	childrenPromotions: Array<{ index: number; newLen: number; fence: ParsedFence }>;
}

/**
 * Repairs mismatched nested code fences inside ```markdown / ```md blocks.
 *
 * Example: a model writes ```markdown containing ```python ... ``` and closes
 * with ```, which breaks CommonMark parsing and swallows the rest of the reply
 * into an unclosed code block. Promoting the outer fence to ```` fixes parsing
 * without mutating valid blocks.
 *
 * Conservative: only promotes when all nested openers have explicit language
 * tags and a matching outer closing fence is found. Otherwise leaves the block
 * untouched.
 */
export function repairNestedFences(markdown: string): string {
	const lines = markdown.split("\n");
	const out = lines.slice();
	let i = 0;

	while (i < lines.length) {
		const open = parseFenceLine(lines[i]!);
		if (!open) {
			i++;
			continue;
		}

		// Non-markdown top-level code block: skip straight to its CommonMark closer.
		if (!isMarkdownLang(open.lang)) {
			let j = i + 1;
			while (j < lines.length) {
				const close = parseFenceLine(lines[j]!);
				if (close && close.isClosing && close.char === open.char && close.len >= open.len) {
					j++;
					break;
				}
				j++;
			}
			i = j;
			continue;
		}

		// Markdown code block: scan with an explicit nesting stack to detect
		// inner language-tagged blocks using the same fence character.
		const stack: Frame[] = [
			{
				openIndex: i,
				openFence: open,
				isMarkdown: true,
				maxInnerLen: 0,
				childrenPromotions: [],
			},
		];

		let j = i + 1;
		let closedOuter = false;

		while (j < lines.length && stack.length > 0) {
			const parsed = parseFenceLine(lines[j]!);
			const top = stack[stack.length - 1]!;

			if (parsed && parsed.char === open.char) {
				if (parsed.isClosing) {
					// Closing fence: matches top frame if its length is at least top's opener length
					// (or equal when inside a broken same-length nested block).
					if (parsed.len >= top.openFence.len) {
						stack.pop();
						const requiredLen =
							top.maxInnerLen >= top.openFence.len ? top.maxInnerLen + 1 : top.openFence.len;

						if (requiredLen > top.openFence.len) {
							top.childrenPromotions.push(
								{ index: top.openIndex, newLen: requiredLen, fence: top.openFence },
								{ index: j, newLen: requiredLen, fence: parsed },
							);
						}

						if (stack.length === 0) {
							// Outer markdown block closed cleanly: apply any needed promotions.
							for (const promo of top.childrenPromotions) {
								const marker = promo.fence.char.repeat(promo.newLen);
								out[promo.index] = promo.fence.isClosing
									? `${promo.fence.indent}${marker}`
									: `${promo.fence.indent}${marker}${promo.fence.ws}${promo.fence.info}`;
							}
							closedOuter = true;
							j++;
							break;
						} else {
							const parent = stack[stack.length - 1]!;
							parent.maxInnerLen = Math.max(parent.maxInnerLen, requiredLen);
							parent.childrenPromotions.push(...top.childrenPromotions);
						}
					}
				} else if (top.isMarkdown && LANG_TOKEN_RE.test(parsed.lang)) {
					// Nested language-tagged code fence inside a markdown frame.
					stack.push({
						openIndex: j,
						openFence: parsed,
						isMarkdown: isMarkdownLang(parsed.lang),
						maxInnerLen: 0,
						childrenPromotions: [],
					});
				}
			}
			j++;
		}

		if (closedOuter) {
			i = j;
		} else {
			// Unmatched / still streaming: fall back to standard CommonMark skip without mutating.
			let k = i + 1;
			while (k < lines.length) {
				const close = parseFenceLine(lines[k]!);
				if (close && close.isClosing && close.char === open.char && close.len >= open.len) {
					k++;
					break;
				}
				k++;
			}
			i = k;
		}
	}

	return out.join("\n");
}

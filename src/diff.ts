import {
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi,
	type MarkdownTheme,
} from "@earendil-works/pi-tui";
import {
	languageLabel,
	MIN_BOX_WIDTH,
	renderFrame,
	type BoxButton,
	type FrameLine,
	type TitleSuffix,
} from "./box.ts";

export interface DiffThemeLike {
	appearance?: "dark" | "light";
	fg?: (color: string, text: string) => string;
	bg?: (color: string, text: string) => string;
	bold?: (text: string) => string;
	italic?: (text: string) => string;
	getFgAnsi?: (color: string) => string;
	getBgAnsi?: (color: string) => string;
	getColorMode?: () => string;
}

export interface DiffPalette {
	addRowBgAnsi: string;
	removeRowBgAnsi: string;
	hunkRowBgAnsi: string;
	addEmphasisBgAnsi: string;
	removeEmphasisBgAnsi: string;
	outerBgAnsi: string;
	addFg: (text: string) => string;
	removeFg: (text: string) => string;
	contextFg: (text: string) => string;
	codeFg: (text: string) => string;
	hunkFg: (text: string) => string;
	mutedFg: (text: string) => string;
	dimFg: (text: string) => string;
	bold: (text: string) => string;
	italic: (text: string) => string;
}

export type DiffLineKind =
	| "file-header"
	| "hunk"
	| "add"
	| "remove"
	| "context"
	| "no-newline";

export interface ParsedDiffLine {
	kind: DiffLineKind;
	raw: string;
	/** Code content with leading `+` / `-` / ` ` diff marker stripped (for add/remove/context). */
	content: string;
	oldLine?: number;
	newLine?: number;
	/** File index (for multi-file syntax highlighting). */
	fileIndex: number;
	/** For hunk headers: the `@@ ... @@` range portion. */
	hunkRange?: string;
	/** For hunk headers: optional trailing context (e.g. function signature). */
	hunkContext?: string;
	/** For `---` / `+++` file headers: marker prefix. */
	headerMarker?: "---" | "+++";
}

export interface ParsedDiffFile {
	path?: string;
	lang?: string;
}

export interface ParsedDiff {
	lines: ParsedDiffLine[];
	files: ParsedDiffFile[];
	hasLineNumbers: boolean;
	lineNumberMode: "none" | "single" | "dual";
	maxOldLine: number;
	maxNewLine: number;
	addedCount: number;
	removedCount: number;
}

export interface DiffSpan {
	start: number;
	end: number;
}

export interface DiffRenderOptions {
	code: string;
	lang?: string;
	/** Optional fallback language inferred from surrounding Markdown context (used only when neither file header, fence sub-lang, nor code heuristics resolve a language). */
	contextLangHint?: string;
	width: number;
	theme: MarkdownTheme;
	piTheme?: DiffThemeLike;
	buttons?: BoxButton[];
	styleTitle?: (text: string) => string;
	preserveOuterBg?: boolean;
	outerBgAnsi?: string;
}

const DIFF_LANGS = new Set(["diff", "patch", "udiff", "unified"]);

const EXT_TO_LANG: Record<string, string> = {
	ts: "typescript",
	tsx: "typescript",
	mts: "typescript",
	cts: "typescript",
	js: "javascript",
	jsx: "javascript",
	mjs: "javascript",
	cjs: "javascript",
	py: "python",
	pyi: "python",
	pyw: "python",
	pyx: "python",
	pxd: "python",
	bzl: "python",
	bazel: "python",
	star: "python",
	rb: "ruby",
	rs: "rust",
	go: "go",
	java: "java",
	kt: "kotlin",
	kts: "kotlin",
	swift: "swift",
	dart: "dart",
	groovy: "groovy",
	gradle: "groovy",
	nix: "nix",
	c: "c",
	h: "c",
	cpp: "cpp",
	cc: "cpp",
	cxx: "cpp",
	hpp: "cpp",
	hh: "cpp",
	hxx: "cpp",
	inl: "cpp",
	ipp: "cpp",
	tpp: "cpp",
	cu: "cpp",
	cuh: "cpp",
	hip: "cpp",
	cs: "csharp",
	php: "php",
	sh: "bash",
	bash: "bash",
	zsh: "bash",
	fish: "bash",
	ps1: "powershell",
	sql: "sql",
	html: "html",
	htm: "html",
	css: "css",
	scss: "scss",
	sass: "scss",
	less: "less",
	json: "json",
	jsonc: "json",
	json5: "json",
	jsonl: "json",
	ndjson: "json",
	yaml: "yaml",
	yml: "yaml",
	toml: "ini",
	ini: "ini",
	cfg: "ini",
	conf: "ini",
	properties: "properties",
	xml: "xml",
	svg: "xml",
	md: "markdown",
	mdx: "markdown",
	markdown: "markdown",
	lua: "lua",
	perl: "perl",
	pl: "perl",
	r: "r",
	scala: "scala",
	clj: "clojure",
	ex: "elixir",
	exs: "elixir",
	erl: "erlang",
	hs: "haskell",
	ml: "ocaml",
	vim: "vim",
	graphql: "graphql",
	gql: "graphql",
	proto: "protobuf",
	tf: "ini",
	hcl: "ini",
	vue: "html",
	svelte: "html",
	mk: "makefile",
	mak: "makefile",
	cmake: "cmake",
	glsl: "glsl",
	vert: "glsl",
	frag: "glsl",
	comp: "glsl",
	geom: "glsl",
};

const LANG_ALIASES: Record<string, string> = {
	"c++": "cpp",
	"c#": "csharp",
	cuda: "cpp",
	cu: "cpp",
	cuh: "cpp",
	hip: "cpp",
	golang: "go",
	shell: "bash",
	shellscript: "bash",
	py3: "python",
	python3: "python",
	starlark: "python",
	cython: "python",
	ts: "typescript",
	tsx: "typescript",
	js: "javascript",
	jsx: "javascript",
	rs: "rust",
	rb: "ruby",
	kt: "kotlin",
	yml: "yaml",
	toml: "ini",
};

const FILE_META_PREFIXES = [
	"index ",
	"old mode ",
	"new mode ",
	"deleted file mode ",
	"new file mode ",
	"rename from ",
	"rename to ",
	"copy from ",
	"copy to ",
	"similarity index ",
	"dissimilarity index ",
	"Binary files ",
	"GIT binary patch",
] as const;

const HUNK_RE = /^(@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@)(.*)$/;
const COMBINED_HUNK_RE = /^(@@@+[^@]+@@@+)(.*)$/;
const ANSI_SGR_RE = /\x1b\[([0-9;]*)m/g;

type Rgb = [number, number, number];

// ============================================================================
// Language detection helpers
// ============================================================================

function splitCombinedDiffTag(rawLang: string | undefined): { base: string; suffix?: string } | undefined {
	if (!rawLang) return undefined;
	const first = languageLabel(rawLang).toLowerCase();
	if (!first) return undefined;
	if (DIFF_LANGS.has(first)) return { base: first };
	const match = /^(diff|patch|udiff|unified)[:.-](.+)$/.exec(first);
	if (match) {
		return { base: match[1]!, suffix: match[2]! };
	}
	return undefined;
}

export function isDiffLang(lang: string | undefined): boolean {
	return splitCombinedDiffTag(lang) !== undefined;
}

function diffBaseLabel(lang: string | undefined): string {
	return splitCombinedDiffTag(lang)?.base ?? "diff";
}

export function normalizeLangHint(raw: string | undefined): string | undefined {
	if (!raw) return undefined;
	const cleaned = raw.replace(/^["']|["']$/g, "").trim();
	if (!cleaned) return undefined;
	const fromPath = detectLanguageFromPath(cleaned);
	if (fromPath) return fromPath;
	const lower = cleaned.toLowerCase();
	if (DIFF_LANGS.has(lower)) return undefined;
	if (LANG_ALIASES[lower]) return LANG_ALIASES[lower];
	if (EXT_TO_LANG[lower]) return EXT_TO_LANG[lower];
	if (/^[a-z][a-z0-9_+-]{0,20}$/.test(lower)) return lower;
	return undefined;
}

export function extractDiffSubLang(lang: string | undefined): string | undefined {
	if (!lang) return undefined;
	const combined = splitCombinedDiffTag(lang);
	if (combined?.suffix) {
		const resolved = normalizeLangHint(combined.suffix);
		if (resolved) return resolved;
	}
	const parts = lang.trim().split(/\s+/);
	for (let i = 1; i < parts.length; i++) {
		const part = parts[i]!;
		if (!part) continue;
		const kv = /^(?:lang|language|title|file|path)=(.+)$/i.exec(part);
		if (kv) {
			const resolved = normalizeLangHint(kv[1]);
			if (resolved) return resolved;
			continue;
		}
		if (!part.includes("=")) {
			const resolved = normalizeLangHint(part);
			if (resolved) return resolved;
		}
	}
	return undefined;
}

export function detectLanguageFromPath(filePath: string | undefined): string | undefined {
	if (!filePath) return undefined;
	let cleaned = filePath.replace(/^["']|["']$/g, "").trim();
	if (!cleaned || cleaned === "/dev/null") return undefined;
	// Strip trailing `:line(:col)` or `#L123-L145` suffixes common in review citations.
	cleaned = cleaned.replace(/(?::\d+(?::\d+)?|#L\d+(?:-L?\d+)?)$/i, "");
	const base = cleaned.split("/").pop()?.toLowerCase() ?? "";
	if (!base) return undefined;
	if (base === "dockerfile" || base.startsWith("dockerfile.")) return "dockerfile";
	if (base === "makefile" || base === "gnumakefile") return "makefile";
	if (base === "cmakelists.txt") return "cmake";
	if (base === "build" || base === "build.bazel" || base === "workspace" || base === "sconstruct" || base === "sconscript") {
		return "python";
	}
	const dot = base.lastIndexOf(".");
	if (dot <= 0 || dot === base.length - 1) return undefined;
	return EXT_TO_LANG[base.slice(dot + 1)];
}

/**
 * Extract the nearest file-path language hint from Markdown prose immediately preceding a diff fence.
 * Ignores HTTP(S) URLs so web domains never trigger false extensions.
 */
export function inferLanguageFromMarkdownContext(precedingText: string | undefined): string | undefined {
	if (!precedingText) return undefined;
	const sanitized = precedingText.replace(/https?:\/\/\S+/gi, " ");
	let lastCodeLang: string | undefined;
	let lastAnyLang: string | undefined;

	const consider = (candidate: string): void => {
		const lang = detectLanguageFromPath(candidate);
		if (!lang) return;
		lastAnyLang = lang;
		if (lang !== "markdown") lastCodeLang = lang;
	};

	// Match backticked spans, file:// URLs, markdown link labels/paths, or bare file paths with extensions.
	const tokenRe =
		/`([^`\n]{1,200})`|file:\/\/([^\s)>'"`]+)|\[([^\]\n]{1,160})\]\([^)\n]+\)|(?<![A-Za-z0-9_])((?:[\w.@-]+\/)*[\w.-]+\.[A-Za-z][A-Za-z0-9]{0,7}(?::\d+(?::\d+)?)?)/g;
	let match: RegExpExecArray | null;
	while ((match = tokenRe.exec(sanitized)) !== null) {
		const candidate = match[1] ?? match[2] ?? match[3] ?? match[4];
		if (!candidate) continue;
		if (match[1]) {
			// Inside backticks, there may be a path followed by extra words (`foo/bar.py line 10`).
			const firstTok = candidate.trim().split(/\s+/)[0];
			if (firstTok) consider(firstTok);
		} else {
			consider(candidate);
		}
	}

	return lastCodeLang ?? lastAnyLang;
}

/**
 * Conservative, zero-dependency language inference for headerless diff snippets.
 * Only returns a language when strong syntax signals cross a strict confidence threshold,
 * preventing false positives on plain prose or tiny ambiguous fragments.
 */
export function inferLanguageFromCode(codeLines: readonly string[]): string | undefined {
	const lines = codeLines.map((l) => l.trim()).filter((l) => l.length > 0);
	if (lines.length === 0) return undefined;

	const scores: Record<string, number> = {
		python: 0,
		typescript: 0,
		javascript: 0,
		cpp: 0,
		rust: 0,
		go: 0,
		java: 0,
		bash: 0,
		sql: 0,
		json: 0,
		yaml: 0,
	};

	let jsonLikeLines = 0;
	let yamlLikeLines = 0;
	let semicolonLines = 0;

	for (const line of lines) {
		const endsSemi = /;\s*(?:\/\/.*)?$/.test(line);
		if (endsSemi) semicolonLines++;

		// Python signals
		if (/^(?:async\s+)?def\s+[A-Za-z_]\w*\s*\(/.test(line)) scores.python += 4;
		if (/^class\s+[A-Za-z_]\w*(?:\s*\([^)]*\))?\s*:/.test(line)) scores.python += 4;
		if (/\b(?:is\s+not\s+None|is\s+None)\b/.test(line)) scores.python += 4;
		if (/\b(?:self|cls)\.[A-Za-z_]\w*/.test(line)) scores.python += 3;
		if (/^from\s+[A-Za-z_][\w.]*\s+import\s+/.test(line)) scores.python += 4;
		if (/^import\s+[A-Za-z_][\w.]*(?:\s+as\s+\w+)?\s*$/.test(line)) scores.python += 2;
		if (/^elif\b.*:\s*(?:#.*)?$/.test(line)) scores.python += 4;
		if (/^raise\s+[A-Z]\w*/.test(line)) scores.python += 3;
		if (/^except(?:\s+[\w.(),\s]+)?(?:\s+as\s+\w+)?\s*:/.test(line)) scores.python += 4;
		if (/^with\s+.+:\s*(?:#.*)?$/.test(line)) scores.python += 3;
		if (/^(?:if|for|while|try|finally|else)\b.*:\s*(?:#.*)?$/.test(line) && !endsSemi && !line.includes("{")) {
			scores.python += 2;
		}
		if (/\b(?:None|True|False)\b/.test(line) && (/[=:(\[,]/.test(line) || /\b(?:return|if|elif|assert)\b/.test(line))) {
			scores.python += 1;
		}
		if (/\b(?:isinstance|enumerate|getattr|setattr|hasattr|super)\s*\(/.test(line)) scores.python += 2;
		if (/\bf["'][^"']*\{[^}]+\}/.test(line)) scores.python += 2;
		if (/^@[A-Za-z_][\w.]*(?:\(|$)/.test(line) && !/^@Override\b/.test(line)) scores.python += 1;

		// TypeScript / JavaScript signals
		if (/^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+\w*\s*\(/.test(line)) {
			scores.javascript += 3;
			scores.typescript += 3;
		}
		if (/^(?:export\s+)?(?:const|let|var)\s+[\w{[\s,]+\s*(?::|=)/.test(line)) {
			scores.javascript += 2;
			scores.typescript += 2;
		}
		if (/^import\s+(?:type\s+)?(?:\{[^}]+\}|\*\s+as\s+\w+|\w+)\s+from\s+["']/.test(line)) {
			scores.javascript += 3;
			scores.typescript += 4;
		}
		if (/=>\s*(?:\{|\(|[A-Za-z0-9_"'`])/.test(line) && !/^\s*fn\b/.test(line)) {
			scores.javascript += 2;
			scores.typescript += 2;
		}
		if (/\bconsole\.(?:log|warn|error|debug|info)\s*\(/.test(line)) {
			scores.javascript += 3;
			scores.typescript += 3;
		}
		if (/===|!==/.test(line)) {
			scores.javascript += 2;
			scores.typescript += 2;
		}
		if (/^(?:export\s+)?interface\s+[A-Z]\w*/.test(line)) scores.typescript += 4;
		if (/^(?:export\s+)?type\s+[A-Z]\w*(?:<[^>]+>)?\s*=/.test(line)) scores.typescript += 4;
		if (/:\s*(?:string|number|boolean|unknown|never|void|readonly\s|Record<|Promise<|Array<|Map<|Set<)/.test(line)) {
			scores.typescript += 3;
		}
		if (/\bas\s+(?:const|unknown|any)\b/.test(line)) scores.typescript += 2;

		// C / C++ / CUDA signals
		if (/^#\s*include\s*[<"]/.test(line)) scores.cpp += 5;
		if (/\bstd::[A-Za-z_]\w*/.test(line)) scores.cpp += 4;
		if (/\bnullptr\b/.test(line)) scores.cpp += 4;
		if (/^template\s*</.test(line)) scores.cpp += 4;
		if (/^namespace\s+[A-Za-z_]\w*/.test(line)) scores.cpp += 4;
		if (/\b(?:__global__|__device__|__host__|__shared__|constexpr|typename|static_cast|reinterpret_cast|dynamic_cast)\b/.test(line)) {
			scores.cpp += 4;
		}
		if (/\b(?:threadIdx|blockIdx|blockDim|gridDim)\.[xyz]\b/.test(line)) scores.cpp += 4;
		if (/\b(?:uint8_t|uint16_t|uint32_t|uint64_t|int8_t|int16_t|int32_t|int64_t|size_t|ssize_t|ptrdiff_t)\b/.test(line)) {
			scores.cpp += 3;
		}
		if (/^(?:static\s+|inline\s+|extern\s+)?(?:const\s+)?(?:void|int|char|float|double|long|short|unsigned|bool|auto)\s+\*?[A-Za-z_]\w*\s*(?:\(|=|;)/.test(line)) {
			scores.cpp += 2;
		}
		if (/->[A-Za-z_]\w*/.test(line) && endsSemi) scores.cpp += 2;

		// Rust signals
		if (/^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+[A-Za-z_]\w*/.test(line)) scores.rust += 4;
		if (/\blet\s+mut\s+[A-Za-z_]\w*/.test(line)) scores.rust += 4;
		if (/^(?:pub\s+)?(?:struct|enum|trait|impl)\s+[A-Za-z_]\w*/.test(line)) scores.rust += 3;
		if (/\b(?:Option|Result|Vec|Box|Arc|Rc|HashMap|BTreeMap)</.test(line)) scores.rust += 3;
		if (/\b(?:println!|eprintln!|format!|vec!|assert_eq!|assert_ne!|panic!|todo!|unimplemented!)\(/.test(line)) {
			scores.rust += 4;
		}
		if (/&(?:mut\s+)?self\b/.test(line)) scores.rust += 4;
		if (/^use\s+[A-Za-z_]\w*::/.test(line)) scores.rust += 4;

		// Go signals
		if (/^package\s+[a-z]\w*\s*$/.test(line)) scores.go += 4;
		if (/^func\s+(?:\([^)]+\)\s*)?[A-Za-z_]\w*\s*\(/.test(line)) scores.go += 4;
		if (/\bif\s+err\s*!=\s*nil\b/.test(line)) scores.go += 4;
		if (/\b[A-Za-z_]\w*\s*:=\s*/.test(line) && !endsSemi && !line.startsWith("if ") && !line.startsWith("while ")) {
			scores.go += 2;
		}
		if (/^type\s+[A-Za-z_]\w*\s+(?:struct|interface)\s*\{/.test(line)) scores.go += 4;
		if (/\bfmt\.[A-Z]\w*\(/.test(line)) scores.go += 3;
		if (/^(?:defer|go)\s+[A-Za-z_]\w*/.test(line)) scores.go += 3;

		// Java signals
		if (/^(?:public|private|protected)\s+(?:static\s+)?(?:final\s+)?(?:class|interface|enum|record)\s+[A-Z]\w*/.test(line)) {
			scores.java += 4;
		}
		if (/\bSystem\.out\.print/.test(line)) scores.java += 4;
		if (/^@Override\s*$/.test(line)) scores.java += 4;
		if (/^import\s+(?:static\s+)?[a-z][\w.]+\.[A-Za-z_*]+;\s*$/.test(line)) scores.java += 3;

		// Bash / Shell signals
		if (/^#!\/.*\b(?:ba|z|da|k|a)?sh\b/.test(line)) scores.bash += 5;
		if (/^(?:fi|done|esac)\s*$/.test(line)) scores.bash += 4;
		if (/^if\s+\[\[?\s+/.test(line)) scores.bash += 4;
		if (/^export\s+[A-Z_][A-Z0-9_]*=/.test(line)) scores.bash += 3;
		if (/\$\{[A-Za-z_]\w*[^}]*\}/.test(line) && !/\b(?:const|let|var|return)\b/.test(line)) {
			scores.bash += 2;
		}
		if (/^local\s+[A-Za-z_]\w*=/.test(line)) scores.bash += 3;

		// SQL signals
		if (/\b(?:SELECT\s+.+\s+FROM|INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM|CREATE\s+(?:OR\s+REPLACE\s+)?(?:TABLE|VIEW|INDEX)|ALTER\s+TABLE)\b/i.test(line)) {
			scores.sql += 4;
		}

		// JSON / YAML line counters
		if (/^(?:"[^"]+"\s*:\s*.+|\{|\}|\[|\]|"[^"]+",?)$/.test(line)) {
			jsonLikeLines++;
		}
		if (
			/^(?:-\s+)?[A-Za-z_][\w.-]*:\s*(?:\S.*)?$/.test(line) &&
			!endsSemi &&
			!/,\s*(?:\/\/.*|#.*)?$/.test(line) &&
			!/[{}]/.test(line)
		) {
			yamlLikeLines++;
		}
	}

	// Penalize Python if statements consistently end with semicolons.
	if (semicolonLines >= 2 && semicolonLines >= Math.ceil(lines.length * 0.5)) {
		scores.python = Math.max(0, scores.python - 4);
	}

	// Score JSON / YAML only when no imperative code language claimed the snippet.
	const maxCodeScore = Math.max(
		scores.python!,
		scores.typescript!,
		scores.javascript!,
		scores.cpp!,
		scores.rust!,
		scores.go!,
		scores.java!,
		scores.bash!,
		scores.sql!,
	);
	if (maxCodeScore < 3) {
		const hasJsonKey = lines.some((l) => /^"[^"]+"\s*:/.test(l));
		if (hasJsonKey && jsonLikeLines >= 2 && jsonLikeLines === lines.length) {
			scores.json = 4;
		} else if (yamlLikeLines >= 2 && yamlLikeLines === lines.length && semicolonLines === 0) {
			scores.yaml = 3;
		}
	}

	// Prefer TypeScript over JavaScript when scores tie only if TS-specific features weren't absent;
	// if JS and TS are tied (only shared JS constructs matched), prefer typescript since TS grammar
	// is a clean superset in highlight.js.
	const order = [
		"python",
		"typescript",
		"cpp",
		"rust",
		"go",
		"java",
		"bash",
		"sql",
		"json",
		"yaml",
		"javascript",
	] as const;

	let bestLang: string | undefined;
	let bestScore = 0;
	for (const lang of order) {
		const s = scores[lang] ?? 0;
		if (s > bestScore) {
			bestScore = s;
			bestLang = lang;
		}
	}

	return bestScore >= 3 ? bestLang : undefined;
}

function cleanDiffPath(rawPath: string): string | undefined {
	let path = rawPath.trim();
	// Strip optional timestamp after tab (unified diff `--- foo.ts\t2026-01-01 ...`).
	const tabIdx = path.indexOf("\t");
	if (tabIdx >= 0) path = path.slice(0, tabIdx).trim();
	path = path.replace(/^["']|["']$/g, "");
	if (!path || path === "/dev/null") return undefined;
	if (path.startsWith("a/") || path.startsWith("b/")) {
		path = path.slice(2);
	}
	return path || undefined;
}

// ============================================================================
// ANSI & theme palette helpers
// ============================================================================

function isEffectiveBgAnsi(ansi: string | undefined): ansi is string {
	return Boolean(ansi) && ansi !== "\x1b[49m" && ansi !== "\x1b[0m";
}

function parseAnsiRgb(ansi: string | undefined): Rgb | undefined {
	if (!ansi) return undefined;
	const match = /\x1b\[(?:38|48);2;(\d+);(\d+);(\d+)m/.exec(ansi);
	if (!match) return undefined;
	return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function rgbToBgAnsi([r, g, b]: Rgb): string {
	const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
	return `\x1b[48;2;${clamp(r)};${clamp(g)};${clamp(b)}m`;
}

function mixRgb(base: Rgb, accent: Rgb, ratio: number): Rgb {
	const t = Math.max(0, Math.min(1, ratio));
	return [
		base[0] * (1 - t) + accent[0] * t,
		base[1] * (1 - t) + accent[1] * t,
		base[2] * (1 - t) + accent[2] * t,
	];
}

function relativeLuminance([r, g, b]: Rgb): number {
	return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

function tryThemeFg(
	piTheme: DiffThemeLike | undefined,
	tokens: readonly string[],
	fallback: (text: string) => string,
): (text: string) => string {
	if (piTheme && typeof piTheme.fg === "function") {
		for (const token of tokens) {
			try {
				const probe = piTheme.fg(token, "x");
				if (probe && probe.includes("x")) {
					return (text: string) => piTheme.fg!(token, text);
				}
			} catch {
				// Try next fallback token.
			}
		}
	}
	return fallback;
}

function tryThemeBgAnsi(
	piTheme: DiffThemeLike | undefined,
	tokens: readonly string[],
): string {
	if (piTheme && typeof piTheme.getBgAnsi === "function") {
		for (const token of tokens) {
			try {
				const ansi = piTheme.getBgAnsi(token);
				if (isEffectiveBgAnsi(ansi)) return ansi;
			} catch {
				// Try next fallback token.
			}
		}
	}
	return "";
}

function tryThemeFgAnsi(
	piTheme: DiffThemeLike | undefined,
	tokens: readonly string[],
): string {
	if (piTheme && typeof piTheme.getFgAnsi === "function") {
		for (const token of tokens) {
			try {
				const ansi = piTheme.getFgAnsi(token);
				if (ansi && ansi !== "\x1b[39m" && ansi !== "\x1b[0m") return ansi;
			} catch {
				// Try next fallback token.
			}
		}
	}
	return "";
}

function detectDarkAppearance(piTheme?: DiffThemeLike, mdTheme?: MarkdownTheme): boolean {
	if (piTheme?.appearance === "dark") return true;
	if (piTheme?.appearance === "light") return false;
	const textAnsi = tryThemeFgAnsi(piTheme, ["text"]);
	const textRgb = parseAnsiRgb(textAnsi);
	if (textRgb) return relativeLuminance(textRgb) >= 0.45;
	if (mdTheme && typeof mdTheme.codeBlock === "function") {
		const probeRgb = parseAnsiRgb(mdTheme.codeBlock("x"));
		if (probeRgb) return relativeLuminance(probeRgb) >= 0.45;
	}
	return true;
}

export function resolveDiffPalette(
	piTheme?: DiffThemeLike,
	mdTheme?: MarkdownTheme,
	options: { preserveOuterBg?: boolean; outerBgAnsi?: string } = {},
): DiffPalette {
	const isDark = detectDarkAppearance(piTheme, mdTheme);
	const is16Color = piTheme?.getColorMode?.() === "16color";

	const fallbackCode = (t: string) =>
		typeof mdTheme?.codeBlock === "function" ? mdTheme.codeBlock(t) : t;
	const fallbackMuted = (t: string) =>
		typeof mdTheme?.quote === "function"
			? mdTheme.quote(t)
			: typeof mdTheme?.codeBlockBorder === "function"
				? mdTheme.codeBlockBorder(t)
				: t;
	const fallbackHeading = (t: string) =>
		typeof mdTheme?.heading === "function" ? mdTheme.heading(t) : t;

	const addFg = tryThemeFg(
		piTheme,
		["toolDiffAdded", "success"],
		isDark
			? (t) => `\x1b[38;2;55;179;74m${t}\x1b[39m`
			: (t) => `\x1b[38;2;0;90;22m${t}\x1b[39m`,
	);
	const removeFg = tryThemeFg(
		piTheme,
		["toolDiffRemoved", "error"],
		isDark
			? (t) => `\x1b[38;2;255;110;98m${t}\x1b[39m`
			: (t) => `\x1b[38;2;168;20;23m${t}\x1b[39m`,
	);
	const contextFg = tryThemeFg(piTheme, ["toolDiffContext", "muted"], fallbackMuted);
	const codeFg = tryThemeFg(piTheme, ["text"], fallbackCode);
	const hunkFg = tryThemeFg(piTheme, ["accent"], fallbackHeading);
	const mutedFg = tryThemeFg(piTheme, ["muted"], fallbackMuted);
	const dimFg = tryThemeFg(
		piTheme,
		["dim", "muted"],
		typeof mdTheme?.codeBlockBorder === "function"
			? (t) => mdTheme.codeBlockBorder(t)
			: fallbackMuted,
	);
	const bold =
		typeof piTheme?.bold === "function"
			? (t: string) => piTheme.bold!(t)
			: typeof mdTheme?.bold === "function"
				? (t: string) => mdTheme.bold(t)
				: (t: string) => `\x1b[1m${t}\x1b[22m`;
	const italic =
		typeof piTheme?.italic === "function"
			? (t: string) => piTheme.italic!(t)
			: typeof mdTheme?.italic === "function"
				? (t: string) => mdTheme.italic(t)
				: (t: string) => `\x1b[3m${t}\x1b[23m`;

	// Resolve outer background when inside an enclosing background (e.g. userMessageBg).
	const outerBgAnsi = options.preserveOuterBg
		? isEffectiveBgAnsi(options.outerBgAnsi)
			? options.outerBgAnsi
			: tryThemeBgAnsi(piTheme, ["userMessageBg", "customMessageBg"])
		: "";

	// Cannot safely use inner row backgrounds if preserveOuterBg is true without knowing how to restore outer bg.
	const canPaintRowBg = !is16Color && (!options.preserveOuterBg || Boolean(outerBgAnsi));

	let addRowBgAnsi = "";
	let removeRowBgAnsi = "";
	let hunkRowBgAnsi = "";
	let addEmphasisBgAnsi = "";
	let removeEmphasisBgAnsi = "";

	if (canPaintRowBg) {
		addRowBgAnsi = tryThemeBgAnsi(piTheme, ["toolSuccessBg"]);
		removeRowBgAnsi = tryThemeBgAnsi(piTheme, ["toolErrorBg"]);
		hunkRowBgAnsi = tryThemeBgAnsi(piTheme, ["toolPendingBg", "selectedBg"]);

		const addFgRgb =
			parseAnsiRgb(tryThemeFgAnsi(piTheme, ["toolDiffAdded", "success"])) ??
			(isDark ? [55, 179, 74] : [0, 90, 22]);
		const removeFgRgb =
			parseAnsiRgb(tryThemeFgAnsi(piTheme, ["toolDiffRemoved", "error"])) ??
			(isDark ? [255, 110, 98] : [168, 20, 23]);
		const canvasRgb: Rgb = isDark ? [16, 20, 28] : [255, 255, 255];

		// If the active theme leaves toolSuccessBg / toolErrorBg empty, synthesize a subtle theme-aligned tint.
		if (!addRowBgAnsi) {
			addRowBgAnsi = rgbToBgAnsi(mixRgb(canvasRgb, addFgRgb, isDark ? 0.16 : 0.14));
		}
		if (!removeRowBgAnsi) {
			removeRowBgAnsi = rgbToBgAnsi(mixRgb(canvasRgb, removeFgRgb, isDark ? 0.16 : 0.14));
		}
		if (!hunkRowBgAnsi) {
			const accentRgb =
				parseAnsiRgb(tryThemeFgAnsi(piTheme, ["accent"])) ??
				(isDark ? [79, 158, 255] : [0, 88, 173]);
			hunkRowBgAnsi = rgbToBgAnsi(mixRgb(canvasRgb, accentRgb, isDark ? 0.14 : 0.1));
		}

		// Derive subtle intra-line emphasis tints directly from the theme's row bg + diff fg.
		const addRowRgb = parseAnsiRgb(addRowBgAnsi);
		if (addRowRgb) {
			addEmphasisBgAnsi = rgbToBgAnsi(mixRgb(addRowRgb, addFgRgb, 0.25));
		}
		const removeRowRgb = parseAnsiRgb(removeRowBgAnsi);
		if (removeRowRgb) {
			removeEmphasisBgAnsi = rgbToBgAnsi(mixRgb(removeRowRgb, removeFgRgb, 0.25));
		}
	}

	return {
		addRowBgAnsi,
		removeRowBgAnsi,
		hunkRowBgAnsi,
		addEmphasisBgAnsi,
		removeEmphasisBgAnsi,
		outerBgAnsi,
		addFg,
		removeFg,
		contextFg,
		codeFg,
		hunkFg,
		mutedFg,
		dimFg,
		bold,
		italic,
	};
}

function sgrResetsBackground(rawParams: string): boolean {
	if (rawParams === "" || rawParams === "0") return true;
	const parts = rawParams.split(";");
	let i = 0;
	while (i < parts.length) {
		const code = Number.parseInt(parts[i] || "0", 10);
		if (code === 0 || code === 49) return true;
		if (code === 38 || code === 48) {
			const mode = parts[i + 1];
			if (mode === "5") {
				i += 3;
				continue;
			}
			if (mode === "2") {
				i += 5;
				continue;
			}
		}
		i++;
	}
	return false;
}

function keepBackgroundAcrossResets(text: string, rowBg: string): string {
	if (!text || !rowBg) return text;
	return text.replace(ANSI_SGR_RE, (seq, rawParams: string) =>
		sgrResetsBackground(rawParams) ? `${seq}${rowBg}` : seq,
	);
}

/**
 * Overlay intra-line emphasis background onto visible character ranges of an ANSI-styled string,
 * preserving existing syntax foreground codes and restoring `rowBg` outside emphasis spans.
 */
function applyEmphasisSpans(
	ansiText: string,
	spans: readonly DiffSpan[],
	emphasisBg: string,
	rowBg: string,
): string {
	if (!ansiText || spans.length === 0 || !emphasisBg) return ansiText;

	let out = "";
	let visIdx = 0;
	let spanIdx = 0;
	let inSpan = false;
	let i = 0;

	while (i < ansiText.length) {
		if (ansiText.charCodeAt(i) === 0x1b && ansiText[i + 1] === "[") {
			const endM = ansiText.indexOf("m", i + 2);
			if (endM !== -1) {
				const seq = ansiText.slice(i, endM + 1);
				const rawParams = ansiText.slice(i + 2, endM);
				out += seq;
				if (sgrResetsBackground(rawParams)) {
					out += inSpan ? emphasisBg : rowBg;
				}
				i = endM + 1;
				continue;
			}
		}

		while (spanIdx < spans.length && visIdx >= spans[spanIdx]!.end) {
			if (inSpan) {
				out += rowBg || "\x1b[49m";
				inSpan = false;
			}
			spanIdx++;
		}

		const curSpan = spans[spanIdx];
		if (!inSpan && curSpan && visIdx >= curSpan.start && visIdx < curSpan.end) {
			out += emphasisBg;
			inSpan = true;
		}

		out += ansiText[i]!;
		visIdx++;
		i++;
	}

	if (inSpan) {
		out += rowBg || "\x1b[49m";
	}

	return out;
}

// ============================================================================
// Diff parser
// ============================================================================

function replaceTabs(text: string): string {
	return text.replace(/\t/g, "   ");
}

function isFileMetaLine(line: string): boolean {
	for (const prefix of FILE_META_PREFIXES) {
		if (line.startsWith(prefix)) return true;
	}
	return false;
}

const ELLIPSIS_LINE_RE = /^\s*(?:\.{3}|…)\s*$/;
const NUM_SIGN_RE = /^(\s*(?:([RL])\s+)?(\d+)(?: |\s*[│|]\s*))([+-])(.*)$/;
const PLACEHOLDER_SIGN_RE = /^(\s*(?:[RL]\s+)?-\s+(?:[│|]\s*)?)([+-])(.*)$/;
const NUM_CTX_RE = /^(\s*(?:([RL])\s+)?(\d+))(?:( |\s*[│|]\s*)(.*))?$/;
const ALIGNED_PREFIX_RE = /^\s*(?:([RL])\s+)?(?:(\d+)|-)?\s*(?:[│|]\s*)?$/;

const DUAL_BLANK_SIGN_RE = /^\s+(?:[│|]\s*)?([+-])(.*)$/;

const SIGN_NUM_CHANGE_RE = /^([+-])(\s*)(\d+)(?: (.*)|)$/;
const SIGN_NUM_CTX_RE = /^ (\s*)(\d+)(?: (.*)|)$/;

function stripUniformSeparatorSpace(lines: ParsedDiffLine[]): void {
	let hasNonEmpty = false;
	let hasSingleSpaceCode = false;
	for (const line of lines) {
		if (line.kind !== "add" && line.kind !== "remove" && line.kind !== "context") continue;
		if (line.content.length === 0) continue;
		hasNonEmpty = true;
		if (!line.content.startsWith(" ")) return;
		if (line.content.length >= 2 && line.content[1] !== " ") {
			hasSingleSpaceCode = true;
		}
	}
	if (!hasNonEmpty || !hasSingleSpaceCode) return;
	for (const line of lines) {
		if (
			(line.kind === "add" || line.kind === "remove" || line.kind === "context") &&
			line.content.startsWith(" ")
		) {
			line.content = line.content.slice(1);
		}
	}
}

function tryParseSingleNumberedBody(
	bodyRawLines: readonly string[],
	fileIndex: number,
): {
	lines: ParsedDiffLine[];
	maxOldLine: number;
	maxNewLine: number;
	addedCount: number;
	removedCount: number;
} | undefined {
	// Pass 1: find dominant sign column from explicit numbered or placeholder-numbered `+`/`-` lines.
	const signCols = new Map<number, number>();
	let maxSignCol = -1;
	for (const raw of bodyRawLines) {
		const m = NUM_SIGN_RE.exec(raw) ?? PLACEHOLDER_SIGN_RE.exec(raw);
		if (!m) continue;
		const col = m[1]!.length;
		signCols.set(col, (signCols.get(col) ?? 0) + 1);
		if (col > maxSignCol) maxSignCol = col;
	}

	let dominantSignCol = maxSignCol;
	if (signCols.size > 0) {
		let bestCount = -1;
		for (const [col, count] of signCols) {
			if (count > bestCount || (count === bestCount && col > dominantSignCol)) {
				bestCount = count;
				dominantSignCol = col;
			}
		}
	} else {
		// No numbered/placeholder sign matched directly; infer signCol from numbered context lines
		// in case all `+`/`-` lines have blank line numbers (e.g. `      - old_code`).
		for (const raw of bodyRawLines) {
			const cm = NUM_CTX_RE.exec(raw);
			if (cm && cm[4] !== undefined) {
				const col = cm[1]!.length + cm[4].length;
				if (col > dominantSignCol) dominantSignCol = col;
			}
		}
	}

	if (dominantSignCol < 1) return undefined;

	const parsed: ParsedDiffLine[] = [];
	let explicitSignLines = 0;
	let numberedLines = 0;
	let maxOldLine = 0;
	let maxNewLine = 0;
	let addedCount = 0;
	let removedCount = 0;

	for (const raw of bodyRawLines) {
		if (raw.trim().length === 0) {
			parsed.push({ kind: "context", raw, content: "", fileIndex });
			continue;
		}
		if (ELLIPSIS_LINE_RE.test(raw)) {
			const trimmed = raw.trim();
			parsed.push({
				kind: "hunk",
				raw,
				content: trimmed,
				hunkRange: trimmed,
				hunkContext: "",
				fileIndex,
			});
			continue;
		}

		// 1. Direct numbered `+`/`-` line (`320 + code`, `R 123 + code`, `320 │ + code`).
		const numSign = NUM_SIGN_RE.exec(raw);
		if (numSign) {
			const num = Number.parseInt(numSign[3]!, 10);
			const sign = numSign[4]!;
			const content = replaceTabs(numSign[5]!);
			explicitSignLines++;
			numberedLines++;
			if (sign === "+") {
				addedCount++;
				if (num > maxNewLine) maxNewLine = num;
				parsed.push({ kind: "add", raw, content, newLine: num, fileIndex });
			} else {
				removedCount++;
				if (num > maxOldLine) maxOldLine = num;
				parsed.push({ kind: "remove", raw, content, oldLine: num, fileIndex });
			}
			continue;
		}

		// 2. Column-aligned `+`/`-` line (handles left-aligned `99  + foo`, placeholder `   -  - old`,
		//    or blank-number `      - old` aligned to the block's sign column).
		if (
			raw.length > dominantSignCol &&
			(raw[dominantSignCol] === "+" || raw[dominantSignCol] === "-")
		) {
			const prefix = raw.slice(0, dominantSignCol);
			const aligned = ALIGNED_PREFIX_RE.exec(prefix);
			if (aligned) {
				const num = aligned[2] !== undefined ? Number.parseInt(aligned[2], 10) : undefined;
				const sign = raw[dominantSignCol]!;
				const content = replaceTabs(raw.slice(dominantSignCol + 1));
				explicitSignLines++;
				if (num !== undefined) numberedLines++;
				if (sign === "+") {
					addedCount++;
					if (num !== undefined && num > maxNewLine) maxNewLine = num;
					parsed.push({ kind: "add", raw, content, newLine: num, fileIndex });
				} else {
					removedCount++;
					if (num !== undefined && num > maxOldLine) maxOldLine = num;
					parsed.push({ kind: "remove", raw, content, oldLine: num, fileIndex });
				}
				continue;
			}
		}

		// 3. Placeholder `-` before `+`/`-` even if its column differs slightly from dominantSignCol.
		const placeholderSign = PLACEHOLDER_SIGN_RE.exec(raw);
		if (placeholderSign) {
			const sign = placeholderSign[2]!;
			const content = replaceTabs(placeholderSign[3]!);
			explicitSignLines++;
			if (sign === "+") {
				addedCount++;
				parsed.push({ kind: "add", raw, content, fileIndex });
			} else {
				removedCount++;
				parsed.push({ kind: "remove", raw, content, fileIndex });
			}
			continue;
		}

		// 4. Numbered context line (`319   if ...`, `R 122   expert = ...`, `319 │   if ...`, or bare `319`).
		const ctxMatch = NUM_CTX_RE.exec(raw);
		if (ctxMatch) {
			const num = Number.parseInt(ctxMatch[3]!, 10);
			numberedLines++;
			if (num > maxOldLine) maxOldLine = num;
			if (num > maxNewLine) maxNewLine = num;

			const prefixLen = ctxMatch[1]!.length + (ctxMatch[4]?.length ?? 0);
			let contentRaw: string;
			if (ctxMatch[4] === undefined) {
				contentRaw = "";
			} else if (raw.length > dominantSignCol && prefixLen <= dominantSignCol) {
				// Slice right after the blank sign column to preserve exact relative indentation.
				const atSign = raw.slice(dominantSignCol);
				contentRaw = atSign.startsWith(" ") ? atSign.slice(1) : atSign;
			} else {
				const rest = ctxMatch[5] ?? "";
				contentRaw = rest.startsWith(" ") ? rest.slice(1) : rest;
			}

			parsed.push({
				kind: "context",
				raw,
				content: replaceTabs(contentRaw),
				oldLine: num,
				newLine: num,
				fileIndex,
			});
			continue;
		}

		// Unrecognized line: not a clean single-column numbered diff.
		return undefined;
	}

	if (explicitSignLines < 1 || numberedLines < 1) return undefined;

	stripUniformSeparatorSpace(parsed);
	return { lines: parsed, maxOldLine, maxNewLine, addedCount, removedCount };
}

function tryParseDualNumberedBody(
	bodyRawLines: readonly string[],
	fileIndex: number,
): {
	lines: ParsedDiffLine[];
	maxOldLine: number;
	maxNewLine: number;
	addedCount: number;
	removedCount: number;
} | undefined {
	const parsed: ParsedDiffLine[] = [];
	let dualCtxCount = 0;
	let changeCount = 0;
	let pipeCount = 0;
	let dualGapSignal = false;
	let maxOldLine = 0;
	let maxNewLine = 0;
	let addedCount = 0;
	let removedCount = 0;

	for (const raw of bodyRawLines) {
		if (raw.trim().length === 0) {
			parsed.push({ kind: "context", raw, content: "", fileIndex });
			continue;
		}
		if (ELLIPSIS_LINE_RE.test(raw)) {
			const trimmed = raw.trim();
			parsed.push({
				kind: "hunk",
				raw,
				content: trimmed,
				hunkRange: trimmed,
				hunkContext: "",
				fileIndex,
			});
			continue;
		}

		const ctx = /^(\s*)(\d+)(\s+)(\d+)( |\s*[│|]\s*)(.*)$/.exec(raw);
		if (ctx) {
			const oldNum = Number.parseInt(ctx[2]!, 10);
			const newNum = Number.parseInt(ctx[4]!, 10);
			const sep = ctx[5]!;
			const hasPipe = sep.includes("│") || sep.includes("|");
			if (!hasPipe && ctx[3]!.length > 4) return undefined;
			if (hasPipe) pipeCount++;
			dualCtxCount++;
			if (oldNum > maxOldLine) maxOldLine = oldNum;
			if (newNum > maxNewLine) maxNewLine = newNum;
			let rest = ctx[6]!;
			// Dual context lines often have a blank sign column (`  code` after `│ `).
			if (rest.startsWith(" ")) rest = rest.slice(1);
			parsed.push({
				kind: "context",
				raw,
				content: replaceTabs(rest),
				oldLine: oldNum,
				newLine: newNum,
				fileIndex,
			});
			continue;
		}

		const sig = /^(\s*)(\d+)(\s+(?:[│|]\s*)?)([+-])(.*)$/.exec(raw);
		if (sig) {
			const num = Number.parseInt(sig[2]!, 10);
			const sep = sig[3]!;
			const sign = sig[4]!;
			const content = replaceTabs(sig[5]!);
			const hasPipe = sep.includes("│") || sep.includes("|");
			if (hasPipe) pipeCount++;
			if (hasPipe || sep.length >= 2 || sig[1]!.length >= 3) dualGapSignal = true;
			changeCount++;
			if (sign === "+") {
				addedCount++;
				if (num > maxNewLine) maxNewLine = num;
				parsed.push({ kind: "add", raw, content, newLine: num, fileIndex });
			} else {
				removedCount++;
				if (num > maxOldLine) maxOldLine = num;
				parsed.push({ kind: "remove", raw, content, oldLine: num, fileIndex });
			}
			continue;
		}

		const blankSig = DUAL_BLANK_SIGN_RE.exec(raw);
		if (blankSig) {
			const sign = blankSig[1]!;
			const content = replaceTabs(blankSig[2]!);
			dualGapSignal = true;
			changeCount++;
			if (sign === "+") {
				addedCount++;
				parsed.push({ kind: "add", raw, content, fileIndex });
			} else {
				removedCount++;
				parsed.push({ kind: "remove", raw, content, fileIndex });
			}
			continue;
		}

		return undefined;
	}

	if (dualCtxCount < 1 || changeCount < 1) return undefined;
	if (pipeCount === 0 && !dualGapSignal) return undefined;

	stripUniformSeparatorSpace(parsed);
	return { lines: parsed, maxOldLine, maxNewLine, addedCount, removedCount };
}

function tryParseSignBeforeNumberBody(
	bodyRawLines: readonly string[],
	fileIndex: number,
): {
	lines: ParsedDiffLine[];
	maxOldLine: number;
	maxNewLine: number;
	addedCount: number;
	removedCount: number;
} | undefined {
	const parsed: ParsedDiffLine[] = [];
	let changeCount = 0;
	let numberedCount = 0;
	let maxOldLine = 0;
	let maxNewLine = 0;
	let addedCount = 0;
	let removedCount = 0;
	let prevOld = 0;
	let prevNew = 0;
	let numEndCol: number | undefined;

	for (const raw of bodyRawLines) {
		if (raw.trim().length === 0) {
			parsed.push({ kind: "context", raw, content: "", fileIndex });
			continue;
		}
		if (ELLIPSIS_LINE_RE.test(raw)) {
			const trimmed = raw.trim();
			parsed.push({
				kind: "hunk",
				raw,
				content: trimmed,
				hunkRange: trimmed,
				hunkContext: "",
				fileIndex,
			});
			continue;
		}

		const chg = SIGN_NUM_CHANGE_RE.exec(raw);
		if (chg) {
			const sign = chg[1]!;
			const padWs = chg[2]!;
			const digits = chg[3]!;
			const num = Number.parseInt(digits, 10);
			if (num <= 0) return undefined;
			const endCol = 1 + padWs.length + digits.length;
			if (padWs.length > 0) {
				// Spaced sign-before-number (`-  9 foo` / `- 10 bar`) must keep a consistent number end column.
				if (numEndCol !== undefined && endCol !== numEndCol) return undefined;
			}
			numEndCol = numEndCol ?? endCol;

			const content = replaceTabs(chg[4] ?? "");
			changeCount++;
			numberedCount++;
			if (sign === "+") {
				if (num < prevNew) return undefined;
				prevNew = num;
				addedCount++;
				if (num > maxNewLine) maxNewLine = num;
				parsed.push({ kind: "add", raw, content, newLine: num, fileIndex });
			} else {
				if (num < prevOld) return undefined;
				prevOld = num;
				removedCount++;
				if (num > maxOldLine) maxOldLine = num;
				parsed.push({ kind: "remove", raw, content, oldLine: num, fileIndex });
			}
			continue;
		}

		const ctx = SIGN_NUM_CTX_RE.exec(raw);
		if (ctx) {
			const padWs = ctx[1]!;
			const digits = ctx[2]!;
			const num = Number.parseInt(digits, 10);
			if (num <= 0) return undefined;
			const endCol = 1 + padWs.length + digits.length;
			if (padWs.length > 0 && numEndCol !== undefined && endCol !== numEndCol) return undefined;
			numEndCol = numEndCol ?? endCol;

			if (num < prevOld && num < prevNew) return undefined;
			prevOld = Math.max(prevOld, num);
			prevNew = Math.max(prevNew, num);
			numberedCount++;
			if (num > maxOldLine) maxOldLine = num;
			if (num > maxNewLine) maxNewLine = num;
			parsed.push({
				kind: "context",
				raw,
				content: replaceTabs(ctx[3] ?? ""),
				oldLine: num,
				newLine: num,
				fileIndex,
			});
			continue;
		}

		return undefined;
	}

	if (changeCount < 1 || numberedCount < 2) return undefined;
	return { lines: parsed, maxOldLine, maxNewLine, addedCount, removedCount };
}

function tryParseNumberedDiff(
	rawLines: readonly string[],
	defaultLang?: string,
): ParsedDiff | undefined {
	// Standard unified diffs with `@@ ... @@` hunks are handled by the main parser.
	for (const raw of rawLines) {
		if (HUNK_RE.test(raw) || COMBINED_HUNK_RE.test(raw)) return undefined;
	}

	// Peel optional leading file header lines (`diff --git`, `--- `, `+++ `, `index ...`).
	const files: ParsedDiffFile[] = [];
	const headerLines: ParsedDiffLine[] = [];
	let bodyStart = 0;

	const ensureHeaderFile = (path?: string): number => {
		if (files.length === 0) {
			files.push({ path, lang: detectLanguageFromPath(path) ?? defaultLang });
			return 0;
		}
		if (path) {
			files[0]!.path = path;
			files[0]!.lang = detectLanguageFromPath(path) ?? files[0]!.lang ?? defaultLang;
		}
		return 0;
	};

	while (bodyStart < rawLines.length) {
		const raw = rawLines[bodyStart]!;
		const next = bodyStart + 1 < rawLines.length ? rawLines[bodyStart + 1]! : undefined;
		if (raw.startsWith("diff --git ")) {
			const gitMatch =
				/^diff --git\s+(?:"?a\/([^"\s]+)"?|a\/(.+?))\s+(?:"?b\/([^"\s]+)"?|b\/(.+))$/.exec(raw);
			const path = cleanDiffPath(
				gitMatch?.[3] ?? gitMatch?.[4] ?? gitMatch?.[1] ?? gitMatch?.[2] ?? "",
			);
			const fi = ensureHeaderFile(path);
			headerLines.push({ kind: "file-header", raw, content: raw, fileIndex: fi });
			bodyStart++;
			continue;
		}
		if (
			raw.startsWith("--- ") &&
			((next !== undefined && next.startsWith("+++ ")) || /^--- (?:a\/|\/dev\/null)/.test(raw))
		) {
			const path = cleanDiffPath(raw.slice(4));
			const fi = ensureHeaderFile(path);
			headerLines.push({
				kind: "file-header",
				raw,
				content: raw.slice(4),
				fileIndex: fi,
				headerMarker: "---",
			});
			bodyStart++;
			continue;
		}
		if (raw.startsWith("+++ ") && headerLines.length > 0) {
			const path = cleanDiffPath(raw.slice(4));
			const fi = ensureHeaderFile(path);
			headerLines.push({
				kind: "file-header",
				raw,
				content: raw.slice(4),
				fileIndex: fi,
				headerMarker: "+++",
			});
			bodyStart++;
			continue;
		}
		if (isFileMetaLine(raw)) {
			const fi = ensureHeaderFile();
			headerLines.push({ kind: "file-header", raw, content: raw, fileIndex: fi });
			bodyStart++;
			continue;
		}
		break;
	}

	const bodyRawLines = rawLines.slice(bodyStart);
	if (bodyRawLines.length === 0) return undefined;

	const fileIndex = ensureHeaderFile();

	const dual = tryParseDualNumberedBody(bodyRawLines, fileIndex);
	if (dual) {
		return {
			lines: [...headerLines, ...dual.lines],
			files,
			hasLineNumbers: true,
			lineNumberMode: "dual",
			maxOldLine: dual.maxOldLine,
			maxNewLine: dual.maxNewLine,
			addedCount: dual.addedCount,
			removedCount: dual.removedCount,
		};
	}

	const single = tryParseSingleNumberedBody(bodyRawLines, fileIndex);
	if (single) {
		return {
			lines: [...headerLines, ...single.lines],
			files,
			hasLineNumbers: true,
			lineNumberMode: "single",
			maxOldLine: single.maxOldLine,
			maxNewLine: single.maxNewLine,
			addedCount: single.addedCount,
			removedCount: single.removedCount,
		};
	}

	const signBeforeNum = tryParseSignBeforeNumberBody(bodyRawLines, fileIndex);
	if (signBeforeNum) {
		return {
			lines: [...headerLines, ...signBeforeNum.lines],
			files,
			hasLineNumbers: true,
			lineNumberMode: "single",
			maxOldLine: signBeforeNum.maxOldLine,
			maxNewLine: signBeforeNum.maxNewLine,
			addedCount: signBeforeNum.addedCount,
			removedCount: signBeforeNum.removedCount,
		};
	}

	return undefined;
}

const IMPLICIT_DIFF_EXCLUDED_LANGS = new Set([
	"markdown",
	"md",
	"mdx",
	"mermaid",
	"math",
	"latex",
	"tex",
	"katex",
	"suggestion",
]);

const PLAIN_FENCE_LANGS = new Set(["text", "plaintext", "txt", "plain", "raw", "log", "output", "console"]);

const IMPLICIT_STATEMENT_RE =
	/[=:;{}()]|\b(?:if|else|elif|for|while|def|class|return|raise|import|from|const|let|var|func|fn|pub|struct|typedef|namespace)\b/;

/**
 * Strictly detect unambiguous unified diffs (`diff --git` / `@@ -a +b @@`) or pre-numbered PR diffs
 * (e.g. `419 +   if ...`, `R 122   ...`) even when fenced under a code language (like ```python) or
 * bare ``` fence. Returns `{ langHint }` when matched, or `undefined` to leave normal code untouched.
 */
export function detectImplicitDiff(
	code: string,
	lang: string | undefined,
): { langHint?: string } | undefined {
	if (!code || isDiffLang(lang)) return undefined;
	const label = languageLabel(lang).toLowerCase();
	if (label && IMPLICIT_DIFF_EXCLUDED_LANGS.has(label)) return undefined;

	const langHint = label && !PLAIN_FENCE_LANGS.has(label) ? normalizeLangHint(label) : undefined;
	const rawLines = code.replace(/\r\n/g, "\n").split("\n");

	// 1. Unambiguous unified diff (`diff --git ...` or `@@ -old +new @@` hunk header + change lines).
	let hasGitDiffHeader = false;
	let hasUnifiedHunk = false;
	for (const raw of rawLines) {
		if (raw.startsWith("diff --git ")) {
			hasGitDiffHeader = true;
			break;
		}
		if (HUNK_RE.test(raw)) {
			hasUnifiedHunk = true;
			break;
		}
	}
	if (hasGitDiffHeader || hasUnifiedHunk) {
		const parsed = parseDiff(code, langHint);
		if (parsed.addedCount + parsed.removedCount >= 1) {
			return { langHint };
		}
	}

	// 2. Unambiguous pre-numbered PR diff (e.g. ```python containing `419 +   if ...`).
	const numbered = tryParseNumberedDiff(rawLines, langHint);
	if (!numbered || numbered.addedCount + numbered.removedCount < 1) return undefined;

	// Verify line numbers are strictly monotonic on both old/new tracks (no backwards jumps).
	let prevOld = 0;
	let prevNew = 0;
	const distinctNums = new Set<number>();
	let hasNumberedContext = false;
	let hasIndentedChange = false;
	let hasStatementChange = false;

	for (const line of numbered.lines) {
		if (line.oldLine !== undefined) {
			if (line.oldLine < prevOld) return undefined;
			prevOld = line.oldLine;
			distinctNums.add(line.oldLine);
		}
		if (line.newLine !== undefined) {
			if (line.newLine < prevNew) return undefined;
			prevNew = line.newLine;
			distinctNums.add(line.newLine);
		}
		if (line.kind === "context" && (line.oldLine !== undefined || line.newLine !== undefined)) {
			hasNumberedContext = true;
		}
		if (line.kind === "add" || line.kind === "remove") {
			if (line.content.startsWith("  ") || /[+-]\s{2,}\S/.test(line.raw)) {
				hasIndentedChange = true;
			}
			if (IMPLICIT_STATEMENT_RE.test(line.content)) {
				hasStatementChange = true;
			}
		}
	}

	const hasSameLineReplace =
		numbered.addedCount >= 1 && numbered.removedCount >= 1 && distinctNums.size >= 1;
	if (distinctNums.size < 2 && !hasSameLineReplace) return undefined;

	// Structural non-arithmetic guard so math lines like `1 + 2\n2 + 3` never false-trigger.
	const hasStrongGutter =
		numbered.lineNumberMode === "dual" ||
		rawLines.some(
			(r) => /^\s*[RL]\s+\d+/.test(r) || /[│|]/.test(r) || /^[+-]\s*\d+(?:\s|$)/.test(r),
		);
	const hasBothAddAndRemove = numbered.addedCount > 0 && numbered.removedCount > 0;
	const hasMultiLineCodeBlock = distinctNums.size >= 3 && hasStatementChange;

	if (
		!hasStrongGutter &&
		!hasNumberedContext &&
		!hasBothAddAndRemove &&
		!hasIndentedChange &&
		!hasMultiLineCodeBlock
	) {
		return undefined;
	}

	return { langHint };
}

function resolveMissingFileLanguages(parsed: ParsedDiff, contextLangHint?: string): ParsedDiff {
	for (let fi = 0; fi < parsed.files.length; fi++) {
		const file = parsed.files[fi]!;
		if (file.lang) continue;
		const codeLines: string[] = [];
		for (const line of parsed.lines) {
			if (line.fileIndex !== fi) continue;
			if (line.kind === "add" || line.kind === "remove" || line.kind === "context") {
				codeLines.push(line.content);
			}
		}
		const inferred = inferLanguageFromCode(codeLines);
		if (inferred) {
			file.lang = inferred;
		} else if (contextLangHint) {
			file.lang = contextLangHint;
		}
	}
	return parsed;
}

export function parseDiff(code: string, langHint?: string, contextLangHint?: string): ParsedDiff {
	const rawLines = code.replace(/\r\n/g, "\n").split("\n");
	const defaultLang = normalizeLangHint(langHint);
	const fallbackContextLang = normalizeLangHint(contextLangHint);

	const numbered = tryParseNumberedDiff(rawLines, defaultLang);
	if (numbered) return resolveMissingFileLanguages(numbered, fallbackContextLang);

	const files: ParsedDiffFile[] = [];
	const lines: ParsedDiffLine[] = [];

	let currentFileIndex = -1;
	const ensureFile = (path?: string): number => {
		if (currentFileIndex < 0) {
			currentFileIndex = 0;
			files.push({
				path,
				lang: detectLanguageFromPath(path) ?? defaultLang,
			});
			return currentFileIndex;
		}
		if (path) {
			const cur = files[currentFileIndex]!;
			if (!cur.path) {
				cur.path = path;
				cur.lang = detectLanguageFromPath(path) ?? cur.lang ?? defaultLang;
			} else if (cur.path !== path) {
				// Update path (e.g. rename: `--- a/old` then `+++ b/new` -> prefer new path).
				cur.path = path;
				cur.lang = detectLanguageFromPath(path) ?? cur.lang ?? defaultLang;
			}
		}
		return currentFileIndex;
	};

	const startNewFile = (path?: string): number => {
		currentFileIndex = files.length;
		files.push({
			path,
			lang: detectLanguageFromPath(path) ?? defaultLang,
		});
		return currentFileIndex;
	};

	let inHunk = false;
	let remainingOld = 0;
	let remainingNew = 0;
	let oldLine = 0;
	let newLine = 0;
	let hasLineNumbers = false;
	let maxOldLine = 0;
	let maxNewLine = 0;
	let addedCount = 0;
	let removedCount = 0;
	let prevWasMinusFileHeader = false;
	let prevWasFileHeader = false;

	for (let i = 0; i < rawLines.length; i++) {
		const raw = rawLines[i]!;
		const next = i + 1 < rawLines.length ? rawLines[i + 1]! : undefined;
		const hunkExhausted = inHunk && remainingOld <= 0 && remainingNew <= 0;

		// `diff --git a/... b/...` starts a new file section.
		if (raw.startsWith("diff --git ")) {
			const gitMatch = /^diff --git\s+(?:"?a\/([^"\s]+)"?|a\/(.+?))\s+(?:"?b\/([^"\s]+)"?|b\/(.+))$/.exec(
				raw,
			);
			const path = cleanDiffPath(gitMatch?.[3] ?? gitMatch?.[4] ?? gitMatch?.[1] ?? gitMatch?.[2] ?? "");
			const fi = startNewFile(path);
			lines.push({ kind: "file-header", raw, content: raw, fileIndex: fi });
			inHunk = false;
			remainingOld = 0;
			remainingNew = 0;
			prevWasMinusFileHeader = false;
			prevWasFileHeader = true;
			continue;
		}

		// `--- <file>` file header
		const isMinusHeader =
			raw.startsWith("--- ") &&
			((next !== undefined &&
				next.startsWith("+++ ") &&
				(!inHunk || hunkExhausted || /^--- (?:a\/|\/dev\/null)/.test(raw))) ||
				(!inHunk && /^--- (?:a\/|\/dev\/null)/.test(raw)));
		if (isMinusHeader) {
			const path = cleanDiffPath(raw.slice(4));
			const fi = prevWasFileHeader && currentFileIndex >= 0 ? ensureFile(path) : startNewFile(path);
			lines.push({
				kind: "file-header",
				raw,
				content: raw.slice(4),
				fileIndex: fi,
				headerMarker: "---",
			});
			inHunk = false;
			remainingOld = 0;
			remainingNew = 0;
			prevWasMinusFileHeader = true;
			prevWasFileHeader = true;
			continue;
		}

		// `+++ <file>` file header
		const isPlusHeader =
			raw.startsWith("+++ ") &&
			(prevWasMinusFileHeader || (!inHunk && /^\+\+\+ (?:b\/|\/dev\/null)/.test(raw)));
		if (isPlusHeader) {
			const path = cleanDiffPath(raw.slice(4));
			const fi = ensureFile(path);
			lines.push({
				kind: "file-header",
				raw,
				content: raw.slice(4),
				fileIndex: fi,
				headerMarker: "+++",
			});
			prevWasMinusFileHeader = false;
			prevWasFileHeader = true;
			continue;
		}

		prevWasMinusFileHeader = false;

		// Git extended header metadata (`index ...`, `new file mode ...`, `Binary files ...`, etc.).
		if ((!inHunk || prevWasFileHeader || hunkExhausted) && isFileMetaLine(raw)) {
			const fi = ensureFile();
			lines.push({ kind: "file-header", raw, content: raw, fileIndex: fi });
			prevWasFileHeader = true;
			continue;
		}

		// Standard unified hunk header `@@ -oldStart,oldCount +newStart,newCount @@ context`
		const hunkMatch = HUNK_RE.exec(raw);
		if (hunkMatch) {
			const fi = ensureFile();
			oldLine = Number.parseInt(hunkMatch[2]!, 10);
			remainingOld = hunkMatch[3] !== undefined ? Number.parseInt(hunkMatch[3], 10) : 1;
			newLine = Number.parseInt(hunkMatch[4]!, 10);
			remainingNew = hunkMatch[5] !== undefined ? Number.parseInt(hunkMatch[5], 10) : 1;
			inHunk = true;
			hasLineNumbers = true;
			prevWasFileHeader = false;
			lines.push({
				kind: "hunk",
				raw,
				content: raw,
				fileIndex: fi,
				hunkRange: hunkMatch[1]!,
				hunkContext: hunkMatch[6] || "",
			});
			continue;
		}

		// Combined diff hunk header `@@@ ... @@@`
		const combinedMatch = COMBINED_HUNK_RE.exec(raw);
		if (combinedMatch) {
			const fi = ensureFile();
			inHunk = true;
			prevWasFileHeader = false;
			lines.push({
				kind: "hunk",
				raw,
				content: raw,
				fileIndex: fi,
				hunkRange: combinedMatch[1]!,
				hunkContext: combinedMatch[2] || "",
			});
			continue;
		}

		// `\ No newline at end of file`
		if (raw.startsWith("\\ No newline")) {
			const fi = ensureFile();
			lines.push({ kind: "no-newline", raw, content: raw, fileIndex: fi });
			prevWasFileHeader = false;
			continue;
		}

		const fi = ensureFile();
		prevWasFileHeader = false;

		if (raw.startsWith("+")) {
			addedCount++;
			const lineEntry: ParsedDiffLine = {
				kind: "add",
				raw,
				content: replaceTabs(raw.slice(1)),
				fileIndex: fi,
			};
			if (inHunk && newLine > 0) {
				lineEntry.newLine = newLine;
				if (newLine > maxNewLine) maxNewLine = newLine;
				newLine++;
				if (remainingNew > 0) remainingNew--;
			}
			lines.push(lineEntry);
			continue;
		}

		if (raw.startsWith("-")) {
			removedCount++;
			const lineEntry: ParsedDiffLine = {
				kind: "remove",
				raw,
				content: replaceTabs(raw.slice(1)),
				fileIndex: fi,
			};
			if (inHunk && oldLine > 0) {
				lineEntry.oldLine = oldLine;
				if (oldLine > maxOldLine) maxOldLine = oldLine;
				oldLine++;
				if (remainingOld > 0) remainingOld--;
			}
			lines.push(lineEntry);
			continue;
		}

		// Context / unchanged line.
		const lineEntry: ParsedDiffLine = {
			kind: "context",
			raw,
			content: replaceTabs(raw),
			fileIndex: fi,
		};
		if (inHunk && oldLine > 0 && newLine > 0) {
			lineEntry.oldLine = oldLine;
			lineEntry.newLine = newLine;
			if (oldLine > maxOldLine) maxOldLine = oldLine;
			if (newLine > maxNewLine) maxNewLine = newLine;
			oldLine++;
			newLine++;
			if (remainingOld > 0) remainingOld--;
			if (remainingNew > 0) remainingNew--;
		}
		lines.push(lineEntry);
	}

	// Standard unified diffs prefix context lines with a single leading space.
	// Informal snippet diffs may omit that leading space; only strip the leading space when all
	// non-empty context lines in a file consistently carry it (or inside unified hunks).
	const stripContextSpace = hasLineNumbers || allNonEmptyContextStartWithSpace(lines);
	if (stripContextSpace) {
		for (const line of lines) {
			if (line.kind === "context" && line.raw.startsWith(" ")) {
				line.content = replaceTabs(line.raw.slice(1));
			}
		}
	}

	return resolveMissingFileLanguages(
		{
			lines,
			files,
			hasLineNumbers,
			lineNumberMode: hasLineNumbers ? "dual" : "none",
			maxOldLine,
			maxNewLine,
			addedCount,
			removedCount,
		},
		fallbackContextLang,
	);
}

function allNonEmptyContextStartWithSpace(lines: readonly ParsedDiffLine[]): boolean {
	let found = false;
	for (const line of lines) {
		if (line.kind !== "context" || line.raw.length === 0) continue;
		found = true;
		if (!line.raw.startsWith(" ")) return false;
	}
	return found;
}

// ============================================================================
// Intra-line word-level diff (zero-dependency, bounded DP)
// ============================================================================

interface DiffToken {
	text: string;
	start: number;
	end: number;
}

const WORD_TOKEN_RE = /[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu;

function tokenizeForIntraDiff(text: string): DiffToken[] {
	const tokens: DiffToken[] = [];
	WORD_TOKEN_RE.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = WORD_TOKEN_RE.exec(text)) !== null) {
		tokens.push({
			text: match[0]!,
			start: match.index,
			end: match.index + match[0]!.length,
		});
	}
	return tokens;
}

function mergeSpans(spans: readonly DiffSpan[]): DiffSpan[] {
	if (spans.length <= 1) return spans.slice();
	const out: DiffSpan[] = [{ ...spans[0]! }];
	for (let i = 1; i < spans.length; i++) {
		const cur = spans[i]!;
		const prev = out[out.length - 1]!;
		if (cur.start <= prev.end) {
			prev.end = Math.max(prev.end, cur.end);
		} else {
			out.push({ ...cur });
		}
	}
	return out;
}

export function computeIntraLineDiff(
	oldText: string,
	newText: string,
): { oldSpans: DiffSpan[]; newSpans: DiffSpan[]; similarity: number } {
	if (!oldText || !newText || oldText === newText) {
		return { oldSpans: [], newSpans: [], similarity: oldText === newText ? 1 : 0 };
	}

	const oldTokens = tokenizeForIntraDiff(oldText);
	const newTokens = tokenizeForIntraDiff(newText);

	let prefix = 0;
	while (
		prefix < oldTokens.length &&
		prefix < newTokens.length &&
		oldTokens[prefix]!.text === newTokens[prefix]!.text
	) {
		prefix++;
	}

	let suffix = 0;
	while (
		suffix < oldTokens.length - prefix &&
		suffix < newTokens.length - prefix &&
		oldTokens[oldTokens.length - 1 - suffix]!.text ===
			newTokens[newTokens.length - 1 - suffix]!.text
	) {
		suffix++;
	}

	const oldMid = oldTokens.slice(prefix, oldTokens.length - suffix);
	const newMid = newTokens.slice(prefix, newTokens.length - suffix);

	const oldSpans: DiffSpan[] = [];
	const newSpans: DiffSpan[] = [];

	let sharedChars = 0;
	for (let i = 0; i < prefix; i++) sharedChars += oldTokens[i]!.text.length;
	for (let i = 0; i < suffix; i++) {
		sharedChars += oldTokens[oldTokens.length - 1 - i]!.text.length;
	}

	const m = oldMid.length;
	const n = newMid.length;
	if (m === 0 && n === 0) {
		return { oldSpans: [], newSpans: [], similarity: 1 };
	}

	if (m * n <= 4000 && m > 0 && n > 0) {
		const cols = n + 1;
		const dp = new Uint16Array((m + 1) * cols);
		for (let i = m - 1; i >= 0; i--) {
			const rowOffset = i * cols;
			const nextRowOffset = (i + 1) * cols;
			const oldTok = oldMid[i]!.text;
			for (let j = n - 1; j >= 0; j--) {
				if (oldTok === newMid[j]!.text) {
					dp[rowOffset + j] = dp[nextRowOffset + j + 1]! + 1;
				} else {
					const down = dp[nextRowOffset + j]!;
					const right = dp[rowOffset + j + 1]!;
					dp[rowOffset + j] = down >= right ? down : right;
				}
			}
		}

		let i = 0;
		let j = 0;
		while (i < m && j < n) {
			if (oldMid[i]!.text === newMid[j]!.text) {
				sharedChars += oldMid[i]!.text.length;
				i++;
				j++;
			} else if (dp[(i + 1) * cols + j]! >= dp[i * cols + j + 1]!) {
				oldSpans.push({ start: oldMid[i]!.start, end: oldMid[i]!.end });
				i++;
			} else {
				newSpans.push({ start: newMid[j]!.start, end: newMid[j]!.end });
				j++;
			}
		}
		while (i < m) {
			oldSpans.push({ start: oldMid[i]!.start, end: oldMid[i]!.end });
			i++;
		}
		while (j < n) {
			newSpans.push({ start: newMid[j]!.start, end: newMid[j]!.end });
			j++;
		}
	} else {
		if (m > 0) {
			oldSpans.push({ start: oldMid[0]!.start, end: oldMid[m - 1]!.end });
		}
		if (n > 0) {
			newSpans.push({ start: newMid[0]!.start, end: newMid[n - 1]!.end });
		}
	}

	// Avoid noisy word-level highlights when two paired lines are completely unrelated.
	const maxLen = Math.max(oldText.trim().length, newText.trim().length);
	const commonIndentLen = (() => {
		let k = 0;
		while (k < oldText.length && k < newText.length && oldText[k] === newText[k] && /\s/.test(oldText[k]!)) {
			k++;
		}
		return k;
	})();
	const meaningfulShared = Math.max(0, sharedChars - commonIndentLen);
	const similarity = maxLen > 0 ? meaningfulShared / maxLen : 0;
	if (similarity < 0.25) {
		return { oldSpans: [], newSpans: [], similarity };
	}

	return {
		oldSpans: mergeSpans(oldSpans),
		newSpans: mergeSpans(newSpans),
		similarity,
	};
}

function buildPairedSpans(lines: readonly ParsedDiffLine[]): Map<number, DiffSpan[]> {
	const spanMap = new Map<number, DiffSpan[]>();
	let i = 0;
	while (i < lines.length) {
		if (lines[i]!.kind !== "remove") {
			i++;
			continue;
		}
		const remStart = i;
		while (i < lines.length && lines[i]!.kind === "remove") i++;
		const remEnd = i;
		const addStart = i;
		while (i < lines.length && lines[i]!.kind === "add") i++;
		const addEnd = i;

		const remCount = remEnd - remStart;
		const addCount = addEnd - addStart;
		if (remCount === 0 || addCount === 0) continue;

		if (remCount === addCount && remCount <= 8) {
			for (let k = 0; k < remCount; k++) {
				const remIdx = remStart + k;
				const addIdx = addStart + k;
				const { oldSpans, newSpans } = computeIntraLineDiff(
					lines[remIdx]!.content,
					lines[addIdx]!.content,
				);
				if (oldSpans.length > 0) spanMap.set(remIdx, oldSpans);
				if (newSpans.length > 0) spanMap.set(addIdx, newSpans);
			}
		} else if (remCount === 1 && addCount <= 8) {
			let bestIdx = -1;
			let bestSim = 0;
			let bestOld: DiffSpan[] = [];
			let bestNew: DiffSpan[] = [];
			for (let k = 0; k < addCount; k++) {
				const addIdx = addStart + k;
				const res = computeIntraLineDiff(lines[remStart]!.content, lines[addIdx]!.content);
				if (res.similarity > bestSim && (res.oldSpans.length > 0 || res.newSpans.length > 0)) {
					bestSim = res.similarity;
					bestIdx = addIdx;
					bestOld = res.oldSpans;
					bestNew = res.newSpans;
				}
			}
			if (bestIdx >= 0) {
				if (bestOld.length > 0) spanMap.set(remStart, bestOld);
				if (bestNew.length > 0) spanMap.set(bestIdx, bestNew);
			}
		} else if (addCount === 1 && remCount <= 8) {
			let bestIdx = -1;
			let bestSim = 0;
			let bestOld: DiffSpan[] = [];
			let bestNew: DiffSpan[] = [];
			for (let k = 0; k < remCount; k++) {
				const remIdx = remStart + k;
				const res = computeIntraLineDiff(lines[remIdx]!.content, lines[addStart]!.content);
				if (res.similarity > bestSim && (res.oldSpans.length > 0 || res.newSpans.length > 0)) {
					bestSim = res.similarity;
					bestIdx = remIdx;
					bestOld = res.oldSpans;
					bestNew = res.newSpans;
				}
			}
			if (bestIdx >= 0) {
				if (bestOld.length > 0) spanMap.set(bestIdx, bestOld);
				if (bestNew.length > 0) spanMap.set(addStart, bestNew);
			}
		} else if (Math.min(remCount, addCount) <= 8) {
			const pairs = Math.min(remCount, addCount);
			for (let k = 0; k < pairs; k++) {
				const remIdx = remStart + k;
				const addIdx = addStart + k;
				const { oldSpans, newSpans } = computeIntraLineDiff(
					lines[remIdx]!.content,
					lines[addIdx]!.content,
				);
				if (oldSpans.length > 0) spanMap.set(remIdx, oldSpans);
				if (newSpans.length > 0) spanMap.set(addIdx, newSpans);
			}
		}
	}
	return spanMap;
}

// ============================================================================
// Syntax highlighting per file section
// ============================================================================

function highlightDiffCodeLines(
	parsed: ParsedDiff,
	theme: MarkdownTheme,
): Map<number, string> {
	const highlighted = new Map<number, string>();
	if (typeof theme.highlightCode !== "function") return highlighted;

	for (let fi = 0; fi < parsed.files.length; fi++) {
		const lang = parsed.files[fi]?.lang;
		if (!lang) continue;

		const newIndices: number[] = [];
		const newTexts: string[] = [];
		const oldIndices: number[] = [];
		const oldTexts: string[] = [];
		let hasRemoves = false;

		for (let idx = 0; idx < parsed.lines.length; idx++) {
			const line = parsed.lines[idx]!;
			if (line.fileIndex !== fi) continue;
			if (line.kind === "context") {
				newIndices.push(idx);
				newTexts.push(line.content);
				oldIndices.push(idx);
				oldTexts.push(line.content);
			} else if (line.kind === "add") {
				newIndices.push(idx);
				newTexts.push(line.content);
			} else if (line.kind === "remove") {
				hasRemoves = true;
				oldIndices.push(idx);
				oldTexts.push(line.content);
			}
		}

		if (newTexts.length > 0) {
			try {
				const out = theme.highlightCode(newTexts.join("\n"), lang);
				if (out.length === newIndices.length) {
					for (let k = 0; k < newIndices.length; k++) {
						highlighted.set(newIndices[k]!, out[k]!);
					}
				}
			} catch {
				// Ignore syntax highlighting errors; fall back to plain diff colors.
			}
		}

		if (hasRemoves && oldTexts.length > 0) {
			try {
				const out = theme.highlightCode(oldTexts.join("\n"), lang);
				if (out.length === oldIndices.length) {
					for (let k = 0; k < oldIndices.length; k++) {
						const lineIdx = oldIndices[k]!;
						if (parsed.lines[lineIdx]?.kind === "remove") {
							highlighted.set(lineIdx, out[k]!);
						}
					}
				}
			} catch {
				// Ignore syntax highlighting errors; fall back to plain diff colors.
			}
		}
	}

	return highlighted;
}

// ============================================================================
// Diff rendering
// ============================================================================

function buildDiffTitle(parsed: ParsedDiff, lang: string | undefined, palette: DiffPalette): {
	title: string;
	titleSuffix?: TitleSuffix;
} {
	const baseLabel = diffBaseLabel(lang);
	const namedFiles: string[] = [];
	const seen = new Set<string>();
	for (const f of parsed.files) {
		if (f.path && !seen.has(f.path)) {
			seen.add(f.path);
			namedFiles.push(f.path);
		}
	}

	let title = baseLabel;
	if (namedFiles.length === 1) {
		title = `${baseLabel} · ${namedFiles[0]!}`;
	} else if (namedFiles.length > 1) {
		title = `${baseLabel} · ${namedFiles.length} files`;
	} else if (parsed.files.length === 1 && parsed.files[0]?.lang) {
		title = `${baseLabel} · ${parsed.files[0].lang}`;
	}

	const statPartsPlain: string[] = [];
	const statPartsStyled: string[] = [];
	if (parsed.addedCount > 0) {
		const s = `+${parsed.addedCount}`;
		statPartsPlain.push(s);
		statPartsStyled.push(palette.addFg(s));
	}
	if (parsed.removedCount > 0) {
		const s = `-${parsed.removedCount}`;
		statPartsPlain.push(s);
		statPartsStyled.push(palette.removeFg(s));
	}

	const titleSuffix =
		statPartsPlain.length > 0
			? { text: statPartsPlain.join(" "), styled: statPartsStyled.join(" ") }
			: undefined;

	return { title, titleSuffix };
}

function buildDiffFrameLines(
	parsed: ParsedDiff,
	innerWidth: number,
	theme: MarkdownTheme,
	palette: DiffPalette,
): FrameLine[] {
	const isSingleNum = parsed.lineNumberMode === "single";
	const isDualNum = parsed.lineNumberMode === "dual";
	const singleNumW = isSingleNum
		? Math.max(2, String(Math.max(parsed.maxOldLine, parsed.maxNewLine)).length)
		: 0;
	const oldNumW = isDualNum ? Math.max(2, String(parsed.maxOldLine).length) : 0;
	const newNumW = isDualNum ? Math.max(2, String(parsed.maxNewLine).length) : 0;
	const fullGutterW = isSingleNum
		? singleNumW + 3 + 2 // `320 │ + `
		: isDualNum
			? oldNumW + 1 + newNumW + 3 + 2 // `10 10 │ + `
			: 2;
	const showLineNumbers = parsed.hasLineNumbers && innerWidth - fullGutterW >= 14;
	const signGutterW = innerWidth >= 8 ? 2 : 1;
	const gutterWidth = showLineNumbers ? fullGutterW : signGutterW;
	const codeWidth = Math.max(1, innerWidth - gutterWidth);

	const pairedSpans = buildPairedSpans(parsed.lines);
	const syntaxLines = highlightDiffCodeLines(parsed, theme);
	const out: FrameLine[] = [];

	const makeGutter = (
		kind: "add" | "remove" | "context",
		oldLine: number | undefined,
		newLine: number | undefined,
		continuation: boolean,
		rowBg: string,
	): string => {
		const signChar = continuation ? " " : kind === "add" ? "+" : kind === "remove" ? "-" : " ";
		const styledSign =
			signChar === "+"
				? palette.bold(palette.addFg("+"))
				: signChar === "-"
					? palette.bold(palette.removeFg("-"))
					: " ";
		const signPart = signGutterW >= 2 ? `${styledSign} ` : styledSign;

		if (!showLineNumbers) {
			return keepBackgroundAcrossResets(signPart, rowBg);
		}

		const sep = palette.dimFg("│");
		if (isSingleNum) {
			const numVal = kind === "add" ? newLine : kind === "remove" ? oldLine : (newLine ?? oldLine);
			const numStr =
				!continuation && numVal !== undefined
					? String(numVal).padStart(singleNumW, " ")
					: " ".repeat(singleNumW);
			const styledNum =
				!continuation && kind === "add"
					? palette.addFg(numStr)
					: !continuation && kind === "remove"
						? palette.removeFg(numStr)
						: palette.dimFg(numStr);
			return keepBackgroundAcrossResets(`${styledNum} ${sep} ${signPart}`, rowBg);
		}

		const oldStr =
			!continuation && oldLine !== undefined
				? String(oldLine).padStart(oldNumW, " ")
				: " ".repeat(oldNumW);
		const newStr =
			!continuation && newLine !== undefined
				? String(newLine).padStart(newNumW, " ")
				: " ".repeat(newNumW);

		const styledOld =
			kind === "remove" && !continuation ? palette.removeFg(oldStr) : palette.dimFg(oldStr);
		const styledNew =
			kind === "add" && !continuation ? palette.addFg(newStr) : palette.dimFg(newStr);
		return keepBackgroundAcrossResets(`${styledOld} ${styledNew} ${sep} ${signPart}`, rowBg);
	};

	for (let idx = 0; idx < parsed.lines.length; idx++) {
		const line = parsed.lines[idx]!;

		if (line.kind === "file-header") {
			let styled: string;
			if (line.headerMarker === "---") {
				styled = `${palette.bold(palette.removeFg("---"))} ${palette.mutedFg(line.content)}`;
			} else if (line.headerMarker === "+++") {
				styled = `${palette.bold(palette.addFg("+++"))} ${palette.mutedFg(line.content)}`;
			} else if (line.raw.startsWith("diff --git ")) {
				styled = palette.bold(palette.codeFg(line.raw));
			} else {
				styled = palette.dimFg(line.raw);
			}
			const wrapped = wrapTextWithAnsi(styled, innerWidth);
			for (const seg of wrapped.length > 0 ? wrapped : [""]) {
				out.push({ text: seg });
			}
			continue;
		}

		if (line.kind === "hunk") {
			const rowBg = palette.hunkRowBgAnsi;
			const rangeStyled = palette.hunkFg(line.hunkRange ?? line.raw);
			const ctxStyled = line.hunkContext ? palette.mutedFg(line.hunkContext) : "";
			const combined = keepBackgroundAcrossResets(`${rangeStyled}${ctxStyled}`, rowBg);
			const wrapped = wrapTextWithAnsi(combined, innerWidth);
			for (const seg of wrapped.length > 0 ? wrapped : [""]) {
				out.push({ text: keepBackgroundAcrossResets(seg, rowBg), bgAnsi: rowBg || undefined });
			}
			continue;
		}

		if (line.kind === "no-newline") {
			const styled = palette.italic(palette.dimFg(line.raw));
			const wrapped = wrapTextWithAnsi(styled, innerWidth);
			for (const seg of wrapped.length > 0 ? wrapped : [""]) {
				out.push({ text: seg });
			}
			continue;
		}

		const isAdd = line.kind === "add";
		const isRemove = line.kind === "remove";
		const rowBg = isAdd
			? palette.addRowBgAnsi
			: isRemove
				? palette.removeRowBgAnsi
				: "";
		const emphasisBg = isAdd
			? palette.addEmphasisBgAnsi
			: isRemove
				? palette.removeEmphasisBgAnsi
				: "";

		const syntaxStyled = syntaxLines.get(idx);
		let styledContent: string;
		if (syntaxStyled !== undefined) {
			styledContent = syntaxStyled;
		} else if (isAdd) {
			styledContent = rowBg ? palette.codeFg(line.content) : palette.addFg(line.content);
		} else if (isRemove) {
			styledContent = rowBg ? palette.codeFg(line.content) : palette.removeFg(line.content);
		} else {
			styledContent = palette.contextFg(line.content);
		}

		styledContent = keepBackgroundAcrossResets(styledContent, rowBg);
		const spans = pairedSpans.get(idx);
		if (spans && spans.length > 0 && emphasisBg) {
			styledContent = applyEmphasisSpans(styledContent, spans, emphasisBg, rowBg);
		}

		const wrappedCode = line.content.length === 0 ? [""] : wrapTextWithAnsi(styledContent, codeWidth);
		const segments = wrappedCode.length > 0 ? wrappedCode : [""];

		for (let s = 0; s < segments.length; s++) {
			const gutter = makeGutter(line.kind, line.oldLine, line.newLine, s > 0, rowBg);
			const seg = keepBackgroundAcrossResets(segments[s]!, rowBg);
			out.push({
				text: `${gutter}${seg}`,
				bgAnsi: rowBg || undefined,
			});
		}
	}

	return out;
}

export function renderDiffBox(options: DiffRenderOptions): string[] | undefined {
	const {
		code,
		lang,
		contextLangHint,
		width,
		theme,
		piTheme,
		buttons = [],
		styleTitle,
		preserveOuterBg = false,
		outerBgAnsi,
	} = options;

	if (width < MIN_BOX_WIDTH) return undefined;
	const innerWidth = width - 4;
	if (innerWidth < 4) return undefined;

	const parsed = parseDiff(code, extractDiffSubLang(lang), contextLangHint);
	const palette = resolveDiffPalette(piTheme, theme, { preserveOuterBg, outerBgAnsi });
	const bodyLines = buildDiffFrameLines(parsed, innerWidth, theme, palette);
	const { title, titleSuffix } = buildDiffTitle(parsed, lang, palette);

	const titleFn =
		styleTitle ??
		((t: string) => (typeof theme.quote === "function" ? theme.quote(t) : theme.codeBlockBorder(t)));

	return renderFrame({
		width,
		title,
		titleSuffix,
		bodyLines,
		buttons,
		border: (t) => theme.codeBlockBorder(t),
		styleTitle: titleFn,
		padVertical: false,
		wrapBody: false,
		preserveOuterBg,
		outerBgAnsi: palette.outerBgAnsi || outerBgAnsi,
	});
}

/**
 * Render styled full-width diff lines without an outer rounded box (used when `codeBoxes: false` and `diffs: true`).
 */
export function renderDiffLines(options: DiffRenderOptions): string[] {
	const {
		code,
		lang,
		contextLangHint,
		width,
		theme,
		piTheme,
		preserveOuterBg = false,
		outerBgAnsi,
	} = options;

	const safeWidth = Math.max(4, width);
	const parsed = parseDiff(code, extractDiffSubLang(lang), contextLangHint);
	const palette = resolveDiffPalette(piTheme, theme, { preserveOuterBg, outerBgAnsi });
	const frameLines = buildDiffFrameLines(parsed, safeWidth, theme, palette);
	const bgRestore = preserveOuterBg ? palette.outerBgAnsi || "" : "\x1b[49m";
	const resetInner = "\x1b[39;22;23;24;29m";

	return frameLines.map((entry) => {
		const raw = typeof entry === "string" ? entry : entry.text;
		const rowBg = typeof entry === "string" ? undefined : entry.bgAnsi;
		const safe = visibleWidth(raw) > safeWidth ? truncateToWidth(raw, safeWidth, "") : raw;
		const pad = Math.max(0, safeWidth - visibleWidth(safe));
		if (rowBg) {
			return `${rowBg}${safe}${resetInner}${rowBg}${" ".repeat(pad)}${bgRestore}`;
		}
		return `${safe}${resetInner}`;
	});
}

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
	Container,
	getCellDimensions,
	Markdown,
	TuiAltScreen,
	resetCapabilitiesCache,
	ScrollView,
	setCapabilities,
	setCellDimensions,
	stripTerminalSequences,
	visibleWidth,
	type MarkdownTheme,
	type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import {
	DEFAULT_CONFIG,
	loadConfig,
	normalizeConfig,
	saveConfig,
	type MarkdownRenderConfig,
} from "./config.ts";
import {
	computeIntraLineDiff,
	detectImplicitDiff,
	extractDiffSubLang,
	inferLanguageFromCode,
	inferLanguageFromMarkdownContext,
	isDiffLang,
	parseDiff,
	renderDiffBox,
	renderDiffLines,
	resolveDiffPalette,
	type DiffThemeLike,
} from "./diff.ts";
import { repairNestedFences } from "./fence-repair.ts";
import {
	clearGraphicsCache,
	isClosedCodeFence,
	renderMathImage,
	renderMermaidImage,
	resolveGraphicsPalette,
	shouldUseMathImage,
} from "./graphics.ts";
import { preprocessMarkdownMath, renderEnhancedLatex } from "./math.ts";
import { stripRedundantMermaidWarnings } from "./mermaid.ts";
import { bumpRenderVersion, installMarkdownPatch } from "./patch.ts";
import { wrapRichAnsi } from "./wrap.ts";

function createTestTheme(): MarkdownTheme {
	return {
		heading: (t) => `\x1b[38;2;121;192;255m${t}\x1b[39m`,
		link: (t) => `\x1b[38;2;79;158;255m${t}\x1b[39m`,
		linkUrl: (t) => `\x1b[38;2;146;158;171m${t}\x1b[39m`,
		code: (t) => `\x1b[38;2;165;214;255m${t}\x1b[39m`,
		codeBlock: (t) => `\x1b[38;2;214;221;227m${t}\x1b[39m`,
		codeBlockBorder: (t) => `\x1b[38;2;28;45;68m${t}\x1b[39m`,
		quote: (t) => `\x1b[38;2;146;158;171m${t}\x1b[39m`,
		quoteBorder: (t) => `\x1b[38;2;42;64;96m${t}\x1b[39m`,
		hr: (t) => `\x1b[38;2;28;45;68m${t}\x1b[39m`,
		listBullet: (t) => `\x1b[38;2;121;192;255m${t}\x1b[39m`,
		bold: (t) => `\x1b[1m${t}\x1b[22m`,
		italic: (t) => `\x1b[3m${t}\x1b[23m`,
		strikethrough: (t) => `\x1b[9m${t}\x1b[29m`,
		underline: (t) => `\x1b[4m${t}\x1b[24m`,
		highlightCode: (code) => code.split("\n").map((l) => `\x1b[38;2;214;221;227m${l}\x1b[39m`),
	};
}

function plain(lines: string[]): string[] {
	return lines.map((l) => stripTerminalSequences(l));
}

test("repairNestedFences fixes broken 3-backtick markdown containing ```python (PR review case)", () => {
	const broken = [
		"#### 行内评论 1",
		"```markdown",
		"Suggested fix:",
		"```python",
		"scale = torch.arange(1, 5)",
		"```",
		"```",
		"",
		"#### 行内评论 2",
		"````markdown",
		"```suggestion",
		"x = 1",
		"```",
		"````",
		"",
		"#### 行内评论 3",
		"```markdown",
		"Because `scale` is constant.",
		"```",
		"",
		"请确认是否提交。",
	].join("\n");

	const fixed = repairNestedFences(broken);
	const lines = fixed.split("\n");
	assert.equal(lines[1], "````markdown");
	assert.equal(lines[3], "```python");
	assert.equal(lines[5], "```");
	assert.equal(lines[6], "````");
	// Already valid 4-backtick block stays untouched.
	assert.equal(lines[9], "````markdown");
	assert.equal(lines[13], "````");
	// Valid 3-backtick block stays untouched.
	assert.equal(lines[16], "```markdown");
	assert.equal(lines[18], "```");
});

test("repairNestedFences promotes multi-level broken nested markdown fences", () => {
	const input = [
		"```markdown",
		"Outer",
		"```markdown",
		"Middle",
		"```ts",
		"const x = 1;",
		"```",
		"```",
		"```",
	].join("\n");

	const lines = repairNestedFences(input).split("\n");
	assert.equal(lines[0], "`````markdown");
	assert.equal(lines[2], "````markdown");
	assert.equal(lines[4], "```ts");
	assert.equal(lines[6], "```");
	assert.equal(lines[7], "````");
	assert.equal(lines[8], "`````");
});

test("repairNestedFences leaves non-markdown blocks and incomplete streaming blocks untouched", () => {
	const pyWithTicks = ["```python", 'doc = """', "```markdown", "hello", "```", '"""', "```"].join("\n");
	assert.equal(repairNestedFences(pyWithTicks), pyWithTicks);

	const streamingIncomplete = ["```markdown", "Hello", "```python", "x = 1", "```"].join("\n");
	assert.equal(repairNestedFences(streamingIncomplete), streamingIncomplete);
});

test("config load/save roundtrips and normalizes invalid fields", () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-canvas-"));
	try {
		const file = join(dir, "config.json");
		assert.deepEqual(loadConfig(file), DEFAULT_CONFIG);
		saveConfig(
			{ ...DEFAULT_CONFIG, maxMarkdownDepth: 99, inlineCodePills: false, images: "always" },
			file,
		);
		const reloaded = loadConfig(file);
		assert.equal(reloaded.maxMarkdownDepth, 5);
		assert.equal(reloaded.inlineCodePills, false);
		assert.equal(reloaded.richProse, true);
		assert.equal(reloaded.images, "always");
		assert.equal(normalizeConfig({ images: true }).images, "auto");
		assert.equal(normalizeConfig({ images: false }).images, "off");
		assert.equal(normalizeConfig({ images: "bogus" }).images, "auto");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("rich prose removes ###/#### hashes, renders bullets/tasks, and adds inline code pills", () => {
	let config: MarkdownRenderConfig = { ...DEFAULT_CONFIG };
	const uninstall = installMarkdownPatch({
		getConfig: () => config,
		getPillBgAnsi: () => "\x1b[48;2;28;32;51m",
		isFullscreen: () => true,
	});
	try {
		bumpRenderVersion();
		const src = [
			"### 非阻塞小提示",
			"",
			"#### 子标题",
			"",
			"- **PR 描述**: 查看 `CompressedTensorsW4A4Nvfp4MoE` 提交",
			"- [x] 已完成",
			"- [ ] 待处理",
		].join("\n");

		const md = new Markdown(src, 0, 0, createTestTheme());
		const rendered = md.render(80);
		const text = plain(rendered).join("\n");

		assert.ok(!text.includes("### "), "H3 should not print literal ###");
		assert.ok(!text.includes("#### "), "H4 should not print literal ####");
		assert.ok(text.includes("▎ 非阻塞小提示"));
		assert.ok(text.includes("▸ 子标题"));
		assert.ok(text.includes("• PR 描述"));
		assert.ok(text.includes("☑ 已完成"));
		assert.ok(text.includes("☐ 待处理"));

		// Inline code has pill bg ANSI and resets background.
		const joinedRaw = rendered.join("\n");
		assert.ok(
			joinedRaw.includes("\x1b[48;2;28;32;51m") && joinedRaw.includes("\x1b[49m"),
			"inline code should include pill bg ANSI",
		);
	} finally {
		uninstall();
	}
});

test("recursive ```markdown preview renders inner markdown and inner code blocks, respecting maxMarkdownDepth", () => {
	let config: MarkdownRenderConfig = { ...DEFAULT_CONFIG, maxMarkdownDepth: 1 };
	const copied: string[] = [];
	const uninstall = installMarkdownPatch({
		getConfig: () => config,
		getPillBgAnsi: () => "\x1b[48;2;28;32;51m",
		isFullscreen: () => true,
		copy: async (text) => {
			copied.push(text);
		},
		requestRender: () => {},
	});

	try {
		bumpRenderVersion();
		const nestedDoc = [
			"### 外层正文",
			"",
			"`````markdown",
			"#### 评论草稿",
			"",
			"- 检查 `scale` 和 **权重**",
			"",
			"```python",
			"scale = 123",
			"```",
			"",
			"````markdown",
			"### 第二层示例",
			"````",
			"`````",
		].join("\n");

		const md = new Markdown(nestedDoc, 0, 0, createTestTheme());
		const linesDepth1 = md.render(84);
		const textDepth1 = plain(linesDepth1).join("\n");

		// Outer prose rendered
		assert.ok(textDepth1.includes("▎ 外层正文"));
		// Depth 1 markdown preview card rendered with clean "markdown" header
		assert.ok(textDepth1.includes("╭─ markdown "));
		assert.ok(!textDepth1.includes("markdown · preview"));
		assert.ok(textDepth1.includes("▸ 评论草稿"), "inner H4 should be rendered without ####");
		assert.ok(textDepth1.includes("• 检查 scale 和 权重"), "inner list/bold/code should be rendered");
		assert.ok(!textDepth1.includes("**权重**"), "inner bold markers should be rendered");
		// Non-markdown code block INSIDE markdown preview card is ALSO rendered as a code box
		assert.ok(textDepth1.includes("python"));
		assert.ok(textDepth1.includes("scale = 123"));
		// Depth 2 markdown block stays raw code block at maxMarkdownDepth=1
		assert.ok(textDepth1.includes("### 第二层示例"), "depth-2 markdown stays source when maxMarkdownDepth=1");

		// Bump to maxMarkdownDepth=2 -> depth-2 markdown ALSO expands!
		config = { ...config, maxMarkdownDepth: 2 };
		bumpRenderVersion();
		const linesDepth2 = md.render(84);
		const textDepth2 = plain(linesDepth2).join("\n");
		assert.ok(textDepth2.includes("▎ 第二层示例"), "depth-2 H3 rendered when maxMarkdownDepth=2");

		// Set maxMarkdownDepth=0 -> depth-1 markdown stays raw code block
		config = { ...config, maxMarkdownDepth: 0 };
		bumpRenderVersion();
		const linesDepth0 = md.render(84);
		const textDepth0 = plain(linesDepth0).join("\n");
		assert.ok(!textDepth0.includes("▸ 评论草稿"));
		assert.ok(textDepth0.includes("#### 评论草稿"));
	} finally {
		uninstall();
	}
});

test("clicking raw/preview toggles card mode and clicking copy copies raw source (including nested code blocks)", async () => {
	const config: MarkdownRenderConfig = { ...DEFAULT_CONFIG, maxMarkdownDepth: 1 };
	const copied: string[] = [];
	const uninstall = installMarkdownPatch({
		getConfig: () => config,
		getPillBgAnsi: () => "",
		isFullscreen: () => true,
		copy: async (text) => {
			copied.push(text);
		},
		requestRender: () => {},
		feedbackMs: 50,
	});

	try {
		bumpRenderVersion();
		const src = [
			"````markdown",
			"Hello **world**",
			"",
			"```python",
			"print('nested')",
			"```",
			"````",
		].join("\n");

		const md = new Markdown(src, 0, 0, createTestTheme()) as Markdown & {
			handleMouse?: (e: TuiMouseEvent) => { handled?: boolean; render?: boolean } | undefined;
		};
		const rendered = plain(md.render(72));

		// Find outer header row with "markdown", "raw", and "⧉ copy"
		const outerRow = rendered.findIndex(
			(l) => l.includes("╭─ markdown ") && l.includes("raw") && l.includes("⧉ copy"),
		);
		assert.ok(outerRow >= 0);
		const rawCol = visibleWidth(rendered[outerRow]!.slice(0, rendered[outerRow]!.indexOf("raw")));
		const outerCopyCol = visibleWidth(
			rendered[outerRow]!.slice(0, rendered[outerRow]!.indexOf("⧉ copy")),
		);

		// Find nested python header row with "⧉ copy"
		const pyRow = rendered.findIndex((l) => l.includes("python") && l.includes("⧉ copy"));
		assert.ok(pyRow > outerRow);
		const pyCopyCol = visibleWidth(rendered[pyRow]!.slice(0, rendered[pyRow]!.indexOf("⧉ copy")));

		// Press on nested python copy button is captured (required by TuiAltScreen to synthesize click)
		const pressPy = md.handleMouse?.({
			type: "press",
			button: "left",
			x: pyCopyCol,
			y: pyRow,
		} as TuiMouseEvent);
		assert.equal(pressPy?.handled, true);
		// Click nested python copy button -> copies python code!
		md.handleMouse?.({ type: "release", button: "left", x: pyCopyCol, y: pyRow } as TuiMouseEvent);
		md.handleMouse?.({ type: "click", button: "left", x: pyCopyCol, y: pyRow } as TuiMouseEvent);
		await new Promise((r) => setTimeout(r, 10));
		assert.equal(copied.at(-1), "print('nested')");

		// Press on non-button area is NOT captured (allows text selection)
		const pressBody = md.handleMouse?.({
			type: "press",
			button: "left",
			x: 2,
			y: outerRow + 1,
		} as TuiMouseEvent);
		assert.equal(pressBody, undefined);

		// Click outer markdown copy button -> copies original raw markdown!
		assert.equal(
			md.handleMouse?.({
				type: "press",
				button: "left",
				x: outerCopyCol,
				y: outerRow,
			} as TuiMouseEvent)?.handled,
			true,
		);
		md.handleMouse?.({ type: "click", button: "left", x: outerCopyCol, y: outerRow } as TuiMouseEvent);
		await new Promise((r) => setTimeout(r, 10));
		assert.ok(copied.at(-1)?.includes("Hello **world**"));

		// Click "raw" button -> switches card to raw source view (header stays clean "markdown")!
		assert.equal(
			md.handleMouse?.({ type: "press", button: "left", x: rawCol, y: outerRow } as TuiMouseEvent)
				?.handled,
			true,
		);
		md.handleMouse?.({ type: "click", button: "left", x: rawCol, y: outerRow } as TuiMouseEvent);
		const afterRaw = plain(md.render(72));
		const afterRawText = afterRaw.join("\n");
		assert.ok(!afterRawText.includes("markdown · raw"));
		assert.ok(afterRawText.includes("╭─ markdown "));
		assert.ok(afterRawText.includes("preview"));
		assert.ok(afterRawText.includes("Hello **world**"));

		// Click "preview" button -> switches back to preview!
		const rawHeaderRow = afterRaw.findIndex(
			(l) => l.includes("╭─ markdown ") && l.includes("preview"),
		);
		const previewCol = visibleWidth(
			afterRaw[rawHeaderRow]!.slice(0, afterRaw[rawHeaderRow]!.indexOf("preview")),
		);
		md.handleMouse?.({
			type: "press",
			button: "left",
			x: previewCol,
			y: rawHeaderRow,
		} as TuiMouseEvent);
		md.handleMouse?.({
			type: "click",
			button: "left",
			x: previewCol,
			y: rawHeaderRow,
		} as TuiMouseEvent);
		const afterBack = plain(md.render(72)).join("\n");
		assert.ok(afterBack.includes("raw"));
		assert.ok(!afterBack.includes("Hello **world**"));
	} finally {
		uninstall();
	}
});

test("width safety holds across narrow and wide viewports with CJK and nested cards", () => {
	const config: MarkdownRenderConfig = { ...DEFAULT_CONFIG, maxMarkdownDepth: 2 };
	const uninstall = installMarkdownPatch({
		getConfig: () => config,
		getPillBgAnsi: () => "\x1b[48;2;28;32;51m",
		isFullscreen: () => true,
	});
	try {
		bumpRenderVersion();
		const src = [
			"### 很长的中文标题测试 CompressedTensorsW4A4Nvfp4MoE 与多字节字符",
			"",
			"`````markdown",
			"#### 嵌套中文草稿",
			"",
			"- 检查 `test/registered/unit/npu/quantization/test_w4a8_int8_moe_loading.py` 的实现",
			"",
			"```python",
			"very_long_variable_name = compute_something_with_really_long_arguments(alpha=123456, beta='中文测试字符串')",
			"```",
			"`````",
		].join("\n");

		const md = new Markdown(src, 0, 0, createTestTheme());
		for (const width of [20, 32, 48, 64, 80, 110]) {
			const lines = md.render(width);
			for (const line of lines) {
				assert.ok(
					visibleWidth(line) <= width,
					`line width ${visibleWidth(line)} exceeded viewport ${width}: ${stripTerminalSequences(line)}`,
				);
			}
		}
	} finally {
		uninstall();
	}
});

test("CJK kinsoku wrapping prevents orphan leading punctuation, pill background bleed, and aligns nested bullets", () => {
	const config: MarkdownRenderConfig = { ...DEFAULT_CONFIG };
	const pillBg = "\x1b[48;2;28;32;51m";
	const uninstall = installMarkdownPatch({
		getConfig: () => config,
		getPillBgAnsi: () => pillBg,
		isFullscreen: () => true,
	});
	try {
		bumpRenderVersion();
		const src = [
			"2. **【边界防御】`modelslim.py` 透传 `group_size` 未处理显式 `null` 或负值**",
			'   - 若 `quant_model_description.json` 含 `"group_size": null` 或负值，`self.quant_description.get("group_size", 0)` 会返回 `None` 或负数；[`ModelSlimW4A8Int8MoE.__init__`](file:///tmp/x.py) 中 `group_size == 0` 为 `False`，会在 `create_weights` 报不直观的 `TypeError` / 负维度 `RuntimeError`。建议改为 `group_size = self.quant_description.get("group_size") or 0` 并校验 `group_size < 0`。',
			"   - **场景 B（尾部丢弃 + scale 错位）**：若 `in_features > group_size` 但不能整除（如 `intermediate_size=1536, group_size=256, moe_tp_size=4` → `in_features=384`），`in_features // 256 == 1`。",
		].join("\n");

		const md = new Markdown(src, 0, 0, createTestTheme());
		const forbiddenStart = /^[，。、；：！？）】》」』]/;

		for (const width of [80, 100, 120, 126, 128, 130, 132, 134]) {
			const lines = md.render(width);
			for (const rawLine of lines) {
				assert.ok(visibleWidth(rawLine) <= width, `width overflow at ${width}`);
				assert.ok(!rawLine.includes(pillBg + pillBg), "pillBg must not be doubled");
				// If a line opens a pill background, it must close it with \x1b[49m before trailing pad.
				const lastOpen = rawLine.lastIndexOf(pillBg);
				if (lastOpen >= 0) {
					const lastClose = rawLine.lastIndexOf("\x1b[49m");
					assert.ok(lastClose > lastOpen, `pill bg bled to end of line at width ${width}: ${rawLine}`);
				}
				const trimmed = stripTerminalSequences(rawLine).trimStart();
				if (trimmed.length > 0) {
					assert.ok(
						!forbiddenStart.test(trimmed),
						`orphan leading punctuation at width ${width}: ${trimmed}`,
					);
				}
			}

			// Nested bullet under "2. " (3 cols) aligns at column 3 ("   ◦ ").
			const plainLines = plain(lines);
			const nestedBulletLine = plainLines.find((l) => l.includes("◦ 若"));
			assert.ok(nestedBulletLine?.startsWith("   ◦ "), `expected 3-space indent: ${nestedBulletLine}`);
		}
	} finally {
		uninstall();
	}
});

test("onlyTranscriptMarkdown leaves dialog/popup Markdown untouched while styling transcript Markdown and nested preview cards", () => {
	const config: MarkdownRenderConfig = { ...DEFAULT_CONFIG, maxMarkdownDepth: 1 };
	let transformCalls = 0;
	const uninstall = installMarkdownPatch({
		getConfig: () => config,
		getPillBgAnsi: () => "\x1b[48;2;28;32;51m",
		onlyTranscriptMarkdown: true,
		isFullscreen: () => true,
	});
	try {
		bumpRenderVersion();
		const src = [
			"### Heading",
			"",
			"````markdown",
			"#### Draft",
			"",
			"```python",
			"x = 1",
			"```",
			"````",
		].join("\n");

		// Popup/dialog widget (e.g. rpiv-ask-user-question preview pane): no options.transform
		const popupMd = new Markdown(src, 0, 0, createTestTheme());
		const popupText = plain(popupMd.render(60)).join("\n");
		assert.ok(popupText.includes("### Heading"), "popup Markdown should keep native headings");
		assert.ok(!popupText.includes("╭─"), "popup Markdown should not draw rounded code boxes");
		assert.ok(!popupText.includes("⧉ copy"), "popup Markdown should not render copy buttons");

		// Transcript message component: carries options.transform
		const transcriptMd = new Markdown(src, 0, 0, createTestTheme(), undefined, {
			transform: (md) => {
				transformCalls++;
				return md;
			},
		});
		const transcriptText = plain(transcriptMd.render(68)).join("\n");
		assert.ok(transcriptText.includes("▎ Heading"), "transcript Markdown should render rich headings");
		assert.ok(transcriptText.includes("╭─ markdown "), "transcript Markdown should render markdown preview card");
		assert.ok(transcriptText.includes("▸ Draft"), "nested preview card should render inner markdown");
		assert.ok(transcriptText.includes("╭─ python "), "nested preview card should box inner code blocks");
		assert.equal(transformCalls, 1, "outer transform should not re-run on child preview Markdown");
	} finally {
		uninstall();
	}
});

test("code box headers/buttons use muted/success theme tokens and preserve outer message background", async () => {
	const config: MarkdownRenderConfig = { ...DEFAULT_CONFIG, maxMarkdownDepth: 1 };
	const mutedAnsi = "\x1b[38;2;146;158;171m";
	const successAnsi = "\x1b[38;2;55;179;74m";
	const uninstall = installMarkdownPatch({
		getConfig: () => config,
		getPillBgAnsi: () => "",
		styleMuted: (t) => `${mutedAnsi}${t}\x1b[39m`,
		styleSuccess: (t) => `${successAnsi}${t}\x1b[39m`,
		isFullscreen: () => true,
		copy: async () => {},
		requestRender: () => {},
		feedbackMs: 50,
	});
	try {
		bumpRenderVersion();
		const src = ["#### 小节", "", "```python", "x = 1", "```"].join("\n");
		const md = new Markdown(src, 0, 0, createTestTheme(), {
			bgColor: (t) => `\x1b[48;2;214;225;241m${t}\x1b[49m`,
		}) as Markdown & {
			handleMouse?: (e: TuiMouseEvent) => { handled?: boolean; render?: boolean } | undefined;
		};

		const lines = md.render(60);
		const joined = lines.join("\n");
		assert.ok(joined.includes(`${mutedAnsi}▸ \x1b[39m`), "H4 marker should use muted text token");
		assert.ok(joined.includes(`${mutedAnsi}python\x1b[39m`), "code box title should use muted text token");
		assert.ok(joined.includes(`${mutedAnsi}⧉ copy\x1b[39m`), "copy button should use muted text token");
		assert.ok(!joined.includes("\x1b[0m"), "box interior must not emit full SGR reset when outer bg is set");
		for (const line of lines) {
			const inner = line.slice("\x1b[48;2;214;225;241m".length, -"\x1b[49m".length);
			assert.ok(!inner.includes("\x1b[49m"), `box interior must not reset outer bg: ${JSON.stringify(line)}`);
		}

		// Clicking copy switches label to success token.
		const plainLines = plain(lines);
		const headerRow = plainLines.findIndex((l) => l.includes("python") && l.includes("⧉ copy"));
		const copyCol = visibleWidth(plainLines[headerRow]!.slice(0, plainLines[headerRow]!.indexOf("⧉ copy")));
		md.handleMouse?.({ type: "press", button: "left", x: copyCol, y: headerRow } as TuiMouseEvent);
		md.handleMouse?.({ type: "click", button: "left", x: copyCol, y: headerRow } as TuiMouseEvent);
		await new Promise((r) => setTimeout(r, 10));

		const afterCopy = md.render(60).join("\n");
		assert.ok(afterCopy.includes(`${successAnsi}✓ copied\x1b[39m`), "copied feedback should use success token");
	} finally {
		uninstall();
	}
});

test("mermaid renders top-level, dialect fences, gantt, lists, nested markdown cards, and auto-reflows wide LR to TD", async () => {
	const config: MarkdownRenderConfig = { ...DEFAULT_CONFIG, maxMarkdownDepth: 1, images: "off" };
	const copied: string[] = [];
	const uninstall = installMarkdownPatch({
		getConfig: () => config,
		getPillBgAnsi: () => "\x1b[48;2;28;32;51m",
		isFullscreen: () => true,
		copy: async (text) => {
			copied.push(text);
		},
		requestRender: () => {},
		feedbackMs: 50,
	});
	try {
		bumpRenderVersion();
		const src = [
			"```mermaid",
			"flowchart LR",
			"  A[API Gateway] --> B[Auth Service] --> C[Order Service] --> D[Inventory DB] --> E[Audit Log]",
			"```",
			"",
			"```sequenceDiagram",
			"  Alice->>Bob: Hello",
			"  Bob-->>Alice: Hi",
			"```",
			"",
			"```gantt",
			"  title Sprint Plan",
			"  section Core",
			"  Parser :done, 2026-01-01, 4d",
			"  Renderer :active, 2026-01-05, 6d",
			"```",
			"",
			"1. 列表中的图表：",
			"",
			"   ```pie",
			'     title Quota',
			'     "GPU" : 70',
			'     "CPU" : 30',
			"   ```",
			"",
			"````markdown",
			"#### 嵌套预览卡片中的状态图",
			"",
			"```stateDiagram-v2",
			"  [*] --> Ready",
			"  Ready --> Done",
			"```",
			"````",
		].join("\n");

		const md = new Markdown(src, 0, 0, createTestTheme()) as Markdown & {
			handleMouse?: (e: TuiMouseEvent) => { handled?: boolean; render?: boolean } | undefined;
		};

		// At width 64, the long horizontal LR flowchart should auto-reflow to TD.
		const rendered = md.render(64);
		const plainLines = plain(rendered);
		const text = plainLines.join("\n");

		assert.ok(text.includes("mermaid (TD)"), `expected wide LR flowchart to auto-reflow to TD:\n${text}`);
		assert.ok(text.includes("API Gateway") && text.includes("Audit Log"));
		assert.ok(text.includes("Alice") && text.includes("Bob") && text.includes("Hello"), "dialect fence sequenceDiagram should render");
		assert.ok(text.includes("Sprint Plan") && text.includes("Parser") && text.includes("Renderer"), "gantt fence should render as Unicode bar chart");
		assert.ok(text.includes("▓") || text.includes("█"), "gantt should draw Unicode bars");
		assert.ok(text.includes("Quota") && text.includes("GPU"), "pie chart inside list should render");
		assert.ok(text.includes("Ready") && text.includes("Done"), "stateDiagram-v2 inside ```markdown card should render");
		assert.ok(!text.includes("Ready --> Done"), "stateDiagram-v2 inside ```markdown card should be rendered, not raw source");

		// Clicking raw/diagram toggle on the first mermaid card switches between source and diagram.
		const mermaidRow = plainLines.findIndex(
			(l) => l.includes("mermaid (TD)") && l.includes("raw") && l.includes("⧉ copy"),
		);
		assert.ok(mermaidRow >= 0);
		const rawCol = visibleWidth(plainLines[mermaidRow]!.slice(0, plainLines[mermaidRow]!.indexOf("raw")));
		const copyCol = visibleWidth(plainLines[mermaidRow]!.slice(0, plainLines[mermaidRow]!.indexOf("⧉ copy")));

		md.handleMouse?.({ type: "press", button: "left", x: copyCol, y: mermaidRow } as TuiMouseEvent);
		md.handleMouse?.({ type: "click", button: "left", x: copyCol, y: mermaidRow } as TuiMouseEvent);
		await new Promise((r) => setTimeout(r, 10));
		assert.ok(copied.at(-1)?.includes("flowchart LR"), "copy should copy original Mermaid source");

		md.handleMouse?.({ type: "press", button: "left", x: rawCol, y: mermaidRow } as TuiMouseEvent);
		md.handleMouse?.({ type: "click", button: "left", x: rawCol, y: mermaidRow } as TuiMouseEvent);
		const afterRaw = plain(md.render(64));
		assert.ok(afterRaw.join("\n").includes("flowchart LR"), "raw view should display original source");
		const diagramRow = afterRaw.findIndex((l) => l.includes("╭─ mermaid ") && l.includes("diagram"));
		assert.ok(diagramRow >= 0, "raw view header should expose diagram toggle button");

		const diagramCol = visibleWidth(
			afterRaw[diagramRow]!.slice(0, afterRaw[diagramRow]!.indexOf("diagram")),
		);
		md.handleMouse?.({ type: "press", button: "left", x: diagramCol, y: diagramRow } as TuiMouseEvent);
		md.handleMouse?.({ type: "click", button: "left", x: diagramCol, y: diagramRow } as TuiMouseEvent);
		const afterBack = plain(md.render(64)).join("\n");
		assert.ok(afterBack.includes("mermaid (TD)"), "toggling back should restore rendered diagram");

		// Width safety across narrow and wide viewports.
		for (const width of [20, 32, 48, 64, 80, 110]) {
			const lines = md.render(width);
			for (const line of lines) {
				assert.ok(
					visibleWidth(line) <= width,
					`mermaid line width ${visibleWidth(line)} exceeded viewport ${width}: ${stripTerminalSequences(line)}`,
				);
			}
		}
	} finally {
		uninstall();
	}
});

test("mermaid preserves outer message background and protects pre-rendered plain diagrams from pillBg", () => {
	const config: MarkdownRenderConfig = { ...DEFAULT_CONFIG };
	const pillBg = "\x1b[48;2;28;32;51m";
	const outerBg = "\x1b[48;2;214;225;241m";
	const uninstall = installMarkdownPatch({
		getConfig: () => config,
		getPillBgAnsi: () => pillBg,
		isFullscreen: () => true,
	});
	try {
		bumpRenderVersion();
		const md = new Markdown(
			["```mermaid", "flowchart TD", "  A[Start] --> B[End]", "```"].join("\n"),
			0,
			0,
			createTestTheme(),
			{
				bgColor: (t) => `${outerBg}${t}\x1b[49m`,
			},
		);
		const lines = md.render(60);
		assert.ok(!lines.join("\n").includes("\x1b[0m"), "mermaid diagram must not emit full SGR reset under outer bg");
		for (const line of lines) {
			const inner = line.slice(outerBg.length, -"\x1b[49m".length);
			assert.ok(!inner.includes("\x1b[49m"), `mermaid interior must not reset outer bg: ${JSON.stringify(line)}`);
		}

		// Pre-rendered plain box-drawing paragraph (e.g. pi-cc-extensions grok-mermaid) must not get inline code pills.
		const preRenderedPlain = [
			"`┌───────┐     ┌─────┐`  ",
			"`│ Start │ ──► │ End │`  ",
			"`└───────┘     └─────┘`",
		].join("\n");
		const plainMd = new Markdown(preRenderedPlain, 0, 0, createTestTheme());
		const plainRendered = plainMd.render(60);
		assert.ok(
			!plainRendered.join("\n").includes(pillBg),
			"pre-rendered diagram lines must not receive inlineCodePills background",
		);
		assert.ok(plain(plainRendered).join("\n").includes("│ Start │ ──► │ End │"));
	} finally {
		uninstall();
	}
});

test("stripRedundantMermaidWarnings removes stale Pi fallback warnings after fences when diagram is renderable", () => {
	// Matches exact format emitted by Pi's mermaidMarkdownTransformer:
	// `${token.raw}\n${codeSpan(styledWarning)}  \n` (blank line between closing fence and warning).
	const input = [
		"```mermaid",
		"flowchart LR",
		"  A[API Gateway] --> B[Auth Service] --> C[Order Service] --> D[Audit Log]",
		"```",
		"",
		"`\x1b[33mMermaid diagram not rendered: needs 96 columns, 64 available\x1b[39m`  ",
		"",
		"后续正文。",
	].join("\n");

	const cleaned = stripRedundantMermaidWarnings(input, 64);
	assert.ok(!cleaned.includes("Mermaid diagram not rendered"), "stale warning should be stripped");
	assert.ok(cleaned.includes("```mermaid") && cleaned.includes("后续正文。"));

	// Keep warning if the preceding diagram genuinely cannot be parsed/rendered.
	const broken = [
		"```mermaid",
		"not_a_real_diagram ???",
		"```",
		"",
		"`Mermaid diagram not rendered: syntax error`  ",
	].join("\n");
	assert.equal(stripRedundantMermaidWarnings(broken, 64), broken);

	// Wide fan-out TD diagram that fits after auto-reflowing to LR should also strip stale warning.
	const wideTd = [
		"```mermaid",
		"flowchart TD",
		'  subgraph G1["Group 1 (Block A)"]',
		'    A1["Step 1A"] --> B1["Step 1B"]',
		"  end",
		'  subgraph G2["Group 2 (Block B)"]',
		'    A2["Step 2A"] --> B2["Step 2B"]',
		"  end",
		'  subgraph G3["Group 3 (Block C)"]',
		'    A3["Step 3A"] --> B3["Step 3B"]',
		"  end",
		'  subgraph G4["Group 4 (Block D)"]',
		'    A4["Step 4A"] --> B4["Step 4B"]',
		"  end",
		'  B1 --> OUT["Merge"]',
		"  B2 --> OUT",
		"  B3 --> OUT",
		"  B4 --> OUT",
		"```",
		"",
		"`\x1b[33mMermaid diagram not rendered: needs 90 columns, 64 available\x1b[39m`  ",
		"",
		"后文。",
	].join("\n");
	const cleanedTd = stripRedundantMermaidWarnings(wideTd, 64);
	assert.ok(!cleanedTd.includes("Mermaid diagram not rendered"), "reflowable TD warning should be stripped");
	assert.ok(cleanedTd.includes("后文。"));
});

test("mermaid auto-reflows wide fan-out TD flowcharts to LR and reports minimum neededWidth", () => {
	const config: MarkdownRenderConfig = { ...DEFAULT_CONFIG, images: "off" };
	const uninstall = installMarkdownPatch({
		getConfig: () => config,
		getPillBgAnsi: () => "",
		isFullscreen: () => true,
	});
	try {
		bumpRenderVersion();
		const wideTdSrc = [
			"```mermaid",
			"flowchart TD",
			'  subgraph G1["Group 1 (Block A)"]',
			'    A1["Step 1A"] --> B1["Step 1B"]',
			"  end",
			'  subgraph G2["Group 2 (Block B)"]',
			'    A2["Step 2A"] --> B2["Step 2B"]',
			"  end",
			'  subgraph G3["Group 3 (Block C)"]',
			'    A3["Step 3A"] --> B3["Step 3B"]',
			"  end",
			'  subgraph G4["Group 4 (Block D)"]',
			'    A4["Step 4A"] --> B4["Step 4B"]',
			"  end",
			'  B1 --> OUT["Merge"]',
			"  B2 --> OUT",
			"  B3 --> OUT",
			"  B4 --> OUT",
			"```",
		].join("\n");

		const md = new Markdown(wideTdSrc, 0, 0, createTestTheme());
		// At width 64, TD is too wide (4 side-by-side subgraphs), while LR stacks them vertically and fits.
		const rendered64 = plain(md.render(64)).join("\n");
		assert.ok(rendered64.includes("mermaid (LR)"), "wide TD diagram should auto-reflow to LR");
		assert.ok(rendered64.includes("Group 1") && rendered64.includes("Merge"));
		for (const line of md.render(64)) {
			assert.ok(visibleWidth(line) <= 64, `reflowed LR line exceeded 64 cols: ${stripTerminalSequences(line)}`);
		}

		// When even LR exceeds viewport width, title should report the smaller LR width rather than wider TD width.
		const rendered40 = plain(md.render(40)).join("\n");
		const colsMatch = /mermaid · (\d+) cols/.exec(rendered40);
		assert.ok(colsMatch, "too-wide fallback should show needed columns");
		assert.ok(Number(colsMatch[1]) < 60, `expected smaller LR neededWidth (<60), got ${colsMatch[1]}`);
	} finally {
		uninstall();
	}
});

test("preprocessMarkdownMath does not split single-line $$...$$ blocks across list items or paragraphs", () => {
	const config: MarkdownRenderConfig = { ...DEFAULT_CONFIG };
	const uninstall = installMarkdownPatch({
		getConfig: () => config,
		getPillBgAnsi: () => "",
		isFullscreen: () => true,
	});
	try {
		bumpRenderVersion();
		const rawMd = [
			String.raw`1. **规格化数（Normal，$e \neq 0$）**：默认带隐含整数 \`1.\``,
			String.raw`   $$V = (-1)^s \times 2^{\,e - \text{bias}} \times \left(1 + \frac{m}{2^M}\right)$$`,
			"",
			String.raw`2. **非规格化数（Subnormal，$e = 0$）**：隐含位切为 \`0.\``,
			String.raw`   $$V = (-1)^s \times 2^{\,1 - \text{bias}} \times \left(0 + \frac{m}{2^M}\right)$$`,
			"",
			String.raw`两块公式中间还有带空格的行内公式 $ x + y = z $。`,
			"",
			String.raw`$$a^2 + b^2 = c^2$$`,
		].join("\n");

		const preprocessed = preprocessMarkdownMath(rawMd);
		assert.ok(
			preprocessed.includes(String.raw`   $$V = (-1)^s \times 2^{\,e - \text{bias}} \times \left(1 + \frac{m}{2^M}\right)$$`),
			"first single-line $$...$$ must stay intact on one line",
		);
		assert.ok(
			preprocessed.includes(String.raw`   $$V = (-1)^s \times 2^{\,1 - \text{bias}} \times \left(0 + \frac{m}{2^M}\right)$$`),
			"second single-line $$...$$ must stay intact on one line",
		);
		assert.ok(preprocessed.includes("$x + y = z$"), "spaced inline math between single-line $$ blocks must normalize");

		const md = new Markdown(preprocessed, 0, 0, createTestTheme());
		const rendered = plain(md.render(100)).join("\n");
		assert.ok(!rendered.includes("$$"), "no raw $$ delimiters should leak into rendered output");
		assert.ok(!rendered.includes("\\times") && !rendered.includes("\\frac"), "no raw LaTeX commands should leak");
		assert.ok(rendered.includes("e ≠ 0") && rendered.includes("e = 0"), "inline math in list items must render");
		assert.ok(rendered.includes("x + y = z"), "inline math between blocks must render");
		assert.ok(rendered.includes("a² + b² = c²"), "final display formula must render");
	} finally {
		uninstall();
	}
});

test("enhanced LaTeX normalizes extended commands, spaced inline math, mid-paragraph blocks, wide fallback, and fenced math cards", async () => {
	const config: MarkdownRenderConfig = { ...DEFAULT_CONFIG, maxMarkdownDepth: 1, images: "off" };
	const copied: string[] = [];
	const uninstall = installMarkdownPatch({
		getConfig: () => config,
		getPillBgAnsi: () => "\x1b[48;2;28;32;51m",
		isFullscreen: () => true,
		copy: async (text) => {
			copied.push(text);
		},
		requestRender: () => {},
		feedbackMs: 50,
	});
	try {
		bumpRenderVersion();

		// Unit checks on renderEnhancedLatex for extended commands & unknown macro fallback.
		const extInline = renderEnhancedLatex(
			String.raw`\mathbb{E}[X] \coloneqq \sum_{k=0}^{n} {n \choose k} p^k \implies \textcolor{red}{f(x)} \xrightarrow{n\to\infty} \mathbb{1}_{A}`,
			{ display: false },
		);
		assert.ok(extInline && !extInline.is2D);
		assert.ok(extInline.text.includes("𝔼") && extInline.text.includes("≔") && extInline.text.includes("⇒"));
		assert.ok(extInline.text.includes("𝟙"));
		assert.ok(!extInline.text.includes("\\implies") && !extInline.text.includes("\\textcolor"));

		const withTagAndBreak = renderEnhancedLatex(
			String.raw`\begin{dcases} {a \over b}, & x > 0 \\[4pt] 0, & x \le 0 \end{dcases} \tag{1} \label{eq:one}`,
			{ display: true, maxWidth: 80 },
		);
		assert.ok(withTagAndBreak && withTagAndBreak.text.length > 0);
		assert.ok(withTagAndBreak.text.includes("(1)"));
		assert.ok(!withTagAndBreak.text.includes("\\tag") && !withTagAndBreak.text.includes("\\label"));

		const unknownMacro = renderEnhancedLatex(String.raw`\myCustomOp(x) + \alpha`, { display: false });
		assert.ok(unknownMacro && unknownMacro.text.includes("α") && unknownMacro.text.includes("myCustomOp"));

		// preprocessMarkdownMath normalizes spaced inline math & mid-paragraph blocks, while sparing currency & code.
		const rawMd = [
			"价格在 $ 50 到 $ 100 之间，但变量 $ x $ 与 $ x + y = z $ 是公式，行内代码 `$ a + b $` 保持原样。",
			"",
			"段内块级公式：$$",
			String.raw`\mathcal{L}(\theta) \triangleq \mathbb{E}_{x \sim p}\left[\frac{a + b + c + d}{e + f + g + h}\right] \tag{2}`,
			"$$",
			"",
			"```math",
			"$$",
			String.raw`\int_0^\infty e^{-x^2}\,dx = \frac{\sqrt{\pi}}{2}`,
			"$$",
			"```",
			"",
			"| 指标 | 公式 |",
			"| --- | --- |",
			String.raw`| 注意力 | $\text{softmax}\left(\frac{QK^\top}{\sqrt{d_k}}\right)V$ |`,
		].join("\n");

		const preprocessed = preprocessMarkdownMath(rawMd);
		assert.ok(preprocessed.includes("$ 50 到 $ 100"), "currency must not be turned into math");
		assert.ok(preprocessed.includes("`$ a + b $`"), "inline code must not be modified");
		assert.ok(preprocessed.includes("$x$") && preprocessed.includes("$x + y = z$"), "spaced inline math normalized");

		const md = new Markdown(preprocessed, 0, 0, createTestTheme()) as Markdown & {
			handleMouse?: (e: TuiMouseEvent) => { handled?: boolean; render?: boolean } | undefined;
		};
		const rendered80 = plain(md.render(80));
		const text80 = rendered80.join("\n");

		assert.ok(text80.includes("$ 50 到 $ 100"), "currency preserved in rendered output");
		assert.ok(text80.includes("≜") && text80.includes("𝔼") && text80.includes("(2)"), "display formula rendered");
		assert.ok(!text80.includes("\\triangleq") && !text80.includes("\\mathbb{E}"));
		assert.ok(text80.includes("╭─ math "), "fenced math block renders as preview card");
		assert.ok(text80.includes("∫") && text80.includes("∞") && text80.includes("π"), "fenced math renders symbols");
		assert.ok(!text80.includes("$$"), "outer $$ inside fenced math should be stripped in preview");
		assert.ok(text80.includes("softmax") && text80.includes("√"), "table inline math should render");

		// Clicking raw/preview toggle & copy on fenced math card (at active width 80).
		const mathRow = rendered80.findIndex(
			(l) => l.includes("╭─ math ") && l.includes("raw") && l.includes("⧉ copy"),
		);
		assert.ok(mathRow >= 0);
		const rawCol = visibleWidth(rendered80[mathRow]!.slice(0, rendered80[mathRow]!.indexOf("raw")));
		const copyCol = visibleWidth(rendered80[mathRow]!.slice(0, rendered80[mathRow]!.indexOf("⧉ copy")));

		md.handleMouse?.({ type: "press", button: "left", x: copyCol, y: mathRow } as TuiMouseEvent);
		md.handleMouse?.({ type: "click", button: "left", x: copyCol, y: mathRow } as TuiMouseEvent);
		await new Promise((r) => setTimeout(r, 10));
		assert.ok(copied.at(-1)?.includes("\\int_0^\\infty"), "math card copy should copy original TeX");

		md.handleMouse?.({ type: "press", button: "left", x: rawCol, y: mathRow } as TuiMouseEvent);
		md.handleMouse?.({ type: "click", button: "left", x: rawCol, y: mathRow } as TuiMouseEvent);
		const afterRaw = plain(md.render(80)).join("\n");
		assert.ok(afterRaw.includes("\\int_0^\\infty") && afterRaw.includes("preview"));

		// Narrow width: wide 2D display formula degrades cleanly to compact wrapped Unicode instead of raw LaTeX.
		const narrowLines = md.render(34);
		const narrowText = plain(narrowLines).join("\n");
		assert.ok(narrowText.includes("≜") && !narrowText.includes("\\triangleq"), "narrow viewport should still render math");
		for (const line of narrowLines) {
			assert.ok(visibleWidth(line) <= 34, `math narrow line exceeded 34 cols: ${stripTerminalSequences(line)}`);
		}
	} finally {
		uninstall();
	}
});

test("GitHub callouts and safe inline HTML render cleanly without touching inline code", () => {
	const config: MarkdownRenderConfig = { ...DEFAULT_CONFIG };
	const pillBg = "\x1b[48;2;28;32;51m";
	const semanticCalls: string[] = [];
	const uninstall = installMarkdownPatch({
		getConfig: () => config,
		getPillBgAnsi: () => pillBg,
		styleSemantic: (color, text) => {
			semanticCalls.push(color);
			return `\x1b[36m${text}\x1b[39m`;
		},
		isFullscreen: () => true,
	});
	try {
		bumpRenderVersion();
		const src = [
			"> [!TIP]",
			"> 按 <kbd>Ctrl+C</kbd> 取消，水分子是 H<sub>2</sub>O，面积是 x<sup>2</sup>。<br>第二行含行内代码 `<br>`。",
			"",
			"> [!CAUTION]",
			"> **危险操作**：删除前请备份。",
		].join("\n");

		const md = new Markdown(src, 0, 0, createTestTheme());
		const lines = md.render(72);
		const text = plain(lines).join("\n");
		const rawAnsi = lines.join("\n");

		assert.ok(text.includes("┃") && text.includes("Tip"), "TIP callout should render thick bar and label");
		assert.ok(text.includes("Caution"), "CAUTION callout should render label");
		assert.ok(!text.includes("[!TIP]") && !text.includes("[!CAUTION]"), "raw callout markers should be stripped");
		assert.ok(!text.includes("<kbd>") && text.includes("Ctrl+C") && rawAnsi.includes(pillBg), "<kbd> should render as styled code pill");
		assert.ok(text.includes("H₂O"), "<sub>2</sub> should render as Unicode subscript");
		assert.ok(text.includes("x²"), "<sup>2</sup> should render as Unicode superscript");
		assert.ok(text.includes("第二行含行内代码 <br>"), "inline code `<br>` must remain literal");
		assert.ok(semanticCalls.includes("success") && semanticCalls.includes("error"));

		for (const line of lines) {
			assert.ok(visibleWidth(line) <= 72, `callout line exceeded 72 cols: ${stripTerminalSequences(line)}`);
		}
	} finally {
		uninstall();
	}
});

test("feature toggles disable mermaid, math, and callouts independently and persist in config", () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-canvas-toggles-"));
	try {
		const file = join(dir, "config.json");
		saveConfig({ ...DEFAULT_CONFIG, mermaid: false, math: false, callouts: false }, file);
		const reloaded = loadConfig(file);
		assert.equal(reloaded.mermaid, false);
		assert.equal(reloaded.math, false);
		assert.equal(reloaded.callouts, false);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}

	const config: MarkdownRenderConfig = { ...DEFAULT_CONFIG, mermaid: false, math: false, callouts: false };
	const uninstall = installMarkdownPatch({
		getConfig: () => config,
		getPillBgAnsi: () => "",
		isFullscreen: () => true,
	});
	try {
		bumpRenderVersion();
		const src = [
			"```mermaid",
			"flowchart TD",
			"  A --> B",
			"```",
			"",
			"```math",
			String.raw`\alpha + \beta`,
			"```",
			"",
			"> [!NOTE]",
			"> Plain blockquote when callouts=false",
		].join("\n");
		const md = new Markdown(src, 0, 0, createTestTheme());
		const text = plain(md.render(72)).join("\n");
		assert.ok(!text.includes("╭─ mermaid "), "mermaid card should not render when mermaid=false");
		assert.ok(text.includes("A --> B"));
		assert.ok(text.includes("\\alpha + \\beta"), "fenced math should stay raw code when math=false");
		assert.ok(text.includes("[!NOTE]"), "callout marker should stay plain blockquote when callouts=false");
	} finally {
		uninstall();
	}
});

test("graphics palette and shouldUseMathImage heuristics handle dark/light themes and formula complexity", () => {
	const darkPalette = resolveGraphicsPalette({
		getFgAnsi: (tok) =>
			tok === "text"
				? "\x1b[38;2;214;221;227m"
				: tok === "accent"
					? "\x1b[38;2;79;158;255m"
					: "",
		getBgAnsi: (tok) => (tok === "toolPendingBg" ? "\x1b[48;2;22;26;43m" : ""),
	});
	assert.equal(darkPalette.isDark, true);
	assert.equal(darkPalette.bg, "#161a2b");
	assert.equal(darkPalette.fg, "#d6dde3");

	const lightPalette = resolveGraphicsPalette({
		getFgAnsi: (tok) =>
			tok === "text"
				? "\x1b[38;2;30;37;42m"
				: tok === "accent"
					? "\x1b[38;2;0;88;173m"
					: "",
		getBgAnsi: (tok) => (tok === "toolPendingBg" ? "\x1b[48;2;238;242;247m" : ""),
	});
	assert.equal(lightPalette.isDark, false);
	assert.equal(lightPalette.fg, "#1e252a");

	setCapabilities({ images: "kitty", trueColor: true, hyperlinks: true });
	try {
		const simpleSrc = String.raw`a^2 + b^2 = c^2`;
		const simpleUnicode = renderEnhancedLatex(simpleSrc, { display: true, maxWidth: 100 });
		assert.equal(shouldUseMathImage(simpleSrc, simpleUnicode, "auto"), false);
		assert.equal(shouldUseMathImage(simpleSrc, simpleUnicode, "always"), true);
		assert.equal(shouldUseMathImage(simpleSrc, simpleUnicode, "off"), false);

		const hif4Src = String.raw`V_i = \mathrm{E6M2} \times 2^{\left(\{\mathrm{E1\_8}\}_{\lceil i/8 \rceil} + \{\mathrm{E1\_16}\}_{\lceil i/4 \rceil}\right)} \times \{\mathrm{S1P2}\}_i`;
		const hif4Unicode = renderEnhancedLatex(hif4Src, { display: true, maxWidth: 100 });
		assert.equal(shouldUseMathImage(hif4Src, hif4Unicode, "auto"), true);

		const cjkSrc = String.raw`Y = \underbrace{X}_{\text{输入}} \cdot W`;
		const cjkUnicode = renderEnhancedLatex(cjkSrc, { display: true, maxWidth: 100 });
		assert.equal(shouldUseMathImage(cjkSrc, cjkUnicode, "auto"), true);

		assert.equal(isClosedCodeFence("```mermaid\nflowchart TD\nA-->B\n```"), true);
		assert.equal(isClosedCodeFence("```mermaid\nflowchart TD\nA-->B"), false);
	} finally {
		resetCapabilitiesCache();
	}
});

test("Kitty inline image rendering upgrades complex display math and respects non-image fallback & nesting", () => {
	clearGraphicsCache();
	let config: MarkdownRenderConfig = { ...DEFAULT_CONFIG, images: "auto" };
	const uninstall = installMarkdownPatch({
		getConfig: () => config,
		getPillBgAnsi: () => "",
		isFullscreen: () => true,
	});
	try {
		const hif4Formula = String.raw`$$V_i = \mathrm{E6M2} \times 2^{\left(\{\mathrm{E1\_8}\}_{\lceil i/8 \rceil} + \{\mathrm{E1\_16}\}_{\lceil i/4 \rceil}\right)} \times \{\mathrm{S1P2}\}_i$$`;
		const simpleFormula = String.raw`$$a^2 + b^2 = c^2$$`;
		const quotedFormula = String.raw`> $$V_i = \mathrm{E6M2} \times 2^{a_{b}}$$`;
		const mdSrc = [hif4Formula, "", simpleFormula, "", quotedFormula].join("\n");

		setCapabilities({ images: "kitty", trueColor: true, hyperlinks: true });
		bumpRenderVersion();
		const md = new Markdown(preprocessMarkdownMath(mdSrc), 1, 0, createTestTheme());
		const lines = md.render(110);
		const joined = lines.join("\n");

		// Complex formula becomes a Kitty image; simple formula stays Unicode; quoted formula stays Unicode (no border corruption).
		const kittyLines = lines.filter((l) => l.includes("\x1b_G"));
		assert.equal(kittyLines.length, 1, "only top-level complex display formula should emit Kitty image in auto mode");
		assert.ok(kittyLines[0]!.startsWith("   \x1b_G"), "Kitty image line should preserve paddingX + indent");
		const colsMatch = /,c=(\d+)/.exec(kittyLines[0]!);
		assert.ok(colsMatch, "Kitty image should specify column count");
		assert.ok(Number(colsMatch[1]) < 80, `formula PNG should keep natural cell width, got c=${colsMatch[1]}`);
		assert.ok(plain(lines).join("\n").includes("a² + b² = c²"), "simple formula stays Unicode in auto mode");
		assert.ok(joined.includes("│"), "blockquote formula remains intact inside blockquote border");

		// `always` mode upgrades simple display formula too.
		config = { ...DEFAULT_CONFIG, images: "always" };
		bumpRenderVersion();
		const alwaysLines = md.render(110);
		const alwaysKitty = alwaysLines.filter((l) => l.includes("\x1b_G"));
		assert.equal(alwaysKitty.length, 2, "always mode upgrades both top-level display formulas");

		// Non-image terminal gracefully falls back to Unicode with zero Kitty sequences.
		setCapabilities({ images: null, trueColor: true, hyperlinks: true });
		bumpRenderVersion();
		const fallbackLines = md.render(110);
		assert.ok(!fallbackLines.some((l) => l.includes("\x1b_G")), "non-image terminal must not emit Kitty escapes");
		assert.ok(plain(fallbackLines).join("\n").includes("E6M2"));
	} finally {
		resetCapabilitiesCache();
		uninstall();
	}
});

test("Kitty inline image rendering upgrades wide CJK Mermaid via async worker and supports raw/image toggle & copy", async () => {
	clearGraphicsCache();
	let config: MarkdownRenderConfig = { ...DEFAULT_CONFIG, images: "auto" };
	const copied: string[] = [];
	let rerenderCount = 0;
	let resolveReady: (() => void) | undefined;
	const readyPromise = new Promise<void>((r) => {
		resolveReady = r;
	});

	const uninstall = installMarkdownPatch({
		getConfig: () => config,
		getPillBgAnsi: () => "",
		isFullscreen: () => true,
		copy: async (text) => {
			copied.push(text);
		},
		requestRender: () => {
			rerenderCount++;
			resolveReady?.();
		},
		feedbackMs: 50,
	});

	const wideCjkMermaid = [
		"```mermaid",
		"flowchart TD",
		'  subgraph G1["Group 1 (16 elements)"]',
		'    A1["16x FP4 尾数"] --> S1["1x FP8 局部缩放"]',
		"  end",
		'  subgraph G2["Group 2 (16 elements)"]',
		'    A2["16x FP4 尾数"] --> S2["1x FP8 局部缩放"]',
		"  end",
		'  subgraph G3["Group 3 (16 elements)"]',
		'    A3["16x FP4 尾数"] --> S3["1x FP8 局部缩放"]',
		"  end",
		'  subgraph G4["Group 4 (16 elements)"]',
		'    A4["16x FP4 尾数"] --> S4["1x FP8 局部缩放"]',
		"  end",
		'  S1 --> G["FP32 全局缩放"]',
		"  S2 --> G",
		"  S3 --> G",
		"  S4 --> G",
		"```",
	].join("\n");

	const compactMermaid = [
		"```mermaid",
		"flowchart TD",
		'  A["E6M2"] --> B["E1_16"] --> C["E1_8"] --> D["S1P2"]',
		"```",
	].join("\n");

	try {
		setCapabilities({ images: "kitty", trueColor: true, hyperlinks: true });
		bumpRenderVersion();

		const md = new Markdown(wideCjkMermaid, 0, 0, createTestTheme()) as Markdown & {
			handleMouse?: (e: TuiMouseEvent) => { handled?: boolean; render?: boolean } | undefined;
		};

		// First render either hits disk cache immediately (`ready`) or queues worker (`pending`).
		let lines = md.render(100);
		if (!lines.some((l) => l.includes("\x1b_G"))) {
			assert.ok(plain(lines).join("\n").includes("mermaid · rendering…"), "async CJK mermaid shows rendering placeholder");
			await Promise.race([
				readyPromise,
				new Promise((_, rej) => {
					const t = setTimeout(() => rej(new Error("timed out waiting for async mermaid PNG")), 15000);
					t.unref();
				}),
			]);
			assert.ok(rerenderCount >= 1, "onReady should trigger requestRender");
			lines = md.render(100);
		}

		const plainLines = plain(lines);
		const joinedPlain = plainLines.join("\n");
		assert.ok(lines.some((l) => l.includes("\x1b_G")), "wide CJK mermaid should render as Kitty image");
		assert.ok(joinedPlain.includes("╭─ mermaid (img) "), "image card header should indicate mermaid (img)");

		// Click `⧉ copy` and `raw` toggle on the image card header.
		const headerRow = plainLines.findIndex(
			(l) => l.includes("╭─ mermaid (img) ") && l.includes("raw") && l.includes("⧉ copy"),
		);
		assert.ok(headerRow >= 0, "mermaid (img) header should expose raw & copy buttons");
		const rawCol = visibleWidth(plainLines[headerRow]!.slice(0, plainLines[headerRow]!.indexOf("raw")));
		const copyCol = visibleWidth(plainLines[headerRow]!.slice(0, plainLines[headerRow]!.indexOf("⧉ copy")));

		md.handleMouse?.({ type: "press", button: "left", x: copyCol, y: headerRow } as TuiMouseEvent);
		md.handleMouse?.({ type: "click", button: "left", x: copyCol, y: headerRow } as TuiMouseEvent);
		await new Promise((r) => setTimeout(r, 10));
		assert.ok(copied.at(-1)?.includes('subgraph G1["Group 1 (16 elements)"]'), "copy should copy raw Mermaid source");

		md.handleMouse?.({ type: "press", button: "left", x: rawCol, y: headerRow } as TuiMouseEvent);
		md.handleMouse?.({ type: "click", button: "left", x: rawCol, y: headerRow } as TuiMouseEvent);
		const rawView = md.render(100);
		assert.ok(!rawView.some((l) => l.includes("\x1b_G")), "raw view should hide Kitty image");
		assert.ok(plain(rawView).join("\n").includes("image"), "raw view should expose image toggle button");

		// Compact mermaid stays crisp Unicode in `auto` mode, and upgrades to Kitty PNG in `always` mode.
		const compactMd = new Markdown(compactMermaid, 0, 0, createTestTheme());
		const compactAuto = compactMd.render(100);
		assert.ok(!compactAuto.some((l) => l.includes("\x1b_G")), "compact mermaid stays Unicode in auto mode");
		assert.ok(plain(compactAuto).join("\n").includes("╭─ mermaid "));

		config = { ...DEFAULT_CONFIG, images: "always" };
		bumpRenderVersion();
		const compactAlways = compactMd.render(100);
		assert.ok(compactAlways.some((l) => l.includes("\x1b_G")), "compact mermaid renders as Kitty image in always mode");
		assert.ok(plain(compactAlways).join("\n").includes("╭─ mermaid (img) "));
	} finally {
		resetCapabilitiesCache();
		uninstall();
	}
});

test("math and mermaid image cell dimensions are DPI-invariant across 1x logical and 2x Retina cells and disk cache hits", () => {
	const prevCell = getCellDimensions();
	const palette = resolveGraphicsPalette();
	const tex = String.raw`\sum_{i=1}^{64} A_i B_i = \underbrace{(S_{\mathrm{E6M2}}^A \cdot S_{\mathrm{E6M2}}^B)}_{\text{提到最外面}} \times 2^{e_{2,g}^A + e_{2,g}^B}`;
	const wideMermaid = [
		"flowchart TD",
		'  subgraph G1["Group 1"]',
		'    A1["16-elem INT MAC"] --> B1["INT Sum"] --> M1["Multiplier #1"]',
		'    S1["E4M3 Scale #1"] --> M1',
		"  end",
		'  subgraph G2["Group 2"]',
		'    A2["16-elem INT MAC"] --> B2["INT Sum"] --> M2["Multiplier #2"]',
		'    S2["E4M3 Scale #2"] --> M2',
		"  end",
		'  subgraph G3["Group 3"]',
		'    A3["16-elem INT MAC"] --> B3["INT Sum"] --> M3["Multiplier #3"]',
		'    S3["E4M3 Scale #3"] --> M3',
		"  end",
		'  subgraph G4["Group 4"]',
		'    A4["16-elem INT MAC"] --> B4["INT Sum"] --> M4["Multiplier #4"]',
		'    S4["E4M3 Scale #4"] --> M4',
		"  end",
		'  M1 --> ADD["FP Adder Tree"]',
		"  M2 --> ADD",
		"  M3 --> ADD",
		"  M4 --> ADD",
	].join("\n");

	try {
		setCapabilities({ images: "kitty", trueColor: true, hyperlinks: true });

		// 1x logical fallback (9x18)
		clearGraphicsCache();
		setCellDimensions({ widthPx: 9, heightPx: 18 });
		const math1x = renderMathImage(tex, { maxWidthCells: 120, palette });
		const mermaid1x = renderMermaidImage(wideMermaid, "mermaid", { maxWidthCells: 120, palette });
		assert.equal(math1x.status, "ready");
		assert.equal(mermaid1x.status, "ready");

		// 2x Retina physical pixels (20x40, as reported by Rex/Kitty/Ghostty via CSI 16t)
		clearGraphicsCache();
		setCellDimensions({ widthPx: 20, heightPx: 40 });
		const math2x = renderMathImage(tex, { maxWidthCells: 120, palette });
		const mermaid2x = renderMermaidImage(wideMermaid, "mermaid", { maxWidthCells: 120, palette });
		assert.equal(math2x.status, "ready");
		assert.equal(mermaid2x.status, "ready");

		// Must not shrink by half on Retina: columns/rows should match 1x closely and fill wide cards.
		assert.ok(Math.abs(math2x.columns - math1x.columns) <= 2, `math cols ${math2x.columns} vs ${math1x.columns}`);
		assert.ok(Math.abs(math2x.rows - math1x.rows) <= 1, `math rows ${math2x.rows} vs ${math1x.rows}`);
		assert.ok(math2x.columns >= 36 && math2x.rows >= 4, `math should render legibly large, got ${math2x.columns}x${math2x.rows}`);
		assert.equal(mermaid2x.columns, 120, "wide 4-group mermaid should use full available card width");
		assert.equal(mermaid1x.columns, 120, "wide 4-group mermaid should use full available card width at 1x");

		// Disk cache hit (after clearing memory cache) must preserve identical cell dimensions.
		clearGraphicsCache();
		const mathDisk = renderMathImage(tex, { maxWidthCells: 120, palette });
		const mermaidDisk = renderMermaidImage(wideMermaid, "mermaid", { maxWidthCells: 120, palette });
		assert.equal(mathDisk.status, "ready");
		assert.equal(mermaidDisk.status, "ready");
		assert.equal(mathDisk.columns, math2x.columns);
		assert.equal(mathDisk.rows, math2x.rows);
		assert.equal(mermaidDisk.columns, mermaid2x.columns);
		assert.equal(mermaidDisk.rows, mermaid2x.rows);

		// Horizontal resize (e.g. toggling Rex sidebar) must hit memory cache synchronously
		// with the exact same Kitty imageId and never revert to `pending`.
		const extractId = (line: string) => /i=(\d+)/.exec(line)?.[1];
		const idMathWide = extractId(mathDisk.lines[0]!);
		const idMermaidWide = extractId(mermaidDisk.lines[0]!);
		let asyncTriggered = false;
		const mathNarrow = renderMathImage(tex, { maxWidthCells: 82, palette });
		const mermaidNarrow = renderMermaidImage(wideMermaid, "mermaid", {
			maxWidthCells: 82,
			palette,
			onReady: () => {
				asyncTriggered = true;
			},
		});
		assert.equal(mathNarrow.status, "ready");
		assert.equal(mermaidNarrow.status, "ready");
		assert.equal(asyncTriggered, false, "resizing an already-cached Mermaid image must not re-queue async worker");
		assert.equal(extractId(mathNarrow.lines[0]!), idMathWide, "math imageId must stay stable across resize");
		assert.equal(extractId(mermaidNarrow.lines[0]!), idMermaidWide, "mermaid imageId must stay stable across resize");
		assert.equal(mermaidNarrow.columns, 82, "wide mermaid should scale down cleanly to narrowed width");
	} finally {
		setCellDimensions(prevCell);
		resetCapabilitiesCache();
	}
});

test("fullscreen pins the visible code header and copies only its block across cached scrolls", async () => {
	const { renderLayoutFrame } = await import(new URL("./layout.js", import.meta.resolve("@earendil-works/pi-tui")).href);
	const copied: string[] = [];
	const uninstall = installMarkdownPatch({
		getConfig: () => DEFAULT_CONFIG,
		getPillBgAnsi: () => "",
		isFullscreen: () => true,
		copy: async (code) => { copied.push(code); },
		feedbackMs: 10,
	});
	try {
		const code = Array.from({ length: 30 }, (_, i) => `print(${i})`).join("\n");
		const first = new Markdown("```python\nprint('first')\n```", 1, 0, createTestTheme());
		const md = new Markdown(`\`\`\`\`markdown\n\`\`\`python\n${code}\n\`\`\`\n\`\`\`\`\n\nnext message\n\nmore\n\nend`, 1, 0, createTestTheme());
		const doc = new Container();
		const messages = new Container();
		doc.addChild(messages);
		messages.addChild(first);
		messages.addChild(md);
		const view = new ScrollView(doc, { primary: true });
		const width = 64;
		const tui = Object.create(TuiAltScreen.prototype);
		tui.hasOverlay = () => false;
		let frame = renderLayoutFrame(view, width, 5, () => {});
		const lines = doc.render(view.getContentWidth(width));
		const header = lines.findLastIndex((l) => l.includes("python"));
		assert.ok(header > 0);
		const paint = (row: number) => {
			view.scrollTo(row);
			frame = renderLayoutFrame(view, width, 5, () => {}, frame.renderCache);
			return tui.applySelection(frame.lines, frame)[0] as string;
		};
		assert.match(paint(header), /python/);
		const top = header + 12;
		const pinned = paint(top);
		assert.match(pinned, /python/);
		assert.match(frame.lines[0], /print\(11\)/);
		const x = visibleWidth(pinned.slice(0, pinned.indexOf("⧉ copy")));
		const mouse = (type: string, y = top) => doc.handleMouse({
			type, x, y, width: view.getContentWidth(width), button: "left",
		} as TuiMouseEvent);
		assert.ok(mouse("press"));
		mouse("release");

		// pi-cc-extensions paints its sticky user prompt after search highlights.
		const prompt = "user prompt [click to jump]";
		const withPrompt = [prompt, ...frame.lines.slice(1)];
		tui.terminal = { columns: width };
		const point = (row: number, col: number) => ({ scrollView: view, row, col });
		tui.selectionAnchor = point(top + 1, 3);
		tui.selectionFocus = point(top + 1, 10);
		assert.doesNotMatch(tui.applySelection(withPrompt, frame)[1], /python/);
		assert.equal(mouse("press", top + 1), undefined);

		// A selection elsewhere, or a click with no selected text, must not hide copy.
		tui.selectionAnchor = point(top + 3, 3);
		tui.selectionFocus = point(top + 3, 10);
		assert.match(tui.applySelection(withPrompt, frame)[1], /python/);
		tui.selectionFocus = tui.selectionAnchor;
		const screen = tui.applySelection(withPrompt, frame);
		assert.equal(screen[0], prompt);
		assert.match(screen[1], /python/);
		assert.equal(mouse("press"), undefined);
		assert.ok(mouse("press", top + 1));
		mouse("release", top + 1);
		mouse("click", top + 1);
		await Promise.resolve();
		assert.deepEqual(copied, [code]);
		assert.doesNotMatch(paint(header + 31), /python/);
		assert.equal(mouse("press"), undefined);
		assert.match(paint(lines.findIndex((l) => l.includes("next message"))), /next message/);
	} finally {
		uninstall();
	}
});

test("ScrollView resize anchor keeps scrolled-up reading position pinned when terminal width changes", () => {
	const config: MarkdownRenderConfig = { ...DEFAULT_CONFIG, images: "off" };
	const uninstall = installMarkdownPatch({
		getConfig: () => config,
		getPillBgAnsi: () => "",
		isFullscreen: () => true,
	});

	const paragraphs = Array.from(
		{ length: 24 },
		(_, idx) =>
			`### Section ${idx + 1}\n\n` +
			`第 ${idx + 1} 节详细说明：这是一个足够长的中文和 English 混合段落，用于在窗口变窄（例如打开 Rex 左侧边栏）时自动发生多行换行，从而检验滚动位置是否会大幅漂移。`,
	);
	const doc = [
		...paragraphs.slice(0, 14),
		"## 二、HiF4 (块大小 64 → 64 长度刚好 1 整块)",
		"",
		"顶层 E6M2 全部提到最外面当公因式，里面的 L3、L2 全是纯移位。",
		"",
		...paragraphs.slice(14),
	].join("\n\n");

	try {
		bumpRenderVersion();
		const md = new Markdown(doc, 1, 0, createTestTheme());
		const sv = new ScrollView(md, { follow: "end", primary: true });
		const viewportHeight = 20;

		const layoutAt = (width: number): string[] => {
			const contentWidth = sv.getContentWidth(width);
			const lines = md.render(contentWidth);
			sv.updateLayout(lines.length, viewportHeight, () => {});
			return lines;
		};

		// 1. Initial wide layout (120 cols): scroll up so `二、HiF4` is at the top of the viewport.
		const wideLines = layoutAt(120);
		const targetRowWide = wideLines.findIndex((l) => stripTerminalSequences(l).includes("二、HiF4"));
		assert.ok(targetRowWide > 20, `expected target heading below top, got row ${targetRowWide}`);
		sv.scrollTo(targetRowWide);
		assert.equal(sv.isFollowingEnd, false);

		// 2. Narrow viewport to 72 cols (simulating opening Rex's left sidebar).
		const narrowLines = layoutAt(72);
		const targetRowNarrow = narrowLines.findIndex((l) => stripTerminalSequences(l).includes("二、HiF4"));
		assert.ok(
			targetRowNarrow > targetRowWide + 10,
			`expected lines above target to wrap significantly (${targetRowWide} -> ${targetRowNarrow})`,
		);
		assert.equal(
			sv.scrollTop,
			targetRowNarrow,
			`viewport should remain anchored to 二、HiF4 (${targetRowNarrow}), got scrollTop=${sv.scrollTop}`,
		);

		// 3. Widen back to 120 cols (closing Rex's left sidebar): should return cleanly to targetRowWide.
		layoutAt(120);
		assert.equal(sv.scrollTop, targetRowWide, "closing sidebar should restore exact anchor row");

		// 4. When following end (at bottom), resizing keeps viewport pinned to the bottom.
		sv.scrollToEnd();
		assert.equal(sv.isFollowingEnd, true);
		const narrowAfterBottom = layoutAt(72);
		assert.equal(sv.isFollowingEnd, true);
		assert.equal(sv.scrollTop, Math.max(0, narrowAfterBottom.length - viewportHeight));
	} finally {
		uninstall();
	}
});

test("ScrollView widening near end does not jump to bottom when prevScrollTop exceeds new maxScrollTop", () => {
	const config: MarkdownRenderConfig = { ...DEFAULT_CONFIG, images: "off" };
	const uninstall = installMarkdownPatch({
		getConfig: () => config,
		getPillBgAnsi: () => "",
		isFullscreen: () => true,
	});

	const paragraphs = Array.from(
		{ length: 30 },
		(_, idx) =>
			`### Section ${idx + 1}\n\n` +
			`第 ${idx + 1} 节内容：这是一段包含足够多中文字符和 English identifiers 的长段落，用于让窄窗口产生明显更多的折行高度，从而在关闭侧边栏恢复宽屏时触发旧 scrollTop 大于新 maxScrollTop 的边界条件。`,
	);
	const doc = [
		...paragraphs.slice(0, 24),
		"## Target Near End Anchor",
		"",
		"这一行位于整个会话靠近结尾的位置，但距离底部还有两屏左右的距离。",
		"",
		...paragraphs.slice(24),
	].join("\n\n");

	try {
		bumpRenderVersion();
		const md = new Markdown(doc, 1, 0, createTestTheme());
		const sv = new ScrollView(md, { follow: "end", primary: true });
		const viewportHeight = 20;

		const layoutAt = (width: number): string[] => {
			const contentWidth = sv.getContentWidth(width);
			const lines = md.render(contentWidth);
			sv.updateLayout(lines.length, viewportHeight, () => {});
			return lines;
		};

		// Start wide, scroll near the end (not at bottom).
		const wideLines = layoutAt(130);
		const targetRowWide = wideLines.findIndex((l) =>
			stripTerminalSequences(l).includes("Target Near End Anchor"),
		);
		const wideMaxScrollTop = wideLines.length - viewportHeight;
		assert.ok(
			targetRowWide > 0 && targetRowWide < wideMaxScrollTop - 10,
			`expected target near end but well above bottom (target=${targetRowWide}, max=${wideMaxScrollTop})`,
		);
		sv.scrollTo(targetRowWide);
		assert.equal(sv.isFollowingEnd, false);

		// Narrow (open sidebar): total height grows significantly so narrow targetRow > wideMaxScrollTop.
		const narrowLines = layoutAt(68);
		const targetRowNarrow = narrowLines.findIndex((l) =>
			stripTerminalSequences(l).includes("Target Near End Anchor"),
		);
		assert.ok(
			targetRowNarrow >= wideMaxScrollTop,
			`test precondition: narrow targetRow (${targetRowNarrow}) must >= wideMaxScrollTop (${wideMaxScrollTop})`,
		);
		assert.equal(sv.scrollTop, targetRowNarrow);
		assert.equal(sv.isFollowingEnd, false);

		// Simulate user scrolling 1 line while narrow (invalidates any resize burst so widening
		// must anchor freshly from narrow lines, just like reading for a while before closing sidebar).
		sv.scrollTo(targetRowNarrow + 1);
		assert.equal(sv.isFollowingEnd, false);

		// Widen back (close sidebar): original.updateLayout clamps prevScrollTop to wideMaxScrollTop
		// and would set followingEnd=true; our anchor must NOT jump to bottom!
		layoutAt(130);
		assert.equal(sv.isFollowingEnd, false, "widening must not re-engage followingEnd");
		assert.ok(
			Math.abs(sv.scrollTop - (targetRowWide + 1)) <= 2,
			`expected scrollTop near ${targetRowWide + 1}, got ${sv.scrollTop} (max=${wideMaxScrollTop})`,
		);
	} finally {
		uninstall();
	}
});

test("ScrollView resize anchor handles split-diff <-> unified-diff transitions near end and CJK wrap boundaries", () => {
	const config: MarkdownRenderConfig = { ...DEFAULT_CONFIG, images: "off" };
	const uninstall = installMarkdownPatch({
		getConfig: () => config,
		getPillBgAnsi: () => "",
		isFullscreen: () => true,
	});

	// Custom component that renders a long preamble + a side-by-side split diff at wide widths
	// and a unified wrapped diff at narrow widths (matching real pi edit/diff tool output).
	const buildLines = (width: number): string[] => {
		const lines: string[] = [];
		const repeat = width < 100 ? 4 : 2;
		for (let i = 0; i < 60; i++) {
			for (let r = 0; r < repeat; r++) {
				lines.push(`Preamble block ${i} line ${r}: background discussion before the diff section.`);
			}
		}
		if (width >= 100) {
			lines.push(
				" 753 │     bf16_qkv_bytes = s_local * heads * head_dim * 2               │   753 │     bf16_qkv_bytes = s_local * heads * head_dim * 2",
			);
			lines.push(
				" 754 │     assert wire_bytes[0] < bf16_qkv_bytes * 0.60                  │ ▌ 754 │     assert wire_bytes[0] == s_local * heads *",
			);
			lines.push(
				"     │                                                                   │ ▌     │ recorded_record_bytes[0]",
			);
			lines.push(
				"     │                                                                   │ ▌ 755 │     assert wire_bytes[0] < bf16_qkv_bytes * (0.53 if s_local >=",
			);
			lines.push(
				"     │                                                                   │ ▌     │ 1000 else 0.65)",
			);
			lines.push(
				" 755 │     assert latency_ms < budget_ms                                 │   756 │     assert latency_ms < budget_ms",
			);
		} else {
			lines.push(" 753     bf16_qkv_bytes = s_local * heads * head_dim * 2");
			lines.push("-754     assert wire_bytes[0] < bf16_qkv_bytes * 0.60");
			lines.push("+754     assert wire_bytes[0] == s_local * heads *");
			lines.push("         recorded_record_bytes[0]");
			lines.push("+755     assert wire_bytes[0] < bf16_qkv_bytes * (0.53 if s_local >=");
			lines.push("         1000 else 0.65)");
			lines.push(" 756     assert latency_ms < budget_ms");
		}
		// Tail lines after the diff so the diff sits near the end (not at the very bottom).
		for (let i = 0; i < 30; i++) {
			for (let r = 0; r < (width < 100 ? 2 : 1); r++) {
				lines.push(`Post-diff summary item ${i} detail ${r}: verifying NPU memory and wire bytes.`);
			}
		}
		return lines;
	};

	const comp = {
		render(width: number): string[] {
			return buildLines(width);
		},
		invalidate() {},
	};

	try {
		const sv = new ScrollView(comp, { follow: "end", primary: true });
		const viewportHeight = 20;
		const layoutAt = (width: number): string[] => {
			const contentWidth = sv.getContentWidth(width);
			const lines = comp.render(contentWidth);
			sv.updateLayout(lines.length, viewportHeight, () => {});
			return lines;
		};

		// 1. Wide (130 cols): scroll so the `754` diff row sits near the middle of the viewport.
		const wideLines = layoutAt(130);
		const wide754 = wideLines.findIndex((l) => l.includes("assert wire_bytes[0] < bf16_qkv_bytes * 0.60"));
		const wideStartTop = wide754 - 6;
		sv.scrollTo(wideStartTop);
		assert.equal(sv.isFollowingEnd, false);

		// 2. Narrow across animated steps (130 -> 115 -> 95 -> 80).
		layoutAt(115);
		layoutAt(95);
		const narrowLines = layoutAt(80);
		const narrow754 = narrowLines.findIndex((l) => l.includes("assert wire_bytes[0] < bf16_qkv_bytes * 0.60"));
		assert.equal(sv.isFollowingEnd, false);
		assert.ok(
			sv.scrollTop <= narrow754 && narrow754 < sv.scrollTop + viewportHeight,
			`narrowed viewport [${sv.scrollTop}, ${sv.scrollTop + viewportHeight}) should still contain line 754 (${narrow754})`,
		);

		// 3. Scroll directly onto the wrapped continuation row `recorded_record_bytes[0]` at narrow width
		//    (also breaks burst so widening anchors freshly from the narrow unified diff).
		const narrowCont = narrowLines.findIndex((l) => l.includes("recorded_record_bytes[0]"));
		sv.scrollTo(narrowCont);
		assert.equal(sv.isFollowingEnd, false);
		assert.ok(
			sv.scrollTop >= wideLines.length - viewportHeight,
			"narrow scrollTop should exceed wide maxScrollTop to exercise the near-end clamp path",
		);

		// 4. Widen back (80 -> 105 -> 130): must anchor right back onto the split diff, NOT jump to bottom.
		layoutAt(105);
		layoutAt(130);
		const wideCont = wideLines.findIndex((l) => l.includes("recorded_record_bytes[0]"));
		assert.equal(sv.isFollowingEnd, false, "widening from unified diff to split diff must not flip followingEnd");
		assert.ok(
			Math.abs(sv.scrollTop - wideCont) <= 2,
			`expected scrollTop near wide continuation row ${wideCont}, got ${sv.scrollTop} (max=${wideLines.length - viewportHeight})`,
		);
	} finally {
		uninstall();
	}
});

test("ScrollView widening across CJK wrap-boundary split and scrolled-to-top fit-all stays anchored", () => {
	const config: MarkdownRenderConfig = { ...DEFAULT_CONFIG, images: "off" };
	const uninstall = installMarkdownPatch({
		getConfig: () => config,
		getPillBgAnsi: () => "",
		isFullscreen: () => true,
	});

	// Narrow continuation line whose text gets split across the END of wide line N and START of wide line N+1.
	const cjkComp = {
		render(width: number): string[] {
			const lines: string[] = [];
			for (let i = 0; i < 40; i++) {
				lines.push(`前置段落第 ${i} 行用于拉开顶部偏移距离`);
				if (width < 90) lines.push(`前置段落第 ${i} 行的窄屏折行补充文本`);
			}
			if (width < 90) {
				lines.push("这是一个非常长的中文段落用来测试侧边栏打开和关闭的时候文本自动");
				lines.push("换行与反换行导致的锚点匹配问题，我们可以仔细观察每一行在不同宽");
				lines.push("度下是如何被切分和合并的，尤其是当视口顶部刚好停留在中间续行时");
				lines.push("候的表现。");
			} else {
				lines.push("这是一个非常长的中文段落用来测试侧边栏打开和关闭的时候文本自动换行与反换行导致的锚点匹配问题，");
				lines.push("我们可以仔细观察每一行在不同宽度下是如何被切分和合并的，尤其是当视口顶部刚好停留在中间续行时候的表现。");
			}
			for (let i = 0; i < 30; i++) {
				lines.push(`尾部说明第 ${i} 行内容`);
			}
			return lines;
		},
		invalidate() {},
	};

	try {
		const sv = new ScrollView(cjkComp, { follow: "end", primary: true });
		const viewportHeight = 16;
		const layoutAt = (width: number): string[] => {
			const contentWidth = sv.getContentWidth(width);
			const lines = cjkComp.render(contentWidth);
			sv.updateLayout(lines.length, viewportHeight, () => {});
			return lines;
		};

		// Start narrow and scroll directly onto the middle continuation line.
		const narrowLines = layoutAt(70);
		const narrowMid = narrowLines.findIndex((l) => l.startsWith("换行与反换行导致的锚点匹配问题"));
		sv.scrollTo(narrowMid);
		assert.equal(sv.isFollowingEnd, false);

		// Widen to 120 cols: the narrow continuation line is split across two wide lines!
		const wideLines = layoutAt(120);
		const wideStart = wideLines.findIndex((l) => l.includes("换行与反换行导致的锚点匹配问题"));
		assert.equal(sv.isFollowingEnd, false);
		assert.ok(
			Math.abs(sv.scrollTop - wideStart) <= 1,
			`expected CJK wrap-boundary anchor near ${wideStart}, got ${sv.scrollTop}`,
		);

		// Edge case: scrolled to top (0) on a short doc that fits completely when widened -> narrowing back stays at 0.
		const shortComp = {
			render(width: number): string[] {
				const count = width < 90 ? 30 : 12;
				return Array.from({ length: count }, (_, i) => `Short line ${i} content`);
			},
			invalidate() {},
		};
		const shortSv = new ScrollView(shortComp, { follow: "end", primary: true });
		const layoutShort = (width: number) => {
			const cw = shortSv.getContentWidth(width);
			const lines = shortComp.render(cw);
			shortSv.updateLayout(lines.length, 20, () => {});
		};
		layoutShort(70);
		shortSv.scrollToStart();
		assert.equal(shortSv.scrollTop, 0);
		assert.equal(shortSv.isFollowingEnd, false);
		layoutShort(120); // fits completely (maxScrollTop = 0)
		assert.equal(shortSv.scrollTop, 0);
		assert.equal(shortSv.isFollowingEnd, false);
		layoutShort(70); // overflows again -> must stay at 0, not jump to bottom!
		assert.equal(shortSv.scrollTop, 0);
		assert.equal(shortSv.isFollowingEnd, false);
	} finally {
		uninstall();
	}
});

function createMockPiTheme(variant: "dark" | "light" = "dark"): DiffThemeLike {
	const fgMap: Record<string, string> =
		variant === "dark"
			? {
					toolDiffAdded: "\x1b[38;2;55;179;74m",
					toolDiffRemoved: "\x1b[38;2;255;110;98m",
					toolDiffContext: "\x1b[38;2;146;158;171m",
					text: "\x1b[38;2;214;221;227m",
					accent: "\x1b[38;2;79;158;255m",
					muted: "\x1b[38;2;146;158;171m",
					dim: "\x1b[38;2;113;113;122m",
					success: "\x1b[38;2;55;179;74m",
					error: "\x1b[38;2;255;110;98m",
				}
			: {
					toolDiffAdded: "\x1b[38;2;0;90;22m",
					toolDiffRemoved: "\x1b[38;2;168;20;23m",
					toolDiffContext: "\x1b[38;2;62;74;86m",
					text: "\x1b[38;2;30;37;42m",
					accent: "\x1b[38;2;0;88;173m",
					muted: "\x1b[38;2;62;74;86m",
					dim: "\x1b[38;2;78;89;102m",
					success: "\x1b[38;2;0;90;22m",
					error: "\x1b[38;2;168;20;23m",
				};
	const bgMap: Record<string, string> =
		variant === "dark"
			? {
					toolSuccessBg: "\x1b[48;2;15;42;36m",
					toolErrorBg: "\x1b[48;2;38;20;24m",
					toolPendingBg: "\x1b[48;2;28;32;51m",
					selectedBg: "\x1b[48;2;26;68;128m",
					userMessageBg: "\x1b[48;2;28;32;51m",
				}
			: {
					toolSuccessBg: "\x1b[48;2;195;220;208m",
					toolErrorBg: "\x1b[48;2;240;213;216m",
					toolPendingBg: "\x1b[48;2;214;225;241m",
					selectedBg: "\x1b[48;2;197;214;238m",
					userMessageBg: "\x1b[48;2;214;225;241m",
				};
	return {
		appearance: variant,
		fg: (color, text) => `${fgMap[color] ?? ""}${text}\x1b[39m`,
		bg: (color, text) => `${bgMap[color] ?? ""}${text}\x1b[49m`,
		bold: (text) => `\x1b[1m${text}\x1b[22m`,
		italic: (text) => `\x1b[3m${text}\x1b[23m`,
		getFgAnsi: (color) => fgMap[color] ?? "",
		getBgAnsi: (color) => bgMap[color] ?? "",
		getColorMode: () => "truecolor",
	};
}

test("diff blocks render with theme +/-/hunk backgrounds, dual line numbers, intra-line emphasis, and copy", async () => {
	const piTheme = createMockPiTheme("dark");
	const copied: string[] = [];
	const config: MarkdownRenderConfig = { ...DEFAULT_CONFIG };
	const uninstall = installMarkdownPatch({
		getConfig: () => config,
		getPillBgAnsi: () => "\x1b[48;2;28;32;51m",
		getPiTheme: () => piTheme,
		isFullscreen: () => true,
		copy: async (text) => {
			copied.push(text);
		},
		requestRender: () => {},
	});

	const rawDiff = [
		"diff --git a/src/auth.ts b/src/auth.ts",
		"index 1a2b3c4..5d6e7f8 100644",
		"--- a/src/auth.ts",
		"+++ b/src/auth.ts",
		"@@ -42,5 +42,6 @@ export function verifyToken(token: string) {",
		"   const decoded = decode(token);",
		"-  if (!decoded) return false;",
		"+  if (!decoded || decoded.expired) return false;",
		'+  auditLog("verify", decoded.sub);',
		"   return true;",
		" }",
	].join("\n");

	try {
		bumpRenderVersion();
		const md = new Markdown(`\`\`\`diff\n${rawDiff}\n\`\`\``, 0, 0, createTestTheme());
		const lines = md.render(80);
		const plainLines = plain(lines);

		assert.equal(isDiffLang("diff"), true);
		assert.equal(isDiffLang("PATCH"), true);
		assert.equal(isDiffLang("typescript"), false);

		// Header displays file path and +2 -1 stats plus copy button.
		assert.ok(plainLines[0]!.includes("diff · src/auth.ts"), plainLines[0]);
		assert.ok(plainLines[0]!.includes("+2 -1"), plainLines[0]);
		assert.ok(plainLines[0]!.includes("⧉ copy"), plainLines[0]);

		// Locate hunk, context, remove, and add rows.
		const hunkIdx = plainLines.findIndex((l) => l.includes("@@ -42,5 +42,6 @@"));
		const ctxIdx = plainLines.findIndex((l) => l.includes("const decoded = decode(token);"));
		const remIdx = plainLines.findIndex((l) => l.includes("if (!decoded) return false;"));
		const addModIdx = plainLines.findIndex((l) => l.includes("decoded.expired"));
		const addExtraIdx = plainLines.findIndex((l) => l.includes("auditLog"));

		assert.ok(hunkIdx > 0 && ctxIdx > hunkIdx && remIdx > ctxIdx && addModIdx > remIdx && addExtraIdx > addModIdx);

		// Verify theme background distinction:
		// - hunk row uses toolPendingBg
		assert.ok(lines[hunkIdx]!.includes("\x1b[48;2;28;32;51m"), "hunk row should use toolPendingBg");
		// - context row has NO toolSuccessBg or toolErrorBg
		assert.ok(!lines[ctxIdx]!.includes("\x1b[48;2;15;42;36m"), "context row must not use add bg");
		assert.ok(!lines[ctxIdx]!.includes("\x1b[48;2;38;20;24m"), "context row must not use remove bg");
		// - removed row uses toolErrorBg
		assert.ok(lines[remIdx]!.includes("\x1b[48;2;38;20;24m"), "removed row should use toolErrorBg");
		// - added rows use toolSuccessBg
		assert.ok(lines[addModIdx]!.includes("\x1b[48;2;15;42;36m"), "added row should use toolSuccessBg");
		assert.ok(lines[addExtraIdx]!.includes("\x1b[48;2;15;42;36m"), "extra added row should use toolSuccessBg");

		// Verify intra-line word-diff emphasis appears on the paired modified line (`decoded.expired`)
		// and does NOT appear on the unpaired extra added line (`auditLog`).
		const palette = resolveDiffPalette(piTheme, createTestTheme());
		assert.ok(palette.addEmphasisBgAnsi.length > 0);
		assert.ok(
			lines[addModIdx]!.includes(palette.addEmphasisBgAnsi),
			"modified added line should highlight changed span with blended emphasis bg",
		);
		assert.ok(
			!lines[addExtraIdx]!.includes(palette.addEmphasisBgAnsi),
			"unpaired added line should keep uniform row bg",
		);

		// Verify dual line numbers from @@ -42,5 +42,6 @@.
		assert.ok(plainLines[ctxIdx]!.includes("42 42 │"), plainLines[ctxIdx]);
		assert.ok(plainLines[remIdx]!.includes("43    │ -"), plainLines[remIdx]);
		assert.ok(plainLines[addModIdx]!.includes("   43 │ +"), plainLines[addModIdx]);
		assert.ok(plainLines[addExtraIdx]!.includes("   44 │ +"), plainLines[addExtraIdx]);

		// Every row fits width exactly.
		for (const line of lines) {
			assert.ok(visibleWidth(line) <= 80, `overflow: ${visibleWidth(line)} > 80`);
		}

		// Clicking copy copies the exact raw diff source.
		const copyCol = plainLines[0]!.indexOf("⧉ copy");
		assert.ok(copyCol >= 0);
		const press: TuiMouseEvent = { type: "press", button: "left", x: copyCol + 1, y: 0 };
		const click: TuiMouseEvent = { type: "click", button: "left", x: copyCol + 1, y: 0 };
		md.handleMouse?.(press);
		md.handleMouse?.(click);
		await new Promise((r) => setTimeout(r, 10));
		assert.deepEqual(copied, [rawDiff]);
	} finally {
		uninstall();
	}
});

test("diff rendering handles bare snippets, light themes, narrow viewports, CJK wrapping, and outer bg preservation", () => {
	const lightTheme = createMockPiTheme("light");
	const darkTheme = createMockPiTheme("dark");
	const mdTheme = createTestTheme();

	// 1. Bare diff snippet without @@ headers (informal context without leading space):
	const bare = [
		"const timeout = 3000;",
		"-const retries = 2;",
		"+const retries = 5;",
		"const message = \"你好世界，这是一个很长的中文差异行用于测试宽字符换行与背景色连续性\";",
	].join("\n");

	const lightBox = renderDiffBox({
		code: bare,
		lang: "diff",
		width: 44,
		theme: mdTheme,
		piTheme: lightTheme,
	})!;
	const lightPlain = plain(lightBox);
	// No fake line numbers invented when @@ headers are absent.
	assert.ok(!lightPlain.some((l) => /\d+\s+\d+\s+│/.test(l)));
	// Light theme toolSuccessBg / toolErrorBg are applied.
	const remRow = lightBox.find((l) => stripTerminalSequences(l).includes("retries = 2"))!;
	const addRow = lightBox.find((l) => stripTerminalSequences(l).includes("retries = 5"))!;
	const ctxRow = lightBox.find((l) => stripTerminalSequences(l).includes("timeout = 3000"))!;
	assert.ok(remRow.includes("\x1b[48;2;240;213;216m"), "light theme remove row should use toolErrorBg");
	assert.ok(addRow.includes("\x1b[48;2;195;220;208m"), "light theme add row should use toolSuccessBg");
	assert.ok(!ctxRow.includes("\x1b[48;2;195;220;208m") && !ctxRow.includes("\x1b[48;2;240;213;216m"));

	// Width safety across narrow and wide viewports with CJK.
	for (const width of [20, 28, 44, 72]) {
		const rendered = renderDiffBox({
			code: bare,
			lang: "diff",
			width,
			theme: mdTheme,
			piTheme: lightTheme,
		})!;
		for (const line of rendered) {
			assert.ok(visibleWidth(line) <= width, `width=${width} overflow: ${visibleWidth(line)}`);
		}
	}

	// 2. Preserve outer message background (e.g. userMessageBg) without emitting \x1b[49m before right border.
	const outerBg = "\x1b[48;2;28;32;51m";
	const preservedBox = renderDiffBox({
		code: " a\n-oldVal\n+newVal",
		lang: "diff",
		width: 40,
		theme: mdTheme,
		piTheme: darkTheme,
		preserveOuterBg: true,
		outerBgAnsi: outerBg,
	})!;
	const preservedAdd = preservedBox.find((l) => stripTerminalSequences(l).includes("newVal"))!;
	assert.ok(preservedAdd.includes("\x1b[48;2;15;42;36m"), "inner add bg should still render");
	assert.ok(!preservedAdd.includes("\x1b[49m"), "must restore outerBg instead of emitting \\x1b[49m");
	assert.ok(
		preservedAdd.includes(`${outerBg}\x1b[38;2;28;45;68m│`),
		"right border should restore outer message bg",
	);

	// 3. Edge cases in parseDiff: `----` inside a hunk is a removed line, not a file header.
	const frontmatterDiff = [
		"@@ -1,3 +1,3 @@",
		" title: demo",
		"----",
		"+====",
		"\\ No newline at end of file",
	].join("\n");
	const parsed = parseDiff(frontmatterDiff);
	assert.equal(parsed.lines[0]?.kind, "hunk");
	assert.equal(parsed.lines[1]?.kind, "context");
	assert.equal(parsed.lines[2]?.kind, "remove");
	assert.equal(parsed.lines[2]?.content, "---");
	assert.equal(parsed.lines[3]?.kind, "add");
	assert.equal(parsed.lines[3]?.content, "====");
	assert.equal(parsed.lines[4]?.kind, "no-newline");

	// 4. Intra-line diff skips completely unrelated lines.
	const unrelated = computeIntraLineDiff("const alpha = 1;", "return fetchUsers(ctx);");
	assert.deepEqual(unrelated.oldSpans, []);
	assert.deepEqual(unrelated.newSpans, []);

	// 5. Borderless renderDiffLines when codeBoxes is false still applies +/- backgrounds safely.
	const borderless = renderDiffLines({
		code: " keep\n-drop\n+add",
		lang: "diff",
		width: 30,
		theme: mdTheme,
		piTheme: darkTheme,
	});
	assert.equal(borderless.length, 3);
	assert.ok(borderless[1]!.includes("\x1b[48;2;38;20;24m"));
	assert.ok(borderless[2]!.includes("\x1b[48;2;15;42;36m"));
	for (const line of borderless) {
		assert.ok(visibleWidth(line) <= 30);
	}
});

test("diffs feature toggle disables rich diff rendering cleanly and persists in config", () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-canvas-diff-cfg-"));
	try {
		const cfgPath = join(dir, "config.json");
		saveConfig({ ...DEFAULT_CONFIG, diffs: false }, cfgPath);
		const loaded = loadConfig(cfgPath);
		assert.equal(loaded.diffs, false);
		assert.equal(normalizeConfig({}).diffs, true);

		const piTheme = createMockPiTheme("dark");
		let cfg: MarkdownRenderConfig = { ...DEFAULT_CONFIG, diffs: false };
		const uninstall = installMarkdownPatch({
			getConfig: () => cfg,
			getPillBgAnsi: () => "",
			getPiTheme: () => piTheme,
		});
		try {
			bumpRenderVersion();
			const md = new Markdown("```diff\n-old\n+new\n```", 0, 0, createTestTheme());
			const disabledLines = md.render(50);
			// Plain codeBox without diff row backgrounds or +1 -1 stats.
			assert.ok(!disabledLines.some((l) => l.includes("\x1b[48;2;15;42;36m")));
			assert.ok(!plain(disabledLines)[0]!.includes("+1 -1"));

			cfg = { ...DEFAULT_CONFIG, diffs: true };
			bumpRenderVersion();
			const enabledLines = md.render(50);
			assert.ok(enabledLines.some((l) => l.includes("\x1b[48;2;15;42;36m")));
			assert.ok(plain(enabledLines)[0]!.includes("+1 -1"));
		} finally {
			uninstall();
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("pre-numbered PR anchored diffs, side-annotated R/- diffs, dual-column, and sign-before-number diffs render with theme backgrounds", () => {
	const darkTheme = createMockPiTheme("dark");
	const mdTheme = createTestTheme();

	// 1. PR review anchored diff (` 319  code`, ` 320 + code`) inside a Markdown bullet list item.
	const prMarkdown = [
		"- Anchored Diff:",
		"  ```diff",
		"   319          if runner_input.mega_moe is not None:",
		"   320 +            if self._fused_int8_swiglu_limit is not None:",
		"   321 +                raise RuntimeError(",
		'   322 +                    "incompatible with MegaMoE"',
		"   323 +                )",
		"  ```",
	].join("\n");

	const uninstall = installMarkdownPatch({
		getConfig: () => ({ ...DEFAULT_CONFIG }),
		getPillBgAnsi: () => "",
		getPiTheme: () => darkTheme,
	});
	try {
		const md = new Markdown(prMarkdown, 0, 0, mdTheme);
		const lines = md.render(90);
		const plainLines = plain(lines);

		// Title bar shows +4 stats; single-column gutter shows `319 │` and `320 │ +`.
		const headerLine = plainLines.find((l) => l.includes("╭─ diff"))!;
		assert.ok(headerLine, "expected diff card header inside list item");
		assert.ok(headerLine.includes("+4"), `expected +4 in header: ${headerLine}`);

		const ctxIdx = plainLines.findIndex((l) => l.includes("if runner_input.mega_moe"));
		const addIdx = plainLines.findIndex((l) => l.includes("if self._fused_int8_swiglu_limit"));
		assert.ok(ctxIdx >= 0 && addIdx >= 0);
		assert.ok(plainLines[ctxIdx]!.includes("319 │"), `expected single-column 319 │: ${plainLines[ctxIdx]}`);
		assert.ok(plainLines[addIdx]!.includes("320 │ +"), `expected single-column 320 │ +: ${plainLines[addIdx]}`);
		// Context line stays on clean canvas; added line gets full-row toolSuccessBg.
		assert.ok(!lines[ctxIdx]!.includes("\x1b[48;2;15;42;36m"));
		assert.ok(lines[addIdx]!.includes("\x1b[48;2;15;42;36m"));
		// Relative indentation preserved: 320's `if` is indented 4 spaces deeper than 319's `if`.
		const ctxIfCol = plainLines[ctxIdx]!.indexOf("if runner_input");
		const addIfCol = plainLines[addIdx]!.indexOf("if self._fused");
		assert.equal(addIfCol - ctxIfCol, 4);
		for (const line of lines) {
			assert.ok(visibleWidth(line) <= 90, `line exceeded 90 cols: ${stripTerminalSequences(line)}`);
		}
	} finally {
		uninstall();
	}

	// 2. Side-annotated `R`/`L` + placeholder `-` diff (`R 122`, `   -  -`, `R 123 +`, `R 124`).
	const sideDiff = [
		"R 122          expert = format_expert(a)",
		"   -  -            expert.old_call(1)",
		"R 123 +            expert.new_call(2)",
		"R 124          )",
	].join("\n");
	const parsedSide = parseDiff(sideDiff);
	assert.equal(parsedSide.lineNumberMode, "single");
	assert.equal(parsedSide.addedCount, 1);
	assert.equal(parsedSide.removedCount, 1);
	assert.equal(parsedSide.lines[0]!.kind, "context");
	assert.equal(parsedSide.lines[1]!.kind, "remove");
	assert.equal(parsedSide.lines[1]!.oldLine, undefined);
	assert.equal(parsedSide.lines[2]!.kind, "add");
	assert.equal(parsedSide.lines[2]!.newLine, 123);

	const sideBox = renderDiffBox({
		code: sideDiff,
		lang: "diff",
		width: 80,
		theme: mdTheme,
		piTheme: darkTheme,
	})!;
	const sidePlain = plain(sideBox);
	assert.ok(sidePlain[0]!.includes("+1 -1"));
	const remRow = sideBox.find((l) => stripTerminalSequences(l).includes("old_call"))!;
	const addRow = sideBox.find((l) => stripTerminalSequences(l).includes("new_call"))!;
	const ctxRow = sideBox.find((l) => stripTerminalSequences(l).includes("format_expert"))!;
	assert.ok(remRow.includes("\x1b[48;2;38;20;24m"), "removed row should have toolErrorBg");
	assert.ok(remRow.includes("\x1b[48;2;92;43;43m"), "removed row should have intra-line emphasis bg");
	assert.ok(addRow.includes("\x1b[48;2;15;42;36m"), "added row should have toolSuccessBg");
	assert.ok(addRow.includes("\x1b[48;2;25;76;46m"), "added row should have intra-line emphasis bg");
	assert.ok(!ctxRow.includes("\x1b[48;2;38;20;24m") && !ctxRow.includes("\x1b[48;2;15;42;36m"));

	// 3. Delete-only placeholder diff (`R 122`, `   -  -`, `R 123`).
	const delOnly = parseDiff("R 122   keep()\n   -  - drop()\nR 123   end()");
	assert.equal(delOnly.lineNumberMode, "single");
	assert.equal(delOnly.removedCount, 1);
	assert.equal(delOnly.lines[1]!.kind, "remove");

	// 4. Pipe-separated numbered diff (`319 │   code`, `320 │ + code`).
	const pipeParsed = parseDiff("319 │   alpha()\n320 │ - beta()\n320 │ + gamma()");
	assert.equal(pipeParsed.lineNumberMode, "single");
	assert.equal(pipeParsed.addedCount, 1);
	assert.equal(pipeParsed.removedCount, 1);
	assert.equal(pipeParsed.lines[0]!.content, "alpha()");
	assert.equal(pipeParsed.lines[1]!.content, "beta()");
	assert.equal(pipeParsed.lines[2]!.content, "gamma()");

	// 5. Dual-column numbered diff (`10 10 │   code`, `11    │ - code`, `   11 │ + code`).
	const dualParsed = parseDiff(" 10  10 │   const a = 1;\n 11     │ - const b = 2;\n     11 │ + const b = 3;");
	assert.equal(dualParsed.lineNumberMode, "dual");
	assert.equal(dualParsed.addedCount, 1);
	assert.equal(dualParsed.removedCount, 1);
	assert.equal(dualParsed.lines[0]!.oldLine, 10);
	assert.equal(dualParsed.lines[0]!.newLine, 10);
	assert.equal(dualParsed.lines[1]!.oldLine, 11);
	assert.equal(dualParsed.lines[2]!.newLine, 11);

	// 6. Sign-before-number diff (Pi edit format: ` 120 code`, `-121 old`, `+121 new`).
	const editParsed = parseDiff(" 120 const a = 1;\n-121 const b = 2;\n+121 const b = 3;");
	assert.equal(editParsed.lineNumberMode, "single");
	assert.equal(editParsed.addedCount, 1);
	assert.equal(editParsed.removedCount, 1);
	assert.equal(editParsed.lines[0]!.oldLine, 120);
	assert.equal(editParsed.lines[1]!.content, "const b = 2;");
	assert.equal(editParsed.lines[2]!.content, "const b = 3;");

	// 7. False-positive protection: context line whose code starts with `-1` stays context.
	const negLiteral = parseDiff(" 319     -1\n 320 +   -2");
	assert.equal(negLiteral.lineNumberMode, "single");
	assert.equal(negLiteral.lines[0]!.kind, "context");
	assert.equal(negLiteral.lines[1]!.kind, "add");
	assert.equal(negLiteral.removedCount, 0);
	assert.equal(negLiteral.addedCount, 1);
});

test("reinstalling markdown patch across reload invalidates existing Markdown render caches", () => {
	const darkTheme = createMockPiTheme("dark");
	let cfg: MarkdownRenderConfig = { ...DEFAULT_CONFIG, diffs: false };
	const uninstall1 = installMarkdownPatch({
		getConfig: () => cfg,
		getPillBgAnsi: () => "",
		getPiTheme: () => darkTheme,
	});
	const md = new Markdown("```diff\n-old\n+new\n```", 0, 0, createTestTheme());
	const first = md.render(50);
	assert.ok(!first.some((l) => l.includes("\x1b[48;2;15;42;36m")));
	uninstall1();

	// Simulate /reload: fresh patch install with diffs enabled, without explicitly calling bumpRenderVersion().
	cfg = { ...DEFAULT_CONFIG, diffs: true };
	const uninstall2 = installMarkdownPatch({
		getConfig: () => cfg,
		getPillBgAnsi: () => "",
		getPiTheme: () => darkTheme,
	});
	try {
		const second = md.render(50);
		assert.ok(
			second.some((l) => l.includes("\x1b[48;2;15;42;36m")),
			"existing Markdown instance should invalidate cache after patch reinstall",
		);
	} finally {
		uninstall2();
	}
});

test("diff syntax highlighting infers language from code, preceding Markdown context, and combined fence tags", () => {
	const darkTheme = createMockPiTheme("dark");
	const calls: Array<{ lang?: string; code: string }> = [];
	const syntaxTheme: MarkdownTheme = {
		...createTestTheme(),
		highlightCode: (code: string, lang?: string) => {
			calls.push({ lang, code });
			// Emit distinct keyword ANSI foreground so tests verify syntax colors survive row/emphasis backgrounds.
			return code.split("\n").map((line) =>
				line.replace(
					/\b(if|is|not|raise|None|const|float|return|def)\b/g,
					"\x1b[38;2;255;123;114m$1\x1b[39m",
				),
			);
		},
	};

	// 1. Combined diff fence tags & metadata.
	assert.equal(isDiffLang("diff:python"), true);
	assert.equal(extractDiffSubLang("diff:python"), "python");
	assert.equal(isDiffLang("diff-ts"), true);
	assert.equal(extractDiffSubLang("diff-ts"), "typescript");
	assert.equal(isDiffLang("patch.rs"), true);
	assert.equal(extractDiffSubLang("patch.rs"), "rust");
	assert.equal(extractDiffSubLang('diff title="csrc/moe/fused_moe.cu"'), "cpp");

	// 2. Conservative heuristic: strong code signals infer accurately, plain prose stays undefined.
	assert.equal(inferLanguageFromCode(["hello world", "goodbye world"]), undefined);
	assert.equal(
		inferLanguageFromCode([
			"if runner_input.mega_moe is not None:",
			"    if self._fused_int8_swiglu_limit is not None:",
			'        raise RuntimeError("incompatible")',
		]),
		"python",
	);
	assert.equal(
		inferLanguageFromCode(["#include <cuda_runtime.h>", "int tid = threadIdx.x;"]),
		"cpp",
	);
	assert.equal(
		inferLanguageFromMarkdownContext("In `csrc/moe/fused_moe.cu:120` (see https://example.com/a.html):"),
		"cpp",
	);

	// 3. Full Markdown rendering:
	//    a) Short ambiguous diff inherits language from preceding file mention (`src/config.ts`).
	//    b) Headerless Python PR snippet right after prose mentioning `demo.ts` still infers `python`
	//       (code signals take precedence over prose fallback) and layers syntax colors over green row bg.
	const doc = [
		"Update `src/config.ts`:",
		"```diff",
		"  10   timeout: 3000,",
		"  11 - retries: 2,",
		"  11 + retries: 5,",
		"```",
		"",
		"Compare with `demo.ts`, here is the PR snippet:",
		"```diff",
		"   319          if runner_input.mega_moe is not None:",
		"   320 +            if self._fused_int8_swiglu_limit is not None:",
		'   321 +                raise RuntimeError("incompatible with MegaMoE")',
		"```",
	].join("\n");

	const uninstall = installMarkdownPatch({
		getConfig: () => ({ ...DEFAULT_CONFIG }),
		getPillBgAnsi: () => "",
		getPiTheme: () => darkTheme,
	});
	try {
		bumpRenderVersion();
		const md = new Markdown(doc, 0, 0, syntaxTheme);
		const rendered = md.render(84);
		const plainLines = plain(rendered);

		// First diff inherited typescript from `src/config.ts` context.
		assert.ok(
			plainLines.some((l) => l.includes("╭─ diff · typescript") && l.includes("+1 -1")),
			`expected context-inferred typescript title:\n${plainLines.join("\n")}`,
		);
		// Second diff inferred python from code despite `demo.ts` in prose.
		assert.ok(
			plainLines.some((l) => l.includes("╭─ diff · python") && l.includes("+2")),
			`expected code-inferred python title:\n${plainLines.join("\n")}`,
		);
		assert.ok(calls.some((c) => c.lang === "typescript"));
		assert.ok(calls.some((c) => c.lang === "python"));

		// Verify syntax keyword foreground (#ff7b72) AND diff row background (toolSuccessBg) coexist on added Python row.
		const pyAddRow = rendered.find((l) => stripTerminalSequences(l).includes("raise RuntimeError"))!;
		assert.ok(pyAddRow.includes("\x1b[48;2;15;42;36m"), "added row should have toolSuccessBg");
		assert.ok(pyAddRow.includes("\x1b[38;2;255;123;114mraise\x1b[39m"), "added row should keep syntax keyword color");

		// 4. Old-side highlight pass includes context lines alongside removed lines.
		calls.length = 0;
		renderDiffBox({
			code: "/* block\n-old line\n+new line\n*/",
			lang: "diff:typescript",
			width: 50,
			theme: syntaxTheme,
			piTheme: darkTheme,
		});
		const oldCall = calls.find((c) => c.code.includes("old line"));
		assert.ok(oldCall, "expected old-side highlightCode call");
		assert.ok(oldCall.code.includes("/* block"), "old-side pass should include surrounding context lines");
	} finally {
		uninstall();
	}
});

test("implicit diff detection renders mis-tagged ```python and bare ``` diffs while leaving normal code untouched", () => {
	const darkTheme = createMockPiTheme("dark");
	const syntaxTheme: MarkdownTheme = {
		...createTestTheme(),
		highlightCode: (code: string) =>
			code.split("\n").map((line) =>
				line.replace(/\b(if|else|return|const)\b/g, "\x1b[38;2;255;123;114m$1\x1b[39m"),
			),
	};

	// False-positive guards.
	assert.equal(detectImplicitDiff("1 + 2\n2 + 3\n3 + 4", "python"), undefined);
	assert.equal(detectImplicitDiff("3609:     output = torch._scaled_mm(\n3610:         qinput,\n3611:     )", "python"), undefined);
	assert.equal(detectImplicitDiff("10 +   foo()\n5 +   bar()", "python"), undefined);
	assert.equal(detectImplicitDiff("419 +   if ok:\n420 +       return True", "suggestion"), undefined);
	assert.equal(detectImplicitDiff("419 +   if ok:\n420 +       return True", "markdown"), undefined);

	// True positives: PR #56433 ```python anchored diff + bare ``` unified diff.
	const prDoc = [
		"**锚定 diff 片段**：",
		"```python",
		'419 +            if getattr(self.quant_config, "online_fp8_layout", False):',
		"420 +                _hold_like_online_fp8(layer)",
		"421 +            else:",
		"422 +                layer.weight.data = layer.weight.data.t()",
		"```",
		"",
		"参考代码：",
		"```python",
		"3609:             output = torch._scaled_mm(",
		"3610:                 qinput,",
		"3611:             )",
		"```",
		"",
		"裸围栏 unified diff：",
		"```",
		"@@ -1,3 +1,3 @@",
		" const a = 1;",
		"-const b = 2;",
		"+const b = 3;",
		"```",
	].join("\n");

	let cfg: MarkdownRenderConfig = { ...DEFAULT_CONFIG, diffs: true };
	const uninstall = installMarkdownPatch({
		getConfig: () => cfg,
		getPillBgAnsi: () => "",
		getPiTheme: () => darkTheme,
	});
	try {
		bumpRenderVersion();
		const md = new Markdown(prDoc, 0, 0, syntaxTheme);
		const lines = md.render(88);
		const plainLines = plain(lines);

		// 1. Mis-tagged ```python diff renders as `diff · python  +4` with toolSuccessBg + Python syntax highlight.
		assert.ok(
			plainLines.some((l) => l.includes("╭─ diff · python") && l.includes("+4")),
			`expected implicit diff · python header:\n${plainLines.join("\n")}`,
		);
		const addIfRow = lines.find((l) => stripTerminalSequences(l).includes("online_fp8_layout"))!;
		assert.ok(addIfRow.includes("\x1b[48;2;15;42;36m"), "implicit python diff row should have toolSuccessBg");
		assert.ok(addIfRow.includes("\x1b[38;2;255;123;114mif\x1b[39m"), "implicit python diff row should keep syntax highlight");
		assert.ok(stripTerminalSequences(addIfRow).includes("419 │ +"));

		// 2. Colon-numbered ```python reference stays a plain python code box without diff backgrounds.
		assert.ok(
			plainLines.some((l) => l.includes("╭─ python ") && !l.includes("diff")),
			"colon-numbered python block should stay a normal python code box",
		);
		const refRow = lines.find((l) => stripTerminalSequences(l).includes("3609:"))!;
		assert.ok(!refRow.includes("\x1b[48;2;15;42;36m"), "normal python block must not get diff bg");

		// 3. Bare ``` unified diff renders with hunk + remove + add backgrounds.
		const bareRem = lines.find((l) => stripTerminalSequences(l).includes("const b = 2;"))!;
		const bareAdd = lines.find((l) => stripTerminalSequences(l).includes("const b = 3;"))!;
		assert.ok(bareRem.includes("\x1b[48;2;38;20;24m"));
		assert.ok(bareAdd.includes("\x1b[48;2;15;42;36m"));

		// 4. Disabling config.diffs also disables implicit diff rendering.
		cfg = { ...DEFAULT_CONFIG, diffs: false };
		bumpRenderVersion();
		const disabledLines = md.render(88);
		assert.ok(!disabledLines.some((l) => l.includes("\x1b[48;2;15;42;36m")));
	} finally {
		uninstall();
	}
});

test("inline code pills wrapped inside table cells close backgrounds before borders and respect CJK kinsoku", () => {
	const pillBg = "\x1b[48;2;28;32;51m";
	const outerBg = "\x1b[48;2;214;225;241m";

	// Walk SGR codes across a rendered line and ensure no background leaks into borders or EOL.
	const assertNoBgLeak = (line: string, context: string, expectedOuterBg?: string) => {
		let bg: string | null = null;
		let i = 0;
		while (i < line.length) {
			if (line.charCodeAt(i) === 0x1b && line[i + 1] === "[") {
				let j = i + 2;
				while (j < line.length && (line.charCodeAt(j) < 0x40 || line.charCodeAt(j) > 0x7e)) j++;
				if (line[j] === "m") {
					const parts = line.slice(i + 2, j).split(";");
					for (let k = 0; k < parts.length; k++) {
						const code = Number.parseInt(parts[k] || "0", 10);
						if (code === 0 || code === 49) bg = null;
						else if ((code >= 40 && code <= 47) || (code >= 100 && code <= 107)) bg = String(code);
						else if (code === 48) {
							const step = parts[k + 1] === "2" ? 4 : 2;
							bg = parts.slice(k, k + step + 1).join(";");
							k += step;
						} else if (code === 38) {
							k += parts[k + 1] === "2" ? 4 : 2;
						}
					}
				}
				i = j + 1;
				continue;
			}
			if (line[i] === "│") {
				if (expectedOuterBg) {
					assert.equal(bg, expectedOuterBg, `${context}: outer bg lost at │: ${JSON.stringify(line)}`);
				} else {
					assert.equal(bg, null, `${context}: pill bg bled across │: ${JSON.stringify(line)}`);
				}
			}
			i++;
		}
		assert.equal(bg, null, `${context}: bg still active at EOL: ${JSON.stringify(line)}`);
	};

	const tableMd = [
		"| PR | 状态 / 评审 | Head SHA | 主线冲突 | 新检视意见 | CI 最终状态 | 重跑情况 |",
		"| --- | --- | --- | --- | --- | --- | --- |",
		"| [sgl-project/sglang#44363](https://github.com/sgl-project/sglang/pull/44363) | OPEN · Ready · `APPROVED` | `1b6d9f8c`（原 `89d3b7f4`） | 无冲突（`MERGEABLE`） | 1 条评论（`/approve-ci`） | **有失败 & 进行中**：17 项成功（含 `Lint`、`PR Test (NPU)`）；`PR Test Base` 失败；`PR Test (AMD)` 排队中（含失败 job） | `PR Test Base` 无重跑权限；`PR Test (AMD)` 未结束（且 attempt 2）未重跑 |",
		"| [sgl-project/sglang#44364](https://github.com/sgl-project/sglang/pull/44364) | OPEN · Ready · `REVIEW_REQUIRED`（新增 `@OrangeRedeng` `APPROVED`） | `6a0b5296`（原 `2db3f70c`） | 无冲突（`MERGEABLE`） | 1 条 review（`APPROVED`） | **核心全绿，AMD 排队含失败**：18 项成功（含 `PR Test Base`、`PR Test (NPU)`、`Lint`）；`PR Test (AMD)` 排队中（含失败 job） | `PR Test (AMD)` 未结束（且 attempt 2）未重跑 |",
	].join("\n");

	let cfg: MarkdownRenderConfig = { ...DEFAULT_CONFIG };
	const uninstall = installMarkdownPatch({
		getConfig: () => cfg,
		getPillBgAnsi: () => pillBg,
		isFullscreen: () => true,
	});
	try {
		for (const richProse of [true, false]) {
			cfg = { ...DEFAULT_CONFIG, richProse };
			bumpRenderVersion();
			for (const width of [60, 80, 100, 120, 140]) {
				const md = new Markdown(tableMd, 1, 0, createTestTheme());
				const lines = md.render(width);
				for (const [idx, line] of lines.entries()) {
					assert.ok(visibleWidth(line) <= width, `width overflow at ${width} line ${idx}`);
					assertNoBgLeak(line, `richProse=${richProse} w=${width} line=${idx}`);
				}
				// Continuation line of wrapped inline code `PR Test Base` must re-open the pill bg.
				const baseRow = lines.find((l) => stripTerminalSequences(l).includes("Base 无重"));
				if (baseRow) {
					assert.ok(
						baseRow.includes("48;2;28;32;51mBase"),
						`wrapped pill continuation should re-open pill bg: ${JSON.stringify(baseRow)}`,
					);
				}
			}
		}

		// CJK kinsoku prevents orphan leading comma in table cells (`核心全绿，` instead of `\n，AMD`).
		cfg = { ...DEFAULT_CONFIG };
		bumpRenderVersion();
		const plain120 = plain(new Markdown(tableMd, 1, 0, createTestTheme()).render(120)).join("\n");
		assert.ok(
			!plain120.includes("│ ，AMD"),
			`comma must not be orphaned at start of table cell line:\n${plain120}`,
		);

		// Wrapped heading with inline code pills also closes pill bg when richProse is disabled.
		cfg = { ...DEFAULT_CONFIG, richProse: false, inlineCodePills: true };
		bumpRenderVersion();
		const headingLines = new Markdown(
			"### Check `PR Test Base (Ascend NPU)` status",
			0,
			0,
			createTestTheme(),
		).render(24);
		for (const [idx, line] of headingLines.entries()) {
			assertNoBgLeak(line, `heading richProse=false line=${idx}`);
		}

		// User message table with outer bgColor preserves outer background across borders.
		cfg = { ...DEFAULT_CONFIG };
		bumpRenderVersion();
		const userTable = new Markdown(
			"| Col A | Col B |\n| --- | --- |\n| `PR Test Base` | `PR Test (AMD)` |",
			0,
			0,
			createTestTheme(),
			{ bgColor: (t) => `${outerBg}${t}\x1b[49m` },
		).render(28);
		for (const [idx, line] of userTable.entries()) {
			assertNoBgLeak(line, `userTable line=${idx}`, "48;2;214;225;241");
		}
	} finally {
		uninstall();
	}
});

test("wrapRichAnsi closes open backgrounds and strikethrough across literal newlines and avoids phantom trailing lines", () => {
	const pillBg = "\x1b[48;2;28;32;51m";
	// Short lines separated by literal newline with open bg/strikethrough must still close at line end.
	const splitLines = wrapRichAnsi(`${pillBg}\x1b[9mfirst\nsecond\x1b[29m\x1b[49m`, 20);
	assert.equal(splitLines.length, 2);
	assert.ok(splitLines[0]!.includes("\x1b[29;49m"), `line 0 must close strike+bg: ${JSON.stringify(splitLines[0])}`);
	assert.ok(splitLines[1]!.includes("9;48;2;28;32;51msecond"), `line 1 must reopen strike+bg: ${JSON.stringify(splitLines[1])}`);

	// Trailing space inside styled span right at wrap boundary must not emit a phantom blank line.
	const trailingSpace = wrapRichAnsi(`${pillBg}PR Test `, 7);
	assert.equal(trailingSpace.length, 1);
	assert.equal(stripTerminalSequences(trailingSpace[0]!), "PR Test");
	assert.ok(trailingSpace[0]!.endsWith("\x1b[49m"));
});



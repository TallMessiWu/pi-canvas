import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
	Markdown,
	stripTerminalSequences,
	visibleWidth,
	type MarkdownTheme,
	type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import { DEFAULT_CONFIG, loadConfig, saveConfig, type MarkdownRenderConfig } from "./config.ts";
import { repairNestedFences } from "./fence-repair.ts";
import { bumpRenderVersion, installMarkdownPatch } from "./patch.ts";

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
	const dir = mkdtempSync(join(tmpdir(), "pi-md-render-"));
	try {
		const file = join(dir, "config.json");
		assert.deepEqual(loadConfig(file), DEFAULT_CONFIG);
		saveConfig({ ...DEFAULT_CONFIG, maxMarkdownDepth: 99, inlineCodePills: false }, file);
		const reloaded = loadConfig(file);
		assert.equal(reloaded.maxMarkdownDepth, 5);
		assert.equal(reloaded.inlineCodePills, false);
		assert.equal(reloaded.richProse, true);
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



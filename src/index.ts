import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
	DEFAULT_CONFIG,
	formatConfigSummary,
	getConfigPath,
	loadConfig,
	saveConfig,
	type MarkdownRenderConfig,
} from "./config.ts";
import { repairNestedFences } from "./fence-repair.ts";
import { isMathLang, normalizeLatex, preprocessMarkdownMath, renderEnhancedLatex } from "./math.ts";
import {
	isMermaidLang,
	renderMermaidDiagram,
	stripRedundantMermaidWarnings,
} from "./mermaid.ts";
import {
	bumpRenderVersion,
	defaultPillBgAnsi,
	installMarkdownPatch,
	setActiveContext,
	setActiveTui,
} from "./patch.ts";

const WIDGET_ID = "pi-canvas-tui-ref";

export default function piCanvas(pi: ExtensionAPI): void {
	let config: MarkdownRenderConfig = loadConfig();

	const uninstall = installMarkdownPatch({
		getConfig: () => config,
		getPillBgAnsi: defaultPillBgAnsi,
		onlyTranscriptMarkdown: true,
	});

	pi.registerMarkdownTransformer(
		(markdown, context) => {
			if (!config.enabled) return markdown;
			if (context?.messageType === "assistant-thinking") return markdown;
			let out = markdown;
			if (config.repairNestedFences) {
				out = repairNestedFences(out);
			}
			if (config.math) {
				out = preprocessMarkdownMath(out);
			}
			if (config.mermaid && typeof context?.availableWidth === "number") {
				out = stripRedundantMermaidWarnings(out, context.availableWidth);
			}
			return out;
		},
		{
			messageTypes: ["user", "assistant", "custom", "summary"],
		},
	);

	pi.on("session_start", (_event, ctx) => {
		setActiveContext(ctx);
		if (!ctx.hasUI) return;
		// Zero-height widget obtains a live TUI reference for fullscreen checks and invalidation.
		ctx.ui.setWidget(
			WIDGET_ID,
			(tui) => {
				setActiveTui(tui);
				return { render: () => [], invalidate() {} };
			},
			{ placement: "belowEditor" },
		);
		bumpRenderVersion();
	});

	pi.on("session_shutdown", () => {
		setActiveTui(undefined);
		setActiveContext(undefined);
		uninstall();
	});

	pi.registerCommand("canvas", {
		description: "Configure pi-canvas rich TUI rendering (diffs, Mermaid, math, images, callouts, markdown cards)",
		getArgumentCompletions: (prefix) => {
			const items = [
				{ value: "status", label: "status", description: "Show current settings" },
				{ value: "on", label: "on", description: "Enable rich pi-canvas rendering" },
				{ value: "off", label: "off", description: "Use Pi's native Markdown renderer" },
				{ value: "depth 0", label: "depth 0", description: "Do not preview ```markdown blocks" },
				{
					value: "depth 1",
					label: "depth 1",
					description: "Preview 1 level of ```markdown blocks (default)",
				},
				{
					value: "depth 2",
					label: "depth 2",
					description: "Preview up to 2 nested ```markdown levels",
				},
				{ value: "prose on", label: "prose on", description: "Clean headings and bullet markers" },
				{ value: "prose off", label: "prose off", description: "Keep Pi's default headings and bullets" },
				{ value: "pills on", label: "pills on", description: "Background highlight for inline code" },
				{ value: "pills off", label: "pills off", description: "Disable inline code background pills" },
				{ value: "boxes on", label: "boxes on", description: "Rounded boxes for code blocks" },
				{ value: "boxes off", label: "boxes off", description: "Use Pi's default code fences" },
				{
					value: "diff on",
					label: "diff on",
					description: "Theme-colored +/- backgrounds, line numbers, syntax highlight, and word diff",
				},
				{ value: "diff off", label: "diff off", description: "Render diff blocks as plain code" },
				{ value: "mermaid on", label: "mermaid on", description: "Render Mermaid diagrams and dialects" },
				{ value: "mermaid off", label: "mermaid off", description: "Disable Mermaid card rendering" },
				{ value: "math on", label: "math on", description: "Enhanced LaTeX inline/display/fenced math" },
				{ value: "math off", label: "math off", description: "Use Pi's default LaTeX renderer" },
				{ value: "callouts on", label: "callouts on", description: "Render GitHub alerts and inline HTML tags" },
				{ value: "callouts off", label: "callouts off", description: "Keep raw blockquotes and HTML tags" },
				{
					value: "images auto",
					label: "images auto",
					description: "Upgrade complex math and wide Mermaid to Kitty/iTerm2 PNGs (default)",
				},
				{
					value: "images always",
					label: "images always",
					description: "Render all display math and Mermaid diagrams as inline PNGs",
				},
				{
					value: "images off",
					label: "images off",
					description: "Pure Unicode/ASCII rendering only (no inline images)",
				},
				{
					value: "repair on",
					label: "repair on",
					description: "Auto-repair mismatched nested fences",
				},
				{
					value: "repair off",
					label: "repair off",
					description: "Disable nested fence auto-repair",
				},
				{ value: "reset", label: "reset", description: "Reset all settings to defaults" },
			];
			const lower = prefix.toLowerCase();
			return items.filter((item) => item.value.startsWith(lower));
		},
		handler: async (args, ctx) => {
			const parts = args.trim().toLowerCase().split(/\s+/).filter(Boolean);
			const cmd = parts[0] ?? "status";
			const arg = parts[1];

			const apply = (next: Partial<MarkdownRenderConfig>, message?: string) => {
				config = { ...config, ...next };
				try {
					saveConfig(config);
				} catch (err) {
					ctx.ui.notify(
						`Failed to save config (${getConfigPath()}): ${err instanceof Error ? err.message : String(err)}`,
						"warning",
					);
				}
				bumpRenderVersion();
				ctx.ui.notify(message ?? `pi-canvas: ${formatConfigSummary(config)}`, "info");
			};

			switch (cmd) {
				case "status":
					ctx.ui.notify(`pi-canvas: ${formatConfigSummary(config)}`, "info");
					return;
				case "on":
					apply({ enabled: true });
					return;
				case "off":
					apply({ enabled: false });
					return;
				case "reset":
					apply({ ...DEFAULT_CONFIG }, `pi-canvas reset: ${formatConfigSummary(DEFAULT_CONFIG)}`);
					return;
				case "depth": {
					const parsed = Number.parseInt(arg ?? "", 10);
					if (Number.isNaN(parsed) || parsed < 0 || parsed > 5) {
						ctx.ui.notify("Usage: /canvas depth <0..5>", "warning");
						return;
					}
					apply({ maxMarkdownDepth: parsed });
					return;
				}
				case "images": {
					if (!arg) {
						const nextOrder: Record<MarkdownRenderConfig["images"], MarkdownRenderConfig["images"]> = {
							auto: "always",
							always: "off",
							off: "auto",
						};
						apply({ images: nextOrder[config.images] });
						return;
					}
					if (arg === "auto" || arg === "always" || arg === "off") {
						apply({ images: arg });
						return;
					}
					if (arg === "on") {
						apply({ images: "auto" });
						return;
					}
					ctx.ui.notify("Usage: /canvas images [auto|always|off]", "warning");
					return;
				}
				case "prose":
				case "pills":
				case "boxes":
				case "diff":
				case "diffs":
				case "mermaid":
				case "math":
				case "callouts":
				case "repair": {
					const keyMap: Record<string, keyof MarkdownRenderConfig> = {
						prose: "richProse",
						pills: "inlineCodePills",
						boxes: "codeBoxes",
						diff: "diffs",
						diffs: "diffs",
						mermaid: "mermaid",
						math: "math",
						callouts: "callouts",
						repair: "repairNestedFences",
					};
					const key = keyMap[cmd]!;
					let nextVal: boolean;
					if (arg === "on" || arg === "true" || arg === "1") nextVal = true;
					else if (arg === "off" || arg === "false" || arg === "0") nextVal = false;
					else if (!arg) nextVal = !config[key];
					else {
						ctx.ui.notify(`Usage: /canvas ${cmd} [on|off]`, "warning");
						return;
					}
					apply({ [key]: nextVal });
					return;
				}
				default:
					ctx.ui.notify(
						"Usage: /canvas [status|on|off|depth <0..5>|prose|pills|boxes|diff|mermaid|math|callouts|images <auto|always|off>|repair|reset]",
						"warning",
					);
			}
		},
	});
}

export { repairNestedFences, isMarkdownLang } from "./fence-repair.ts";
export { DEFAULT_CONFIG, loadConfig, saveConfig, normalizeConfig } from "./config.ts";
export { installMarkdownPatch } from "./patch.ts";
export { renderCodeBox, renderImageCard, renderMarkdownPreviewCard, renderRichPreviewCard, stripMarkers } from "./box.ts";
export {
	computeIntraLineDiff,
	detectImplicitDiff,
	detectLanguageFromPath,
	extractDiffSubLang,
	inferLanguageFromCode,
	inferLanguageFromMarkdownContext,
	isDiffLang,
	parseDiff,
	renderDiffBox,
	renderDiffLines,
	resolveDiffPalette,
} from "./diff.ts";
export { isMathLang, normalizeLatex, preprocessMarkdownMath, renderEnhancedLatex } from "./math.ts";
export { isMermaidLang, renderMermaidDiagram, stripRedundantMermaidWarnings } from "./mermaid.ts";
export { parseCallout, normalizeInlineHtmlTokens } from "./callout.ts";
export {
	clearGraphicsCache,
	isClosedCodeFence,
	renderMathImage,
	renderMermaidImage,
	resolveBeautifulMermaidSvg,
	resolveGraphicsPalette,
	shouldUseMathImage,
	supportsTerminalImages,
} from "./graphics.ts";

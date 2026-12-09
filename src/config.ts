import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export type ImageRenderMode = "auto" | "always" | "off";

export interface MarkdownRenderConfig {
	/** Master toggle for rich rendering (headings, bullets, code boxes, markdown previews). */
	enabled: boolean;
	/**
	 * How many nested levels of ```markdown / ```md fenced blocks to render as preview cards.
	 * - 0: do not expand ```markdown blocks (render them as normal syntax-highlighted code blocks)
	 * - 1 (default): render reply Markdown + 1 level of ```markdown preview + code blocks inside it;
	 *                a ```markdown block inside a ```markdown block stays a code block
	 * - 2+: allow recursive ```markdown preview cards up to N levels (also bounded by minPreviewWidth)
	 */
	maxMarkdownDepth: number;
	/** Replace ### / #### heading prefixes and - list markers with clean typography. */
	richProse: boolean;
	/** Render inline `code` spans with a subtle theme background pill. */
	inlineCodePills: boolean;
	/** Draw rounded boxes with language labels and copy buttons for fenced code blocks. */
	codeBoxes: boolean;
	/** Render fenced ```diff / ```patch blocks with theme-colored +/- row backgrounds, line numbers, and intra-line highlights. */
	diffs: boolean;
	/** Auto-repair mismatched nested fences inside ```markdown blocks before lexing. */
	repairNestedFences: boolean;
	/** Render Mermaid diagrams (including nested blocks, dialect fences, and LR->TD auto-reflow). */
	mermaid: boolean;
	/** Enhanced LaTeX math rendering (inline, display, fenced ```math/```latex, extended commands, width fallback). */
	math: boolean;
	/** Render GitHub-style callout alerts (> [!NOTE], > [!WARNING], etc.) and safe inline HTML (<br>, <sup>, <sub>, <kbd>). */
	callouts: boolean;
	/**
	 * Inline terminal image rendering (Kitty / iTerm2 graphics protocol) for complex LaTeX and Mermaid diagrams:
	 * - "auto" (default): upgrade complex/degraded display math and wide/unrenderable Mermaid blocks to crisp PNGs
	 * - "always": render all display math and Mermaid blocks as crisp PNGs when the terminal supports images
	 * - "off": pure Unicode/ASCII text rendering only
	 */
	images: ImageRenderMode;
	/** Minimum inner content width required to render a nested markdown preview card. */
	minPreviewWidth: number;
}

export const DEFAULT_CONFIG: Readonly<MarkdownRenderConfig> = Object.freeze({
	enabled: true,
	maxMarkdownDepth: 1,
	richProse: true,
	inlineCodePills: true,
	codeBoxes: true,
	diffs: true,
	repairNestedFences: true,
	mermaid: true,
	math: true,
	callouts: true,
	images: "auto",
	minPreviewWidth: 24,
});

export function getConfigPath(): string {
	const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
	return join(agentDir, "pi-canvas.json");
}

function getLegacyConfigPath(): string {
	const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
	return join(agentDir, "pi-markdown-render.json");
}

function clampDepth(value: unknown, fallback: number): number {
	if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
	return Math.max(0, Math.min(5, Math.floor(value)));
}

function clampWidth(value: unknown, fallback: number): number {
	if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
	return Math.max(16, Math.min(80, Math.floor(value)));
}

function normalizeImageMode(value: unknown, fallback: ImageRenderMode): ImageRenderMode {
	if (value === "auto" || value === "always" || value === "off") return value;
	if (value === true) return "auto";
	if (value === false) return "off";
	return fallback;
}

export function normalizeConfig(raw: unknown): MarkdownRenderConfig {
	const src = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
	return {
		enabled: typeof src.enabled === "boolean" ? src.enabled : DEFAULT_CONFIG.enabled,
		maxMarkdownDepth: clampDepth(src.maxMarkdownDepth, DEFAULT_CONFIG.maxMarkdownDepth),
		richProse: typeof src.richProse === "boolean" ? src.richProse : DEFAULT_CONFIG.richProse,
		inlineCodePills:
			typeof src.inlineCodePills === "boolean" ? src.inlineCodePills : DEFAULT_CONFIG.inlineCodePills,
		codeBoxes: typeof src.codeBoxes === "boolean" ? src.codeBoxes : DEFAULT_CONFIG.codeBoxes,
		diffs: typeof src.diffs === "boolean" ? src.diffs : DEFAULT_CONFIG.diffs,
		repairNestedFences:
			typeof src.repairNestedFences === "boolean"
				? src.repairNestedFences
				: DEFAULT_CONFIG.repairNestedFences,
		mermaid: typeof src.mermaid === "boolean" ? src.mermaid : DEFAULT_CONFIG.mermaid,
		math: typeof src.math === "boolean" ? src.math : DEFAULT_CONFIG.math,
		callouts: typeof src.callouts === "boolean" ? src.callouts : DEFAULT_CONFIG.callouts,
		images: normalizeImageMode(src.images, DEFAULT_CONFIG.images),
		minPreviewWidth: clampWidth(src.minPreviewWidth, DEFAULT_CONFIG.minPreviewWidth),
	};
}

export function loadConfig(configPath?: string): MarkdownRenderConfig {
	const resolvedPath = configPath ?? getConfigPath();
	try {
		const pathToRead =
			!existsSync(resolvedPath) && configPath === undefined && existsSync(getLegacyConfigPath())
				? getLegacyConfigPath()
				: resolvedPath;
		if (!existsSync(pathToRead)) return { ...DEFAULT_CONFIG };
		const parsed = JSON.parse(readFileSync(pathToRead, "utf8"));
		return normalizeConfig(parsed);
	} catch {
		return { ...DEFAULT_CONFIG };
	}
}

export function saveConfig(config: MarkdownRenderConfig, configPath: string = getConfigPath()): void {
	const normalized = normalizeConfig(config);
	mkdirSync(dirname(configPath), { recursive: true });
	writeFileSync(configPath, `${JSON.stringify(normalized, null, 2)}\n`, "utf8");
}

export function formatConfigSummary(config: MarkdownRenderConfig): string {
	return [
		`render=${config.enabled ? "on" : "off"}`,
		`depth=${config.maxMarkdownDepth}`,
		`prose=${config.richProse ? "on" : "off"}`,
		`pills=${config.inlineCodePills ? "on" : "off"}`,
		`boxes=${config.codeBoxes ? "on" : "off"}`,
		`diffs=${config.diffs ? "on" : "off"}`,
		`mermaid=${config.mermaid ? "on" : "off"}`,
		`math=${config.math ? "on" : "off"}`,
		`callouts=${config.callouts ? "on" : "off"}`,
		`images=${config.images}`,
		`repair=${config.repairNestedFences ? "on" : "off"}`,
	].join(" · ");
}

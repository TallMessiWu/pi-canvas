# pi-markdown-render

Rich inline Markdown rendering for the [Pi](https://pi.dev) coding-agent TUI:

- **Rich prose rendering** — removes raw `###` / `####` heading hashes (renders clean visual heading hierarchy), replaces `- ` with depth-aware bullets (`•`, `◦`, `▪`) and task checkboxes (`☑`, `☐`), and highlights inline `` `code` `` spans with a subtle theme background pill.
- **Mermaid diagram rendering** — renders ```` ```mermaid ```` and dialect fences (`flowchart`, `graph`, `sequenceDiagram`, `stateDiagram`, `stateDiagram-v2`, `classDiagram`, `erDiagram`, `pie`, `mindmap`, `timeline`, `gitGraph`, `gantt`) everywhere (top-level, inside lists/blockquotes, and inside ```` ```markdown ```` preview cards), with bidirectional `LR`↔`TD` reflow when wide flowcharts exceed terminal width, clickable `raw`/`diagram`/`image` toggle, and `⧉ copy`.
- **Inline terminal image rendering (Kitty / iTerm2)** — on terminals supporting Kitty or iTerm2 graphics (Rex, Kitty, Ghostty, WezTerm, Warp, iTerm2), automatically upgrades complex/degraded LaTeX display formulas (via `mathjax-full`) and wide/reflowed or unrenderable Mermaid diagrams (via `beautiful-mermaid` + `@resvg/resvg-js`) into crisp, theme-matched HiDPI PNG images with disk caching and worker-thread CJK rasterization. Controlled via `/md-render images auto|always|off` (default `auto`).
- **Enhanced LaTeX / math rendering** — renders inline `$...$` / `\(...\)` (including spaced `$ x + y $`), display `$$...$$` / `\[...\]` (including mid-paragraph multi-line blocks), and fenced ```` ```math ```` / ```` ```latex ```` / ```` ```tex ```` / ```` ```katex ```` cards with `raw`/`preview` toggle and `⧉ copy`; normalizes common LaTeX macros (`\implies`, `\iff`, `\coloneqq`, `\triangleq`, `\mathbb{E}`, `\textcolor`, `\xrightarrow`, `\tag`, `\label`, `\nonumber`, `\dcases`, `\\[4pt]`, etc.) and gracefully wraps compact Unicode math when 2D layouts exceed viewport width.
- **GitHub callouts & inline HTML** — renders `> [!NOTE]`, `> [!TIP]`, `> [!IMPORTANT]`, `> [!WARNING]`, `> [!CAUTION]` alerts with colored left bars and semantic icons, plus `<br>`, `<sup>`, `<sub>`, and `<kbd>` inline tags.
- **Recursive ```` ```markdown ```` preview cards** — fenced `markdown` / `md` / `gfm` / `mdx` blocks render directly as formatted Markdown inside rounded preview cards (including nested syntax-highlighted code blocks, Mermaid diagrams, math formulas, and callouts inside them), with clickable `raw`/`preview` toggle and `⧉ copy` (copies exact raw Markdown source).
- **Rounded code boxes** — non-markdown fenced code blocks render in rounded cards with language label, syntax highlighting, clean wrapping, and click-to-copy.
- **Theme-aware diff rendering** — fenced ```` ```diff ```` / ```` ```patch ```` blocks render with full-width theme backgrounds (`toolSuccessBg` for `+`, `toolErrorBg` for `-`, `toolPendingBg` for `@@` hunk headers, and clean canvas contrast for unchanged context lines), dual old/new line numbers parsed from `@@` headers, file path & `+N -M` header stats, syntax highlighting when a file path or language hint is present, and subtle intra-line word-diff emphasis on paired edits.
- **Nested fence auto-repair** — safely promotes mismatched outer ```` ```markdown ```` fences when a model embeds ```` ```python ```` / ```` ```mermaid ```` / ```` ```suggestion ```` inside a 3-backtick markdown block, preventing the rest of the reply from collapsing into a raw code block.
- **Compatible with `pi-cc-extensions`** — chains `Markdown.prototype.handleMouse` cleanly, never touches `renderTable` or `AssistantMessageComponent.prototype.updateContent`, and protects pre-rendered Mermaid diagrams from pill background bleed and wrapping corruption.

## Nesting Depth Policy

`maxMarkdownDepth` controls how many nested levels of ```` ```markdown ```` blocks are expanded as preview cards (default **`1`**):

- **Depth 0**: assistant reply Markdown is rendered (headings, bullets, pills, code boxes, Mermaid, math, callouts).
- **Depth 1** *(default)*: ```` ```markdown ```` blocks inside the reply render as preview cards, and code blocks / Mermaid diagrams / math / callouts inside them also render richly.
- **Depth 2+**: a ```` ```markdown ```` block inside another ```` ```markdown ```` block stays a regular syntax-highlighted code block at `depth=1` (since it is usually a literal documentation example), or expands recursively if you run `/md-render depth 2`. Also guarded by `minPreviewWidth` (24 cols) so narrow panes never crush nested borders.

## Install

```bash
pi install git:github.com/TallMessiWu/pi-markdown-render
```

Then run `/reload` inside Pi.

## Commands

| Command | Description |
|---|---|
| `/md-render` | Show current configuration |
| `/md-render on \| off` | Enable or disable rich rendering |
| `/md-render depth <0..5>` | Set nested ```` ```markdown ```` preview depth (default `1`) |
| `/md-render prose [on\|off]` | Toggle clean headings and bullets |
| `/md-render pills [on\|off]` | Toggle inline code background pills |
| `/md-render boxes [on\|off]` | Toggle rounded code boxes |
| `/md-render diff [on\|off]` | Toggle theme-colored diff rendering |
| `/md-render mermaid [on\|off]` | Toggle Mermaid diagram rendering |
| `/md-render math [on\|off]` | Toggle enhanced LaTeX / math rendering |
| `/md-render callouts [on\|off]` | Toggle GitHub callout alerts & inline HTML tags |
| `/md-render images [auto\|always\|off]` | Control Kitty/iTerm2 PNG rendering for complex LaTeX & Mermaid (default `auto`) |
| `/md-render repair [on\|off]` | Toggle nested fence auto-repair |
| `/md-render reset` | Reset settings to defaults |

Configuration is stored in `~/.pi/agent/pi-markdown-render.json`.

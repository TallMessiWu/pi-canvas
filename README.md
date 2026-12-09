# pi-canvas

Rich TUI rendering canvas for the [Pi](https://pi.dev) coding-agent:

- **Rich prose & CJK typography** — removes raw `###` / `####` heading hashes (renders clean visual heading hierarchy), replaces `- ` with depth-aware bullets (`•`, `◦`, `▪`) and task checkboxes (`☑`, `☐`), highlights inline `` `code` `` spans with a subtle theme background pill, and applies CJK kinsoku line-breaking.
- **GitHub-style theme-aware diff rendering** — renders ```` ```diff ```` / ```` ```patch ```` / ```` ```udiff ```` (plus combined tags like ```` ```diff:python ````, pre-numbered PR anchored diffs, and unambiguous diffs inside language-tagged or bare fences) with full-width theme backgrounds (`toolSuccessBg` for `+`, `toolErrorBg` for `-`, `toolPendingBg` for `@@` hunk headers, clean canvas for unchanged context), dual/single line numbers, `+N -M` header stats, multi-layer language detection & syntax highlighting, and subtle intra-line word-diff emphasis on paired edits.
- **Mermaid diagram rendering** — renders ```` ```mermaid ```` and dialect fences (`flowchart`, `graph`, `sequenceDiagram`, `stateDiagram`, `stateDiagram-v2`, `classDiagram`, `erDiagram`, `pie`, `mindmap`, `timeline`, `gitGraph`, `gantt`) everywhere (top-level, inside lists/blockquotes, and inside ```` ```markdown ```` preview cards), with bidirectional `LR`↔`TD` reflow when wide flowcharts exceed terminal width, clickable `raw`/`diagram`/`image` toggle, and `⧉ copy`.
- **Inline terminal image rendering (Kitty / iTerm2)** — on terminals supporting Kitty or iTerm2 graphics (Rex, Kitty, Ghostty, WezTerm, Warp, iTerm2), automatically upgrades complex/degraded LaTeX display formulas (via `mathjax-full`) and wide/reflowed or unrenderable Mermaid diagrams (via `beautiful-mermaid` + `@resvg/resvg-js`) into crisp, theme-matched HiDPI PNG images with disk caching and worker-thread CJK rasterization. Controlled via `/canvas images auto|always|off` (default `auto`).
- **Enhanced LaTeX / math rendering** — renders inline `$...$` / `\(...\)` (including spaced `$ x + y $`), display `$$...$$` / `\[...\]` (including mid-paragraph multi-line blocks), and fenced ```` ```math ```` / ```` ```latex ```` / ```` ```tex ```` / ```` ```katex ```` cards with `raw`/`preview` toggle and `⧉ copy`; normalizes common LaTeX macros (`\implies`, `\iff`, `\coloneqq`, `\triangleq`, `\mathbb{E}`, `\textcolor`, `\xrightarrow`, `\tag`, `\label`, `\nonumber`, `\dcases`, `\\[4pt]`, etc.) and gracefully wraps compact Unicode math when 2D layouts exceed viewport width.
- **GitHub callouts & inline HTML** — renders `> [!NOTE]`, `> [!TIP]`, `> [!IMPORTANT]`, `> [!WARNING]`, `> [!CAUTION]` alerts with colored left bars and semantic icons, plus `<br>`, `<sup>`, `<sub>`, and `<kbd>` inline tags.
- **Recursive ```` ```markdown ```` preview cards** — fenced `markdown` / `md` / `gfm` / `mdx` blocks render directly as formatted Markdown inside rounded preview cards (including nested syntax-highlighted code blocks, diffs, Mermaid diagrams, math formulas, and callouts inside them), with clickable `raw`/`preview` toggle and `⧉ copy` (copies exact raw Markdown source).
- **Rounded code boxes & ScrollView resize anchor** — fenced code blocks render in rounded cards with language label, syntax highlighting, clean wrapping, and click-to-copy; terminal resizes keep scrolled-up reading position anchored cleanly.
- **Nested fence auto-repair** — safely promotes mismatched outer ```` ```markdown ```` fences when a model embeds ```` ```python ```` / ```` ```mermaid ```` / ```` ```suggestion ```` inside a 3-backtick markdown block, preventing the rest of the reply from collapsing into a raw code block.
- **Compatible with `pi-cc-extensions`** — chains `Markdown.prototype.handleMouse` cleanly, never touches `renderTable` or `AssistantMessageComponent.prototype.updateContent`, and protects pre-rendered Mermaid diagrams from pill background bleed and wrapping corruption.

## Nesting Depth Policy

`maxMarkdownDepth` controls how many nested levels of ```` ```markdown ```` blocks are expanded as preview cards (default **`1`**):

- **Depth 0**: assistant reply Markdown is rendered (headings, bullets, pills, code boxes, diffs, Mermaid, math, callouts).
- **Depth 1** *(default)*: ```` ```markdown ```` blocks inside the reply render as preview cards, and code blocks / diffs / Mermaid diagrams / math / callouts inside them also render richly.
- **Depth 2+**: a ```` ```markdown ```` block inside another ```` ```markdown ```` block stays a regular syntax-highlighted code block at `depth=1` (since it is usually a literal documentation example), or expands recursively if you run `/canvas depth 2`. Also guarded by `minPreviewWidth` (24 cols) so narrow panes never crush nested borders.

## Install

```bash
pi install git:github.com/TallMessiWu/pi-canvas
```

Then run `/reload` inside Pi.

## Commands

| Command | Description |
|---|---|
| `/canvas` | Show current configuration |
| `/canvas on \| off` | Enable or disable rich rendering |
| `/canvas depth <0..5>` | Set nested ```` ```markdown ```` preview depth (default `1`) |
| `/canvas prose [on\|off]` | Toggle clean headings and bullets |
| `/canvas pills [on\|off]` | Toggle inline code background pills |
| `/canvas boxes [on\|off]` | Toggle rounded code boxes |
| `/canvas diff [on\|off]` | Toggle theme-colored diff rendering |
| `/canvas mermaid [on\|off]` | Toggle Mermaid diagram rendering |
| `/canvas math [on\|off]` | Toggle enhanced LaTeX / math rendering |
| `/canvas callouts [on\|off]` | Toggle GitHub callout alerts & inline HTML tags |
| `/canvas images [auto\|always\|off]` | Control Kitty/iTerm2 PNG rendering for complex LaTeX & Mermaid (default `auto`) |
| `/canvas repair [on\|off]` | Toggle nested fence auto-repair |
| `/canvas reset` | Reset settings to defaults |

Configuration is stored in `~/.pi/agent/pi-canvas.json` (automatically reads legacy `~/.pi/agent/pi-markdown-render.json` if present).

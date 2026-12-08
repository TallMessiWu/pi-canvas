# pi-markdown-render

Rich inline Markdown rendering for the [Pi](https://pi.dev) coding-agent TUI:

- **Rich prose rendering** — removes raw `###` / `####` heading hashes (renders clean visual heading hierarchy), replaces `- ` with depth-aware bullets (`•`, `◦`, `▪`) and task checkboxes (`☑`, `☐`), and highlights inline `` `code` `` spans with a subtle theme background pill.
- **Recursive ```` ```markdown ```` preview cards** — fenced `markdown` / `md` / `gfm` / `mdx` blocks render directly as formatted Markdown inside rounded preview cards (including nested syntax-highlighted code blocks inside them), with clickable `raw`/`preview` toggle and `⧉ copy` (copies exact raw Markdown source).
- **Rounded code boxes** — non-markdown fenced code blocks render in rounded cards with language label, syntax highlighting, clean wrapping, and click-to-copy.
- **Nested fence auto-repair** — safely promotes mismatched outer ```` ```markdown ```` fences when a model embeds ```` ```python ```` / ```` ```suggestion ```` inside a 3-backtick markdown block, preventing the rest of the reply from collapsing into a raw code block.
- **Compatible with `pi-cc-extensions`** — chains `Markdown.prototype.handleMouse` cleanly, never touches `renderTable` or `AssistantMessageComponent.prototype.updateContent`, and preserves Mermaid rendering.

## Nesting Depth Policy

`maxMarkdownDepth` controls how many nested levels of ```` ```markdown ```` blocks are expanded as preview cards (default **`1`**):

- **Depth 0**: assistant reply Markdown is rendered (headings, bullets, pills, code boxes).
- **Depth 1** *(default)*: ```` ```markdown ```` blocks inside the reply render as preview cards, and code blocks inside them (e.g. `python`, `suggestion`, `bash`) render as rounded code boxes.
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
| `/md-render repair [on\|off]` | Toggle nested fence auto-repair |
| `/md-render reset` | Reset settings to defaults |

Configuration is stored in `~/.pi/agent/pi-markdown-render.json`.

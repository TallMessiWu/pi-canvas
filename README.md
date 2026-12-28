# pi-canvas

I wanted to read a diff or follow a Mermaid diagram without leaving [Pi](https://pi.dev). I also wanted to see how a README would look when Pi put the whole thing inside a Markdown code block.

`pi-canvas` renders all three directly in the conversation. You can switch back to the source or copy the original code from the card.

![Pi rendering a Python diff and a Mermaid flowchart for a cache lookup](https://raw.githubusercontent.com/TallMessiWu/pi-canvas/main/assets/preview.png)

## Install

Requires Node.js 22.19 or newer and Pi.

```bash
pi install npm:@tallmessiwu/pi-canvas
```

Run `/reload` in Pi. Then try asking:

> Show me a Python diff that fixes a cache lookup where 0 is a valid result. Draw the lookup as a Mermaid flowchart.

Click **raw** to inspect the diagram source, or **copy** to copy it. Run `/canvas off` to compare the same reply with Pi's default rendering.

## What changes

- **Markdown.** Headings, lists, checkboxes, inline code and GitHub callouts render in place. Line wrapping accounts for CJK punctuation. Resizing the terminal keeps your reading position when you scroll back.
- **Code and diffs.** Code blocks get a language label and a copy button. Diffs highlight added and removed lines, show line numbers when available, and emphasize changes within a line.
- **Mermaid.** Wide flowcharts can switch direction to fit the terminal. You can switch between the diagram and its source.
- **Math.** Inline and display LaTeX work in prose as well as fenced math blocks. In terminals with Kitty or iTerm2 graphics support, Pi can show complex formulas and diagrams as PNGs. Use `/canvas images off` for text only.
- **Nested Markdown.** If Pi writes a README inside a fenced Markdown block, you see the formatted README, including its code blocks, diagrams and diffs. **Copy** still gives you the Markdown source.

By default, one level of fenced Markdown expands. A second Markdown fence inside the first stays literal, which is handy when the README itself explains Markdown. Set `/canvas depth 2` to expand both, or `/canvas depth 0` to keep all Markdown fences literal. Normal replies still render at depth 0. Narrow cards stop expanding below the minimum preview width (24 columns by default).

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

## Compatibility

You can use this alongside `pi-cc-extensions`. The extension leaves table rendering alone and forwards mouse events so table copying still works.

## License

[MIT](https://github.com/TallMessiWu/pi-canvas/blob/main/LICENSE)

# Notes

Notes is a framework-independent CodeMirror 6 markdown editor. It edits the
markdown source and uses decorations for live preview. The package exports
TypeScript source for Bun and bundlers that support TypeScript.

## Use

Add `notes` as a dependency of the consuming project. In another Bun
workspace in this repository, use `"notes": "workspace:*"`, then run
`bun install`. Mount an editor:

```ts
import { getText, mountEditor } from "notes";

const parent = document.querySelector<HTMLElement>("#editor");
if (!parent) throw new Error("Missing editor container");

const view = mountEditor(parent, {
    text: "# Crow notes\n\nA **bold** word.\n",
    onChange(text) {
        console.log(text);
    },
});

const markdown = getText(view);
```

Call `view.destroy()` when the editor is no longer needed. `getText` returns the source with its line endings and final newline state.
`onChange` receives the source after a local edit. Remote changes do not call
`onChange`. Set `readOnly: true` for a non-editable view or `source: true` to
show markdown without live-preview decorations. Pass extra CodeMirror
extensions in `extensions`.

Away from the cursor, wiki links show their title or label and callouts show a
bold title with a tone for their kind. Task buttons expose their checked state.
The source remains available on the selected line. Theme colors use `--notes-*`
CSS variables and have standalone fallbacks.

Images accept the size suffixes `![alt|300](path)`, `![alt|300x200](path)` and
`![[image.png|300]]`. Hover over or focus an image to drag its width handle;
Left and Right adjust the width by 10 pixels, and double-click removes the size.
Read-only preview shows the size without a handle. Source mode shows the original
Markdown.

To create the CodeMirror state yourself, pass the same initial text to
`notesExtensions` so it selects the correct line separator:

```ts
import { EditorState } from "@codemirror/state";
import { notesExtensions } from "notes";

const text = "First\r\nSecond\r\n";
const state = EditorState.create({ doc: text, extensions: notesExtensions({ text }) });
```

## Fenced code

Closed fenced code blocks are syntax highlighted in live preview, source and
read-only editors. The first word after the opening fence selects a language,
without regard to case. Supported words are:

- JavaScript and JSX: `js`, `mjs`, `cjs`, `javascript`, `jsx`
- TypeScript and TSX: `ts`, `mts`, `cts`, `typescript`, `tsx`
- JSON: `json`, `jsonc`
- HTML and XML: `html`, `xml`
- CSS: `css`
- Python: `py`, `python`
- Shell: `sh`, `bash`, `zsh`, `shell`, `console`
- YAML: `yaml`, `yml`
- SQL: `sql`
- Go: `go`, `golang`
- Rust: `rs`, `rust`
- Diff: `diff`, `patch`

Unknown languages and unclosed fences stay plain. Highlighting does not change
the stored markdown. A registered widget for a fence language still takes
precedence when its source is not being edited.

The editor uses the CSS properties `--notes-syntax-comment`,
`--notes-syntax-string`, `--notes-syntax-number`, `--notes-syntax-keyword`,
`--notes-syntax-function`, `--notes-syntax-type`, `--notes-syntax-property`
and `--notes-syntax-tag`. Each has a neutral fallback when not set.

## Remote changes

`applyRemoteChange` takes a list of non-overlapping changes against the current
source. Offsets count UTF-16 code units in `getText(view)`, including both
characters of a CRLF. This differs from CodeMirror document positions when the
separator has more than one character. All changes are applied in one
transaction, map the selection, and stay out of local undo history.

```ts
import { applyRemoteChange, getText } from "notes";

const text = getText(view);
const start = text.indexOf("bold");
if (start !== -1) {
    applyRemoteChange(view, [{ from: start, to: start + 4, insert: "clear" }]);
}
```

## Widgets and embeds

Pass a `widgets` record keyed by fence language. A renderer receives the
language, the full fenced markdown source and a `replace` function. That
function replaces only the widget's source range. Use the block's `Edit source`
button or move the selection inside the block to show the source. The button
appears on hover, keyboard focus, or a touch device. Stale widget callbacks and
writes in a read-only editor are ignored.

```ts
const view = mountEditor(parent, {
    text: "```demo\nold\n```\n",
    widgets: {
        demo({ source, replace }) {
            const button = document.createElement("button");
            button.textContent = "Update";
            button.onclick = () => replace(source.replace("old", "new"));
            return button;
        },
    },
    resolveEmbed(target) {
        const element = document.createElement("span");
        element.textContent = target;
        return element;
    },
});
```

`resolveEmbed` resolves `![[target]]` to an element or returns `null` to leave
the source visible. For image embeds, `resolveImageEmbed` receives the target
without its size suffix and returns `{ element, image }` or `null`. Targets it
does not resolve are passed unchanged to `resolveEmbed`.

Top-level GFM tables appear as editable grids, with controls for rows, columns
and alignment. Alt+F10 focuses the table toolbar from a cell. A table can also
be opened as source. Pass `keepSource(from, to)` to keep a table as markdown when
another decoration needs its lines. The positions are CodeMirror document offsets.

## Example and tests

Run `bun run --cwd packages/notes demo` and open the printed address. Stop the
example with Ctrl+C. `NOTES_DEMO_PORT` changes its port.

Run `bun run test:core` from the repository root. The real-browser test also
runs when `NOTES_TEST_BROWSER` names a Chromium executable. Without it, the
browser test is skipped and the DOM tests use stubbed layout measurements.

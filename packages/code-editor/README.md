# @corvines/code-editor

A source-code editor built on CodeMirror 6. It shows line numbers, folds blocks, draws indent guides, highlights the active line, matches and auto-closes brackets, supports multiple cursors, and has a search panel and undo history. Tab indents the selection.

The editor holds only the text being edited. Loading, saving and conflicts belong to the caller.

## Entry points

- `@corvines/code-editor`: the framework-free core, `mountCodeEditor`.
- `@corvines/code-editor/react`: the `CodeEditor` component over the core. It takes `path`, `text`, `wordWrap`, `tabSize`, `onChange`, `onFocus` and `onBlur`, and its ref exposes `openFind()`, `scrollToLine(line)` and `focus()`. React is an optional peer dependency and is loaded only by this entry.
- `@corvines/code-editor/styles.css`: the editor chrome. Colours read the desktop theme variables (`--vera-*`) and fall back to `light-dark()` values outside the desktop shell.

## Core

```ts
const editor = mountCodeEditor(parent, {
    path: "src/index.ts",
    text: "export const a = 1;",
    wordWrap: false,
    tabSize: 4,
    onChange: (text) => {},
    onFocus: () => {},
    onBlur: () => {},
});
```

`mountCodeEditor(parent, options)` adds the class `code-editor` to `parent` and returns a handle:

| Member | Effect |
| --- | --- |
| `setText(text)` | Replaces the document without calling `onChange` and without adding to undo history. The cursor keeps its offset, clamped to the new length. Text equal to the document is a no-op, so an echo of the last `onChange` leaves the cursor and history alone. |
| `setOptions({ wordWrap, tabSize })` | Changes wrapping or the tab width. `tabSize` is 2, 4 or 8. |
| `openFind()` | Opens the search panel. |
| `scrollToLine(line)` | Moves the cursor to a 1-based line and centres it. Out-of-range lines clamp to the document. |
| `focus()` | Focuses the editor. |
| `destroy()` | Removes the editor and the `code-editor` class. |

The language comes from the file name in `path`, using `@codemirror/language-data`. Languages load on demand; until a language loads the file shows as plain text. Changing the file means mounting a new editor.

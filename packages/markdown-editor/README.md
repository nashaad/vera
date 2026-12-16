# @corvines/markdown-editor

A Markdown editor built on CodeMirror 6. The document is the Markdown source; live preview hides syntax markers on lines the cursor is not on and draws tables, columns, callouts and images in place.

The editor holds only the text being edited. Storage, revisions, saving and conflicts belong to the caller: it supplies the text, reads it back, and adds its own extensions for anything else.

## Entry points

- `@corvines/markdown-editor`: the framework-free core and the Notes extensions.
- `@corvines/markdown-editor/react`: a React component over the core. React is an optional peer dependency and is loaded only by this entry.
- `@corvines/markdown-editor/table`: table parsing and edits (`parseTable`, `insertRow`, `deleteRow`, `insertColumn`, `deleteColumn`, `alignColumn`, `editCell`) as plain text changes. It has no DOM or CodeMirror dependency.
- `@corvines/markdown-editor/wiki`: `parseWikiTarget` and `escapeWikiTitle` for `[[...]]` link targets. It has no DOM or CodeMirror dependency.
- `@corvines/markdown-editor/styles.css`: the editor theme.

## Core

```ts
const editor = mountMarkdownEditor(parent, {
    value: "# Title",
    onChange: (markdown) => {},
    flavour: notesFlavor,
    extensions: [],
});
```

`mountMarkdownEditor(parent, options)` adds the class `md-editor` to `parent` and returns a handle:

| Member | Effect |
| --- | --- |
| `view` | The CodeMirror `EditorView`. |
| `getValue()` | The current Markdown. |
| `setValue(text)` | Replaces the document without calling `onChange`. |
| `setReadOnly(flag)` | Locks or unlocks editing. |
| `getSourceMode()`, `setSourceMode(flag)` | Source mode shows every marker and drops widgets. Mod-Alt-S toggles it and calls `onSourceModeChange`. |
| `setExtensions(list)` | Replaces the extensions passed in `options.extensions`. |
| `focus()` | Focuses the editor. |
| `destroy()` | Removes the editor and the `md-editor` class. |

Options: `value`, `onChange`, `flavour` (extra Lezer Markdown syntax), `assets` (where dropped files go and how image refs resolve), `links` (a completion source), `onFollowLink` (called when a rendered `[[link]]` is clicked outside the cursor; the second argument reports Cmd or Ctrl), `extensions`, `readOnly`, `sourceMode`, `onSourceModeChange`, `autoFocus`, `className`.

## Notes extensions

| Export | Purpose |
| --- | --- |
| `notesFlavor` | Strikethrough, tables and task lists. |
| `notePreview`, `headings` | Callout widgets; the list of headings for `[[#heading]]` links. |
| `colEditor` | `[!col]` column blocks. |
| `tableGrid` | Tables drawn as grids with cell editing. While a cell is open, a toolbar above the table adds, deletes and aligns rows and columns, or opens the table source. |
| `tableReview` | A facet whose functions return markers to show in table cells. |
| `imagePreview`, `imageResolver` | Inline images; the function that turns an image ref into a URL inside rendered widgets. |
| `navigation`, `mouseSelection`, `emphasisKeys` | Cursor movement, selection and emphasis keys. |
| `formatSelection`, `hasFormattingText` | Inline formatting commands. |
| `renderNote(text, resolve?)` | Sanitised HTML for a note. |

# Notes

Helpers for applying remote edits to a CodeMirror 6 view that edits Markdown source. The editor itself is `@corvines/markdown-editor`. The package exports TypeScript source for Bun and bundlers that support TypeScript.

## Exports

- `separatorCompartment` and `lineSeparator(text)`: the view's line separator. `lineSeparator` returns `\r\n` or `\r` when the text uses only that line break, and `\n` otherwise. Mount the view with `separatorCompartment.of(EditorState.lineSeparator.of(lineSeparator(text)))`.
- `applyRemoteChange(view, changes)`: applies `SourceChange` spans (`from`, `to`, `insert`, as offsets into the source text with its own line breaks) in one transaction. The cursor maps through the change and local undo history is kept. A change that leaves the text with mixed line breaks switches the separator to `\n`. Overlapping or out-of-range spans throw a `RangeError` and change nothing.
- `remoteChange`: the annotation on transactions made by `applyRemoteChange`.

`view.state.sliceDoc()` returns the source with the line separator in use.

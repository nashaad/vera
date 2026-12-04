import { EditorView } from "@codemirror/view";

// Typing the third backtick of a fence opens the block: the closing fence
// goes in immediately, so the code block exists as a shape before there
// is anything in it, and there is no unterminated fence swallowing the
// rest of the document while you type.

const FENCE_CHARS = new Set(["`", "~"]);

export const fenceAutoClose = EditorView.inputHandler.of(
  (view, from, to, text) => {
    if (!FENCE_CHARS.has(text)) return false;
    if (view.state.readOnly) return false;

    const line = view.state.doc.lineAt(from);
    const before = view.state.doc.sliceString(line.from, from);
    const after = view.state.doc.sliceString(to, line.to);

    // Only the moment the opening fence completes, on an otherwise empty
    // line: two of the same char behind the cursor, nothing ahead.
    if (before !== text + text || after !== "") return false;

    // Already closed by a previous auto-close (or by hand).
    const next =
      line.number < view.state.doc.lines
        ? view.state.doc.line(line.number + 1).text.trim()
        : "";
    if (next === text.repeat(3)) return false;

    const open = text;
    const close = `\n${text.repeat(3)}`;
    view.dispatch({
      changes: { from, to, insert: open + close },
      selection: { anchor: from + open.length },
      userEvent: "input.type",
      scrollIntoView: true,
    });
    return true;
  },
);

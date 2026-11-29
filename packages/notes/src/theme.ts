import { EditorView } from "@codemirror/view";

export const previewTheme = EditorView.baseTheme({
    ".cm-note-marker, .cm-note-bullet": { opacity: "0.55" },
    ".cm-note-h1": { fontSize: "1.875em", fontWeight: "700" },
    ".cm-note-h2": { fontSize: "1.5em", fontWeight: "700" },
    ".cm-note-h3": { fontSize: "1.25em", fontWeight: "600" },
    ".cm-note-h4, .cm-note-h5, .cm-note-h6": { fontWeight: "600" },
    ".cm-note-bold": { fontWeight: "700" },
    ".cm-note-italic": { fontStyle: "italic" },
    ".cm-note-strike": { textDecoration: "line-through" },
    ".cm-note-link": { color: "#4189bd", textDecoration: "underline" },
    ".cm-note-inline-code, .cm-note-code-block, .cm-note-table": { fontFamily: "monospace", backgroundColor: "rgba(128,128,128,.12)" },
    ".cm-note-quote, .cm-note-callout": { borderLeft: "3px solid #888", paddingLeft: "0.75em" },
    ".cm-note-callout": { borderLeftColor: "#4189bd", backgroundColor: "rgba(65,137,189,.1)" },
    ".cm-note-checkbox": { width: "1em", height: "1em", padding: "0", marginRight: "0.25em", verticalAlign: "middle" },
    ".cm-note-image": { maxWidth: "100%", maxHeight: "340px", verticalAlign: "middle" },
    ".cm-note-rule": { display: "inline-block", width: "100%", borderTop: "1px solid #888", verticalAlign: "middle" },
    ".cm-note-id": { fontSize: "0.8em", borderRadius: "0.3em", padding: "0.1em 0.3em", backgroundColor: "rgba(128,128,128,.16)" },
    ".cm-note-edit-source": { display: "block", marginTop: "0.25em" },
});

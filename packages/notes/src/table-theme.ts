import { EditorView } from "@codemirror/view";

export const tableTheme = EditorView.baseTheme({
    ".cm-note-table-grid": { padding: "0.4em 0", maxWidth: "100%", contain: "inline-size" },
    ".cm-note-table-scroll": { overflowX: "auto", maxWidth: "100%" },
    ".cm-note-table-grid table": { borderCollapse: "collapse", minWidth: "100%" },
    ".cm-note-table-grid th, .cm-note-table-grid td": {
        border: "1px solid var(--notes-border, #999)", padding: "0.35em 0.55em", minWidth: "5em", verticalAlign: "top", textAlign: "left",
    },
    ".cm-note-table-grid th": { backgroundColor: "var(--notes-table-header-background, rgba(128,128,128,.12))", fontWeight: "600" },
    ".cm-note-table-toolbar": { display: "flex", flexWrap: "wrap", gap: "0.25em", paddingBottom: "0.3em" },
    ".cm-note-table-toolbar[hidden]": { display: "none" },
    ".cm-note-table-toolbar button": { font: "inherit", padding: "0.15em 0.4em" },
    ".cm-note-table-input": { boxSizing: "border-box", width: "100%", minWidth: "4em", font: "inherit", color: "inherit", background: "transparent", border: "0", outline: "2px solid var(--notes-focus, #4189bd)" },
});

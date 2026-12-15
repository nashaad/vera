import codeEditorTheme from "@corvines/code-editor/styles.css" with { type: "text" };

const EDITOR_STYLE_ID = "code-editor-theme";

// Added once: the package CSS is imported as text and every editor surface shares it.
export function installEditorStyle(): void {
    if (typeof document === "undefined" || document.getElementById(EDITOR_STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = EDITOR_STYLE_ID;
    style.textContent = codeEditorTheme;
    document.head.append(style);
}

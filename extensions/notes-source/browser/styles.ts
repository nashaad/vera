const STYLE_ID = "notes-source-style";

export function installStyle(doc: Document): void {
    if (doc.getElementById(STYLE_ID)) return;
    const style = doc.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
        .page:has(.notes-source) { display: flex; flex-direction: column; box-sizing: border-box; height: 100dvh; }
        .page > div:has(> .notes-source) { flex: 1 1 0; min-height: 0; }
        .notes-source { display: flex; flex-direction: column; height: 100%; min-height: 0; min-width: 0; color: var(--vera-text); background: var(--vera-surface-panel); font-family: var(--vera-font-ui); }
        .notes-source-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: calc(var(--vera-space) * 2); padding: calc(var(--vera-space) * 3.5) calc(var(--vera-space) * 4.5); border-bottom: thin solid var(--vera-border); }
        .notes-source-title { flex: 1 1 0; min-width: 0; margin: 0; overflow-wrap: anywhere; font-size: calc(var(--vera-font-size) * 22 / 13); font-weight: 500; }
        .notes-source-status { color: var(--vera-text-muted); font-size: var(--vera-font-size-label); overflow-wrap: anywhere; }
        .notes-source-error { color: var(--vera-danger); }
        .notes-source-empty { padding: calc(var(--vera-space) * 6) calc(var(--vera-space) * 3); text-align: center; }
        .notes-source-empty:not(.notes-source-error) { color: var(--vera-text-muted); }
        .notes-source-notice { margin: calc(var(--vera-space) * 3) calc(var(--vera-space) * 4.5) 0; color: var(--vera-danger); overflow-wrap: anywhere; }
        .notes-source-notice[hidden] { display: none; }
        .notes-source-content { flex: 1 1 0; min-height: 0; overflow: auto; min-width: 0; padding: calc(var(--vera-space) * 4) calc(var(--vera-space) * 4.5); }
        .notes-source-content .cm-editor { min-width: 0; color: var(--vera-text); background: transparent; font-family: var(--vera-font-code); font-size: var(--vera-font-size-code, var(--vera-font-size)); }
        .notes-source-content .cm-editor.cm-focused { outline: none; }
        .notes-source-content .cm-content { caret-color: var(--vera-focus); }
        .notes-source-content .cm-cursor, .notes-source-content .cm-dropCursor { border-left-color: var(--vera-focus); }
        .notes-source-content .cm-selectionBackground { background: var(--vera-selection) !important; }
        .notes-source-content .cm-scroller { font-family: inherit; overflow: auto; }
        @media (max-height: 480px) {
            .page:has(.notes-source) { height: auto; min-height: 100dvh; }
            .notes-source { height: auto; min-height: calc(var(--vera-row-height) * 12); }
            .notes-source-content { overflow: visible; }
        }
    `;
    doc.head.append(style);
}

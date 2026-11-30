const STYLE_ID = "notes-page-style";

export function installStyle(): void {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
        .notes-page { padding: 24px; max-width: 1200px; margin: 0 auto; }
        .notes-header, .notes-tools, .notes-paging, .notes-editor-head { display: flex; align-items: center; gap: 12px; }
        .notes-header { justify-content: space-between; margin-bottom: 18px; flex-wrap: wrap; }
        .notes-header h1 { margin: 0; font-size: var(--vera-font-size-title); font-weight: 600; }
        .notes-header-actions, .notes-editor-actions, .notes-upload-tools, .notes-upload-choice { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
        .notes-upload-choice[hidden] { display: none; }
        .notes-upload-choice label { display: flex; align-items: center; gap: 8px; }
        .notes-upload-choice select { max-width: 240px; font: inherit; }
        .notes-tools { justify-content: flex-end; margin-bottom: 16px; }
        .notes-page button, .notes-page input { font: inherit; }
        .notes-button, .notes-search { border: 1px solid var(--vera-border-input); border-radius: var(--vera-radius-sm); padding: 6px 10px; background: var(--vera-surface-panel); color: var(--vera-text); }
        .notes-button:hover:not(:disabled) { background: var(--vera-surface-hover); }
        .notes-button:disabled { opacity: .5; cursor: default; }
        .notes-search { width: min(240px, 100%); }
        .notes-layout { display: grid; grid-template-columns: minmax(180px, 220px) minmax(0, 1fr); gap: 16px; align-items: start; }
        .notes-list { display: flex; flex-direction: column; gap: 6px; }
        .notes-row { display: block; width: 100%; padding: 10px 12px; border: 1px solid var(--vera-border); border-radius: var(--vera-radius-sm); text-align: left; background: var(--vera-surface-panel); }
        .notes-row:hover { background: var(--vera-surface-hover); }
        .notes-row[aria-current="true"] { border-color: var(--vera-focus); }
        .notes-row-title { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
        .notes-row-date, .notes-muted, .notes-status { color: var(--vera-text-muted); font-size: var(--vera-font-size-label); }
        .notes-paging { justify-content: space-between; margin-top: 8px; }
        .notes-editor { min-height: 490px; border: 1px solid var(--vera-border); border-radius: var(--vera-radius); background: var(--vera-surface-panel); }
        .notes-editor-head { justify-content: space-between; padding: 14px 18px; border-bottom: 1px solid var(--vera-border); }
        .notes-editor-actions { padding: 10px 18px; border-bottom: 1px solid var(--vera-border); }
        .notes-image-missing { display: inline-block; padding: 8px; color: var(--vera-text-muted); border: 1px dashed var(--vera-border-input); overflow-wrap: anywhere; }
        .notes-image-missing[hidden], .notes-image img[hidden] { display: none; }
        .notes-editor-picker { position: relative; flex: none; }
        .notes-editor-menu { position: absolute; z-index: 2; right: 0; min-width: 200px; padding: 4px; border: 1px solid var(--vera-border); border-radius: var(--vera-radius-sm); background: var(--vera-surface-panel); }
        .notes-editor-menu[hidden] { display: none; }
        .notes-editor-menu button { display: block; width: 100%; padding: 7px 10px; border: 0; text-align: left; color: var(--vera-text); background: transparent; }
        .notes-editor-menu button:hover, .notes-editor-menu button:focus-visible { background: var(--vera-surface-hover); }
        .notes-editor-menu [aria-checked="true"]::before { content: '✓ '; }
        .notes-draft-chips { display: flex; flex-wrap: wrap; gap: 6px; padding: 12px 18px 0; }
        .notes-draft-chips[hidden] { display: none; }
        .notes-draft-chips button { padding: 4px 8px; border: 1px solid var(--vera-border-input); border-radius: var(--vera-radius-sm); background: var(--vera-surface-panel); color: var(--vera-text); font-size: var(--vera-font-size-label); }
        .notes-draft-chips button:hover { background: var(--vera-surface-hover); }
        .notes-draft-chips button:focus-visible { outline: 2px solid var(--vera-focus); outline-offset: 2px; }
        .notes-context-notice { margin: 12px 18px 0; color: var(--vera-text-muted); font-size: var(--vera-font-size-label); }
        .notes-title { width: 100%; min-width: 0; border: 0; padding: 0; color: var(--vera-text); background: transparent; font-size: var(--vera-font-size-title) !important; font-weight: 600 !important; }
        .notes-tabs { display: flex; gap: 16px; padding: 8px 18px; border-bottom: 1px solid var(--vera-border); }
        .notes-tabs button { border: 0; padding: 6px 0; background: transparent; color: var(--vera-text-muted); }
        .notes-tabs button[aria-current] { color: var(--vera-text); border-bottom: 2px solid var(--vera-focus); }
        .notes-editor-content { padding: 16px 18px; }
        .notes-history { display: grid; grid-template-columns: minmax(120px, 180px) minmax(0, 1fr); gap: 12px; padding: 16px 18px; }
        .notes-history-row { display: block; width: 100%; text-align: left; padding: 8px; border: 0; background: transparent; color: var(--vera-text); overflow-wrap: anywhere; }
        .notes-history-row[aria-current] { background: var(--vera-surface-hover); }
        .notes-history-paging { display: flex; flex-direction: column; gap: 8px; }
        .notes-history-detail { display: flex; flex-direction: column; align-items: flex-start; min-width: 0; min-height: 360px; border-left: 1px solid var(--vera-border); padding-left: 12px; }
        .notes-history-detail > .notes-button { margin-top: auto; align-self: flex-end; }
        .notes-history-diff { white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; }
        .notes-history-diff ins { background: var(--vera-surface-hover); color: var(--vera-focus); text-decoration: none; }
        .notes-history-diff del { color: var(--vera-danger); }
        .notes-editor-content[hidden] { display: none; }
        .notes-editor-content .cm-editor { min-height: 360px; font-family: var(--vera-font-ui); font-size: var(--vera-font-size-body); background: transparent; }
        .notes-editor-content .cm-editor.cm-focused { outline: none; }
        .notes-editor-content .cm-scroller { font-family: inherit; }
        .notes-notice { margin: 12px 18px 0; padding: 10px 12px; border: 1px solid var(--vera-border-input); border-radius: var(--vera-radius-sm); }
        .notes-notice p { margin: 0 0 6px; }
        .notes-conflict { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; margin-top: 10px; }
        .notes-conflict-label { font-weight: 600; }
        .notes-conflict-actions { display: flex; gap: 8px; grid-column: 1 / -1; }
        .notes-notice pre { margin: 6px 0; white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; }
        .notes-backlinks { padding: 16px 18px; border-top: 1px solid var(--vera-border); }
        .notes-backlinks h2 { font-size: var(--vera-font-size-body); }
        .notes-backlink { display: flex; flex-direction: column; width: 100%; padding: 8px; text-align: left; border: 0; background: transparent; color: var(--vera-text); }
        .notes-backlink:hover { background: var(--vera-surface-hover); }
        .notes-embed { display: block; padding: 8px; border-left: 2px solid var(--vera-border-input); }
        .notes-context-menu { position: fixed; z-index: 2; padding: 4px; border: 1px solid var(--vera-border); background: var(--vera-surface-panel); }
        .notes-error { color: var(--vera-danger); }
        .notes-empty { padding: 22px; color: var(--vera-text-muted); }
        @media (max-width: 620px) {
            .notes-conflict { grid-template-columns: minmax(0, 1fr); gap: 0; }
            .notes-page { padding: 16px; }
            .notes-layout { grid-template-columns: minmax(0, 1fr); }
            .notes-list { max-height: 220px; overflow-y: auto; }
        }
    `;
    document.head.append(style);
}

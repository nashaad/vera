import editorTheme from "@corvines/markdown-editor/styles.css" with { type: "text" };
import { discoveryStyles } from "./discovery-styles.ts";
import { installSyntaxStyles } from "./syntax-styles.ts";

const STYLE_ID = "notes-page-style";
const THEME_ID = "notes-editor-theme";
// The cell editor input is appended to body, outside the page.
const EDITOR_PALETTE = ".notes-page, .notes-cell-input { --paper: var(--vera-surface-panel); --panel: var(--vera-surface-panel); --card: var(--vera-surface-panel); --raised: var(--vera-surface-raised); --line: var(--vera-border); --ink: var(--vera-text); --accent: var(--vera-accent); --link: var(--vera-link); --selection: var(--vera-selection); --muted: var(--vera-text-muted); --warning: var(--vera-warning); --success: var(--vera-success); --danger: var(--vera-danger); }";

export function installStyle(): void {
    installSyntaxStyles(document);
    if (document.getElementById(STYLE_ID)) return;
    const theme = document.createElement("style");
    theme.id = THEME_ID;
    theme.textContent = editorTheme;
    document.head.append(theme);
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
        .page:has(.notes-page) { display: flex; flex-direction: column; box-sizing: border-box; height: 100dvh; max-width: calc(var(--vera-space) * 300); padding: calc(var(--vera-space) * 6.5) calc(var(--vera-space) * 4); }
        .page > div:has(> .notes-page) { flex: 1 1 0; min-height: 0; }
        ${EDITOR_PALETTE}
        .notes-page { display: flex; flex-direction: column; height: 100%; min-width: 0; min-height: 0; color: var(--vera-text); font-family: var(--vera-font-ui); }
        .notes-paging, .notes-editor-head { display: flex; align-items: center; gap: calc(var(--vera-space) * 3); }
        .notes-editor-actions, .notes-upload-tools, .notes-upload-choice { display: flex; flex-wrap: wrap; align-items: center; gap: calc(var(--vera-space) * 2); }
        .notes-upload-choice[hidden] { display: none; }
        .notes-upload-choice label { display: flex; align-items: center; gap: calc(var(--vera-space) * 2); }
        .notes-upload-choice select { max-width: min(100%, calc(var(--vera-space) * 60)); min-height: var(--vera-row-height); padding: 0 calc(var(--vera-space) * 2); border: thin solid var(--vera-border-input); border-radius: var(--vera-radius); color: var(--vera-text); background: var(--vera-surface-input); font: inherit; }
        .notes-page button, .notes-page input, .notes-page select { font: inherit; }
        .notes-button, .notes-menu-trigger { display: inline-flex; justify-content: center; align-items: center; gap: calc(var(--vera-space) * 1.5); min-height: var(--vera-row-height); padding: 0 calc(var(--vera-space) * 3); border: thin solid var(--vera-border-input); border-radius: var(--vera-radius); color: var(--vera-text); background: transparent; cursor: pointer; transition: background var(--vera-motion); }
        .notes-button:hover:not(:disabled):not([aria-disabled="true"]), .notes-menu-trigger:hover:not(:disabled) { background: var(--vera-surface-hover); }
        .notes-button:disabled, .notes-button[aria-disabled="true"], .notes-menu-trigger:disabled { opacity: .5; cursor: default; }
        .notes-button-primary { color: var(--vera-accent-text); border-color: var(--vera-accent); background: var(--vera-accent); }
        .notes-button-primary:hover:not(:disabled) { color: var(--vera-accent-text); background: var(--vera-accent); filter: brightness(.94); }
        .notes-page :where(button, input, select):focus-visible { outline: thin solid var(--vera-focus); outline-offset: calc(var(--vera-space) / 2); }
        .notes-menu-trigger svg { display: block; flex: none; width: calc(var(--vera-space) * 4); height: calc(var(--vera-space) * 4); }
        .notes-menu-trigger[aria-label="More"] { width: var(--vera-row-height); padding: 0; }
        .notes-search { flex: 1; min-width: 0; width: 100%; padding: 0; border: 0; outline: 0; color: var(--vera-text); background: transparent; }
        .notes-search::placeholder { color: var(--vera-text-muted); opacity: 1; }
        .notes-page .notes-search:focus-visible { outline: 0; }
        .notes-layout { display: grid; flex: 1 1 0; min-height: 0; grid-template-columns: minmax(9rem, 16%) minmax(calc(var(--vera-space) * 40), calc(var(--vera-space) * 55)) minmax(0, 1fr); gap: calc(var(--vera-space) * 4); }
        .notes-page button:not([class]) {background:var(--vera-surface-raised);color:var(--vera-text);border:0;border-radius:var(--vera-radius-sm);padding:.35em .55em}
        .notes-layout aside { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
        .notes-list { display: flex; flex-direction: column; min-height: 0; overflow-y: auto; }
        .notes-row { display: block; width: 100%; padding: calc(var(--vera-space) * 2.5) calc(var(--vera-space) * 3); border: 0; border-radius: var(--vera-radius); text-align: left; color: var(--vera-text); background: transparent; }
        .notes-row:hover, .notes-backlink:hover, .notes-history-row:hover { background: var(--vera-surface-hover); }
        .notes-row[aria-current="true"], .notes-history-row[aria-current] { background: var(--vera-surface-selected); }
        .notes-row-title { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
        .notes-row-date, .notes-muted, .notes-status { color: var(--vera-text-muted); font-size: var(--vera-font-size-label); }
        .notes-paging { justify-content: space-between; margin-top: calc(var(--vera-space) * 2); flex-wrap: wrap; }
        .notes-tab-editor { flex: 1; width: 100%; min-height: 0; border: 0; }
        .notes-editor { display: flex; flex-direction: column; container-type: inline-size; min-width: 0; min-height: 0; border: thin solid var(--vera-border); border-radius: var(--vera-radius-lg); background: var(--vera-surface-panel); }
        .notes-editor-head { justify-content: space-between; flex-wrap: wrap; padding: calc(var(--vera-space) * 3.5) calc(var(--vera-space) * 4.5); }
        .notes-editor-actions { margin-left: auto; }
        .notes-image-missing { display: inline-block; padding: calc(var(--vera-space) * 2); color: var(--vera-text-muted); border: thin dashed var(--vera-border-input); overflow-wrap: anywhere; }
        .notes-image-missing[hidden], .notes-image img[hidden] { display: none; }
        .notes-menu { position: relative; flex: none; }
        .notes-menu-popup, .notes-context-menu { z-index: 10; box-sizing: border-box; min-width: min(calc(100vw - var(--vera-space) * 4), calc(var(--vera-space) * 50)); width: max-content; max-width: calc(100vw - var(--vera-space) * 4); max-height: 100vh; overflow: auto; padding: calc(var(--vera-space) * 1.5); border: thin solid var(--vera-border); border-radius: var(--vera-radius-lg); background: var(--vera-surface-menu); box-shadow: var(--vera-shadow); }
        .notes-context-menu { position: fixed; }
        .notes-menu-popup[hidden] { display: none; }
        .notes-menu-popup button, .notes-context-menu button { display: block; box-sizing: border-box; width: 100%; min-height: var(--vera-row-height); padding: calc(var(--vera-space) * 1.5) calc(var(--vera-space) * 3); border: 0; border-radius: var(--vera-radius); text-align: left; color: var(--vera-text); background: transparent; overflow-wrap: anywhere; }
        .notes-menu-popup button:hover, .notes-menu-popup button:focus-visible, .notes-context-menu button:hover, .notes-context-menu button:focus-visible { outline: none; background: var(--vera-surface-hover); }
        .notes-editor-menu [aria-checked="true"]::before { content: '✓ '; }
        .notes-draft-chips { display: flex; flex-wrap: wrap; gap: calc(var(--vera-space) * 1.5); padding: calc(var(--vera-space) * 3) calc(var(--vera-space) * 4.5) 0; }
        .notes-draft-chips[hidden] { display: none; }
        .notes-draft-chips button { padding: var(--vera-space) calc(var(--vera-space) * 2); border: thin solid var(--vera-border-input); border-radius: var(--vera-radius); background: transparent; color: var(--vera-text); font-size: var(--vera-font-size-label); }
        .notes-draft-chips button:hover { background: var(--vera-surface-hover); }
        .notes-context-notice, .notes-notice, .notes-upload-warnings { margin: calc(var(--vera-space) * 3) calc(var(--vera-space) * 4.5) 0; color: var(--vera-text-muted); font-size: var(--vera-font-size-label); }
        .notes-link-notice:empty { margin: 0; }
        .notes-title { flex: 1 1 calc(var(--vera-space) * 30); width: 100%; min-width: 0; border: 0; padding: 0; color: var(--vera-text); background: transparent; font-size: calc(var(--vera-font-size) * 22 / 13) !important; font-weight: 500 !important; }
        .notes-title:disabled { opacity: .5; }
        .notes-tabs { display: flex; gap: calc(var(--vera-space) * 4); padding: calc(var(--vera-space) * 2) calc(var(--vera-space) * 4.5) 0; border-bottom: thin solid var(--vera-border); }
        .notes-folder-page { padding: 24px; overflow: auto; }
        .notes-folder-page textarea { width: 100%; min-height: 5em; box-sizing: border-box; }
        .notes-page .notes-folder-page > button { align-self: stretch; text-align: start; background: transparent; }
        .notes-page .notes-folder-page textarea { background: var(--vera-surface); border: thin solid var(--vera-border); color:var(--vera-text); padding:.6rem; border-radius:var(--vera-radius); }
        .notes-page .notes-folder-page > button:hover { background:var(--vera-surface-hover); }
        .notes-tabs[hidden] { display: none; }
        .notes-tabs button { border: 0; padding: calc(var(--vera-space) * 1.5) 0; background: transparent; color: var(--vera-text-muted); }
        .notes-tabs button[aria-current] { color: var(--vera-text); border-bottom: thin solid var(--vera-focus); }
        .notes-revision { align-self: center; margin-left: auto; color: var(--vera-text-muted); font-size: var(--vera-font-size-label); }
        .notes-note-body { flex: 1 1 0; min-height: 0; overflow: auto; }
        .notes-note-body[hidden] { display: none; }
        .notes-history-panel { display: flex; flex: 1 1 0; min-height: 0; }
        .notes-history-panel[hidden] { display: none; }
        .notes-editor-content { max-width: calc(var(--vera-space) * 180); padding: calc(var(--vera-space) * 4) calc(var(--vera-space) * 4.5); }
        .notes-history { display: grid; flex: 1 1 0; min-height: 0; grid-template-columns: minmax(0, 1fr) minmax(0, 2fr); gap: calc(var(--vera-space) * 3); padding: calc(var(--vera-space) * 4) calc(var(--vera-space) * 4.5); }
        .notes-history-sidebar { min-height: 0; overflow: auto; }
        .notes-history-row { display: grid; grid-template-columns: auto minmax(0, 1fr); column-gap: calc(var(--vera-space) * 1.5); row-gap: var(--vera-space); width: 100%; min-width: 0; text-align: left; padding: calc(var(--vera-space) * 2); border: 0; border-radius: var(--vera-radius); background: transparent; color: var(--vera-text); white-space: nowrap; }
        .notes-history-row .notes-row-date { grid-column: 1 / -1; }
        .notes-history-author { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
        .notes-history-paging { display: flex; flex-direction: column; gap: calc(var(--vera-space) * 2); }
        .notes-history-detail { display: flex; flex-direction: column; align-items: flex-start; min-width: 0; min-height: 0; overflow: auto; border-left: thin solid var(--vera-border); padding-left: calc(var(--vera-space) * 3); }
        .notes-history-detail > .notes-button { margin-top: auto; align-self: flex-end; }
        .notes-history-diff { white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; }
        .notes-history-diff ins { color: var(--vera-diff-added, var(--vera-focus)); text-decoration: none; }
        .notes-history-diff del { color: var(--vera-diff-removed, var(--vera-danger)); }
        .notes-editor-content[hidden] { display: none; }
        .notes-editor-content .cm-editor { min-height: calc(var(--vera-row-height) * 10); font-family: var(--vera-font-ui); font-size: var(--vera-font-size-chat, var(--vera-font-size-body)); line-height: 1.6; background: transparent; }
        .notes-editor-content .cm-editor.cm-focused { outline: none; }
        .notes-editor-content .cm-content { caret-color: var(--vera-focus); }
        .notes-editor-content .cm-cursor, .notes-editor-content .cm-dropCursor { border-left-color: var(--vera-focus); }
        .notes-editor-content .cm-selectionBackground { background: var(--vera-selection) !important; }
        .notes-editor-content .cm-scroller { font-family: inherit; }
        .notes-conflict-label { font-weight: 500; }
        .notes-conflict-actions { display: flex; gap: calc(var(--vera-space) * 2); grid-column: 1 / -1; }
        .notes-notice pre { margin: calc(var(--vera-space) * 1.5) 0; white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; }
        .notes-backlinks { padding: calc(var(--vera-space) * 4) calc(var(--vera-space) * 4.5); border-top: thin solid var(--vera-border); }
        .notes-backlinks h2 { font-size: var(--vera-font-size-body); font-weight: 500; }
        .notes-backlink { display: flex; flex-direction: column; width: 100%; padding: calc(var(--vera-space) * 2); text-align: left; border: 0; border-radius: var(--vera-radius); background: transparent; color: var(--vera-text); }
        .notes-embed { display: block; padding: calc(var(--vera-space) * 2); border-left: thin solid var(--vera-border-input); }
        .notes-error { color: var(--vera-danger); }
        .notes-empty { padding: calc(var(--vera-space) * 6) calc(var(--vera-space) * 3); color: var(--vera-text-muted); text-align: center; }
        @media (max-width: 620px) {
            .page:has(.notes-page) { padding: calc(var(--vera-space) * 4) calc(var(--vera-space) * 3); }
            .notes-layout:not(.layout-side) { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, auto) minmax(0, 1fr); }
            .notes-list { max-height: calc(var(--vera-row-height) * 5); }
        }
        @container (max-width: 480px) {
            .notes-editor-head { align-items: flex-start; }
            .notes-title { flex-basis: 100%; }
            .notes-history { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, auto) minmax(0, 1fr); }
            .notes-history-sidebar { max-height: calc(var(--vera-row-height) * 5); }
            .notes-history-detail { border-left: 0; padding-left: 0; }
        }
        @media (max-height: 480px) {
            .page:has(.notes-page) { height: auto; min-height: 100dvh; }
            .notes-page { height: auto; }
            .notes-layout { min-height: calc(var(--vera-row-height) * 12); }
            .notes-editor { min-height: calc(var(--vera-row-height) * 12); }
        }

        ${discoveryStyles}
`;
    document.head.append(style);
}

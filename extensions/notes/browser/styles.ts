import { notesPalette } from "./palette.ts";
import { installSyntaxStyles } from "./syntax-styles.ts";

const STYLE_ID = "notes-page-style";

export function installStyle(): void {
    installSyntaxStyles(document);
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
        .page:has(.notes-page) { display: flex; flex-direction: column; box-sizing: border-box; height: 100dvh; max-width: calc(var(--vera-space) * 300); padding: calc(var(--vera-space) * 6.5) calc(var(--vera-space) * 4); }
        .page > div:has(> .notes-page) { flex: 1 1 0; min-height: 0; }
        .notes-page { ${notesPalette} display: flex; flex-direction: column; height: 100%; min-width: 0; min-height: 0; color: var(--vera-text); font-family: var(--vera-font-ui); }
        .notes-header, .notes-tools, .notes-paging, .notes-editor-head { display: flex; align-items: center; gap: calc(var(--vera-space) * 3); }
        .notes-header { justify-content: space-between; margin-bottom: calc(var(--vera-space) * 4); flex-wrap: wrap; }
        .notes-header h1 { margin: 0; font-size: calc(var(--vera-font-size) * 22 / 13); font-weight: 500; letter-spacing: calc(var(--vera-font-size) * -0.22 / 13); }
        .notes-header-actions, .notes-editor-actions, .notes-upload-tools, .notes-upload-choice { display: flex; flex-wrap: wrap; align-items: center; gap: calc(var(--vera-space) * 2); }
        .notes-upload-choice[hidden] { display: none; }
        .notes-upload-choice label { display: flex; align-items: center; gap: calc(var(--vera-space) * 2); }
        .notes-upload-choice select { max-width: min(100%, calc(var(--vera-space) * 60)); min-height: var(--vera-row-height); padding: 0 calc(var(--vera-space) * 2); border: thin solid var(--vera-border-input); border-radius: var(--vera-radius); color: var(--vera-text); background: var(--vera-surface-input); font: inherit; }
        .notes-tools { flex-wrap:wrap; margin-bottom: calc(var(--vera-space) * 4); }
        .notes-page button, .notes-page input, .notes-page select { font: inherit; }
        .notes-button, .notes-menu-trigger { display: inline-flex; justify-content: center; align-items: center; gap: calc(var(--vera-space) * 1.5); min-height: var(--vera-row-height); padding: 0 calc(var(--vera-space) * 3); border: thin solid var(--vera-border-input); border-radius: var(--vera-radius); color: var(--vera-text); background: transparent; cursor: pointer; transition: background var(--vera-motion); }
        .notes-button:hover:not(:disabled):not([aria-disabled="true"]), .notes-menu-trigger:hover:not(:disabled) { background: var(--vera-surface-hover); }
        .notes-button:disabled, .notes-button[aria-disabled="true"], .notes-menu-trigger:disabled { opacity: .5; cursor: default; }
        .notes-button-primary { color: var(--vera-accent-text); border-color: var(--vera-accent); background: var(--vera-accent); }
        .notes-button-primary:hover:not(:disabled) { color: var(--vera-accent-text); background: var(--vera-accent); filter: brightness(.94); }
        .notes-page :where(button, input, select):focus-visible { outline: thin solid var(--vera-focus); outline-offset: calc(var(--vera-space) / 2); }
        .notes-menu-trigger svg, .notes-search-field svg { display: block; flex: none; width: calc(var(--vera-space) * 4); height: calc(var(--vera-space) * 4); }
        .notes-menu-trigger[aria-label="More"] { width: var(--vera-row-height); padding: 0; }
        .notes-search-field { display: flex; align-items: center; gap: calc(var(--vera-space) * 2); width: min(100%, calc(var(--vera-space) * 55)); box-sizing: border-box; padding: 0 calc(var(--vera-space) * 3); min-height: var(--vera-row-height); border: thin solid var(--vera-border-input); border-radius: var(--vera-radius); color: var(--vera-text-muted); background: var(--vera-surface-input); }
        .notes-search-field:focus-within { border-color: var(--vera-focus); }
        .notes-search { flex: 1; min-width: 0; width: 100%; padding: 0; border: 0; outline: 0; color: var(--vera-text); background: transparent; }
        .notes-search::placeholder { color: var(--vera-text-muted); opacity: 1; }
        .notes-page .notes-search:focus-visible { outline: 0; }
        .notes-layout { display: grid; flex: 1 1 0; min-height: 0; grid-template-columns: minmax(9rem, 16%) minmax(calc(var(--vera-space) * 40), calc(var(--vera-space) * 55)) minmax(0, 1fr); gap: calc(var(--vera-space) * 4); }
        .notes-discovery-snippet {display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;color:var(--vera-text-muted);font-size:var(--vera-font-size-label)}
        .notes-discovery-snippet mark {background:var(--vera-warning);color:var(--vera-surface)}
        .notes-tools {gap:.35em;align-items:center}
        .notes-tools>div {display:flex;gap:.4em;align-items:center;flex-wrap:wrap}
        .notes-tools label {white-space:nowrap}
        .notes-filter-picker:popover-open {display:flex;gap:.4em}
        .notes-tree-branch { margin-inline-start:.55rem; padding-inline-start:.55rem; border-inline-start:1px solid var(--vera-border); }
        .notes-discovery-nav [aria-current="location"] { color:var(--vera-accent); font-weight:600; }
        .notes-discovery-nav button {text-align:left}
        .notes-discovery-nav { overflow:auto; min-width:0; border-inline-end:1px solid var(--vera-border); }
        .notes-discovery-nav button,.notes-discovery-nav strong {display:block;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        .notes-tools select,.notes-discovery-nav select,.notes-filter-picker {color:var(--vera-text);background:var(--vera-surface-raised);border:1px solid var(--vera-border);border-radius:var(--vera-radius)}
        .notes-page button:not([class]) {background:var(--vera-surface-raised);color:var(--vera-text);border:0;border-radius:var(--vera-radius-sm);padding:.35em .55em}
        .notes-discovery-nav textarea {width:100%;box-sizing:border-box;color:var(--vera-text);background:var(--vera-surface-input)}
        .notes-layout aside { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
        .notes-list { display: flex; flex-direction: column; min-height: 0; overflow-y: auto; }
        .notes-row { display: block; width: 100%; padding: calc(var(--vera-space) * 2.5) calc(var(--vera-space) * 3); border: 0; border-radius: var(--vera-radius); text-align: left; color: var(--vera-text); background: transparent; }
        .notes-row:hover, .notes-backlink:hover, .notes-history-row:hover { background: var(--vera-surface-hover); }
        .notes-row[aria-current="true"], .notes-history-row[aria-current] { background: var(--vera-surface-selected); }
        .notes-row-title { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
        .notes-row-date, .notes-muted, .notes-status { color: var(--vera-text-muted); font-size: var(--vera-font-size-label); }
        .notes-paging { justify-content: space-between; margin-top: calc(var(--vera-space) * 2); flex-wrap: wrap; }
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
        .notes-folder-page h1 button { font: inherit; color: inherit; padding: 0; background: transparent; border: 0; }
        .notes-folder-page textarea { width: 100%; min-height: 5em; box-sizing: border-box; }
        .notes-page .notes-folder-page h1 button { font: inherit; padding: 0; background: transparent; }
        .notes-page .notes-folder-page > button, .notes-page .notes-folder-result { align-self: stretch; text-align: start; background: transparent; }
        .notes-page .notes-folder-result { display: block; width: 100%; }
        .notes-page .notes-folder-page textarea { background: var(--vera-surface); border: thin solid var(--vera-border); color:var(--vera-text); padding:.6rem; border-radius:var(--vera-radius); }
        .notes-page .notes-folder-page > button:hover, .notes-page .notes-folder-result:hover { background:var(--vera-surface-hover); }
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
        .notes-page .notes-editor-content .cm-note-table-toolbar button { min-height: var(--vera-row-height); padding: 0 calc(var(--vera-space) * 3); border: thin solid var(--vera-border-input); border-radius: var(--vera-radius); color: var(--vera-text); background: transparent; }
        .notes-page .notes-editor-content .cm-note-table-toolbar button:hover:not(:disabled) { background: var(--vera-surface-hover); }
        .notes-editor-content :is(.cm-note-h1, .cm-note-h2, .cm-note-h3, .cm-note-h4, .cm-note-h5, .cm-note-h6) { font-weight: 500 !important; }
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
            .notes-layout { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, auto) minmax(0, 1fr); }
            .notes-list { max-height: calc(var(--vera-row-height) * 5); }
            .notes-search-field { width: 100%; }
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

        .page:has(.notes-page){max-width:none;padding:0}
        .notes-page .notes-layout{grid-template-columns:minmax(0,var(--notes-browse-width,55%)) 5px minmax(0,1fr);grid-template-rows:minmax(0,1fr);gap:0;min-height:0}
        .notes-discovery{display:flex;flex-direction:column;min-width:0;min-height:0;padding:1rem;border-inline-end:1px solid var(--vera-border);overflow:auto}
        .notes-discovery .notes-header{margin-bottom:.65rem}
        .notes-discovery .notes-tools{display:flex;flex-wrap:wrap;gap:.25rem;padding:.3rem;margin:0;background:var(--vera-surface-input);border:1px solid var(--vera-border-input);border-radius:var(--vera-radius)}
        .notes-discovery .notes-tools:focus-within{border-color:var(--vera-focus)}
        .notes-discovery .notes-search-field{flex:1 1 9ch;min-width:8ch;width:auto;padding:0 .3rem;border:0}
        .notes-tools>.notes-search-field svg{display:none}
        .notes-tools button{color:var(--vera-accent)}
        .notes-divider{cursor:col-resize;touch-action:none;background:transparent}.notes-divider:hover,.notes-divider:focus-visible{background:var(--vera-focus)}
        .notes-discovery-options{margin:.4rem 0 .65rem;color:var(--vera-text-muted)}
        .notes-discovery-options summary,.notes-document-actions summary{cursor:pointer;font-size:var(--vera-font-size-label)}
        .notes-discovery-options>div{display:flex;flex-wrap:wrap;align-items:center;gap:.75rem;padding:.5rem 0}
        .notes-discovery-columns{flex:1;min-height:0;display:grid;grid-template-columns:minmax(8rem,var(--notes-nav-width,32%)) 5px minmax(0,1fr);gap:0}
        .notes-discovery-nav{padding-inline-end:.4rem}.notes-discovery-nav strong{margin:.65rem 0 .25rem}
        .notes-page .notes-discovery-nav button{padding:.4rem .3rem;background:transparent;width:100%;text-align:start}
        .notes-page .notes-discovery-nav button:hover{background:var(--vera-surface-hover)}
        .notes-layout>.notes-editor{border:0;border-radius:0;background:var(--vera-surface)}
        .notes-page .notes-name-dialog{width:min(21rem,85vw);padding:1rem;color:var(--vera-text);background:var(--vera-surface-menu);border:1px solid var(--vera-border-input);border-radius:var(--vera-radius-lg);box-shadow:var(--vera-shadow)}
        .notes-name-dialog::backdrop{background:color-mix(in srgb,var(--vera-surface) 52%,transparent)}
        .notes-name-dialog label,.notes-name-dialog input{display:block;box-sizing:border-box;width:100%}
        .notes-name-dialog input{margin:.5rem 0 1rem;padding:.55rem .7rem;color:var(--vera-text);background:var(--vera-surface-input);border:1px solid var(--vera-border-input);border-radius:var(--vera-radius)}
        .notes-name-dialog footer{display:flex;justify-content:flex-end;gap:.5rem}
        .notes-document-actions{padding:.45rem .75rem;color:var(--vera-text-muted)}
        @media(max-width:640px){.notes-layout>.notes-divider{display:none}.notes-page .notes-layout{grid-template-columns:1fr;grid-template-rows:minmax(12rem,42%) minmax(0,1fr)}.notes-discovery{padding:.6rem}}
`;
    document.head.append(style);
}

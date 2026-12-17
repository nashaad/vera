import { discoveryStyles } from "./discovery-styles.ts";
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
        .notes-page { display: flex; flex-direction: column; height: 100%; min-width: 0; min-height: 0; color: var(--vera-text); font-family: var(--vera-font-ui); }
        .notes-paging { display: flex; align-items: center; gap: calc(var(--vera-space) * 3); }
        .notes-backlinks { flex: 0 1 auto; max-height: 40%; overflow-y: auto; display: flex; flex-direction: column; align-items: flex-start; gap: calc(var(--vera-space) * 2); margin-top: calc(var(--vera-space) * 4); padding-top: calc(var(--vera-space) * 2); border-top: thin solid var(--vera-border); }
        .notes-backlinks[hidden], .notes-backlinks [hidden] { display: none; }
        .notes-page .notes-backlinks-toggle, .notes-page .notes-backlinks-more { padding: 0; border: 0; color: var(--vera-text-muted); background: transparent; cursor: pointer; }
        .notes-page .notes-backlinks-toggle:hover, .notes-page .notes-backlinks-more:hover { color: var(--vera-text); }
        .notes-backlinks ul { display: flex; flex-direction: column; align-self: stretch; gap: calc(var(--vera-space)); margin: 0; padding: 0; list-style: none; }
        .notes-page .notes-backlink { display: flex; flex-direction: column; align-items: flex-start; width: 100%; min-width: 0; padding: calc(var(--vera-space)) calc(var(--vera-space) * 2); border: 0; border-radius: var(--vera-radius-sm); color: var(--vera-text); background: transparent; text-align: left; cursor: pointer; }
        .notes-page .notes-backlink:hover { background: var(--vera-surface-hover); }
        .notes-backlink-links { color: var(--vera-text-muted); font-size: var(--vera-font-size-label); }
        .notes-backlink-title { font-weight: 600; }
        .notes-backlink-text { max-width: 100%; overflow: hidden; color: var(--vera-text-muted); text-overflow: ellipsis; white-space: nowrap; }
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
        .notes-row:hover { background: var(--vera-surface-hover); }
        .notes-row[aria-current="true"] { background: var(--vera-surface-selected); }
        .notes-row-title { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
        .notes-row-date, .notes-muted, .notes-status { color: var(--vera-text-muted); font-size: var(--vera-font-size-label); }
        .notes-paging { justify-content: space-between; margin-top: calc(var(--vera-space) * 2); flex-wrap: wrap; }
        .notes-tab-editor { flex: 1 1 0; width: 100%; min-height: 12rem; border: 0; }
        .notes-page input.notes-title { flex: none; box-sizing: border-box; width: 100%; max-width: 740px; margin: 0 auto; padding: calc(var(--vera-space) * 4) 32px 0; border: 0; outline: none; background: transparent; color: var(--vera-text); font: 600 calc(var(--vera-font-size) * 2) / 1.3 var(--vera-font-family, system-ui); }
        .notes-full-width .notes-page input.notes-title { max-width: none; padding-left: 32px; padding-right: 32px; }
        .notes-editor { overflow: hidden; display: flex; flex-direction: column; container-type: inline-size; min-width: 0; min-height: 0; border: thin solid var(--vera-border); border-radius: var(--vera-radius-lg); background: var(--vera-surface-panel); }
        .notes-menu { position: relative; flex: none; }
        .notes-menu-popup, .notes-context-menu { z-index: 10; box-sizing: border-box; min-width: min(calc(100vw - var(--vera-space) * 4), calc(var(--vera-space) * 50)); width: max-content; max-width: calc(100vw - var(--vera-space) * 4); max-height: 100vh; overflow: auto; padding: calc(var(--vera-space) * 1.5); border: thin solid var(--vera-border); border-radius: var(--vera-radius-lg); background: var(--vera-surface-menu); box-shadow: var(--vera-shadow); }
        .notes-context-menu { position: fixed; }
        .notes-menu-popup[hidden] { display: none; }
        .notes-menu-popup button, .notes-context-menu button { display: block; box-sizing: border-box; width: 100%; min-height: var(--vera-row-height); padding: calc(var(--vera-space) * 1.5) calc(var(--vera-space) * 3); border: 0; border-radius: var(--vera-radius); text-align: left; color: var(--vera-text); background: transparent; overflow-wrap: anywhere; }
        .notes-menu-popup button:hover, .notes-menu-popup button:focus-visible, .notes-context-menu button:hover, .notes-context-menu button:focus-visible { outline: none; background: var(--vera-surface-hover); }
        .notes-notice { margin: calc(var(--vera-space) * 3) calc(var(--vera-space) * 4.5) 0; color: var(--vera-text-muted); font-size: var(--vera-font-size-label); }
        .notes-tabs { display: flex; gap: calc(var(--vera-space) * 4); padding: calc(var(--vera-space) * 2) calc(var(--vera-space) * 4.5) 0; }
        .notes-folder-page { padding: 24px; overflow: auto; }
        .notes-folder-page textarea { width: 100%; min-height: 5em; box-sizing: border-box; }
        .notes-page .notes-folder-page > button { align-self: stretch; text-align: start; background: transparent; }
        .notes-page .notes-folder-page textarea { background: var(--vera-surface); border: thin solid var(--vera-border); color:var(--vera-text); padding:.6rem; border-radius:var(--vera-radius); }
        .notes-page .notes-folder-page > button:hover { background:var(--vera-surface-hover); }
        .notes-tabs[hidden] { display: none; }
        .notes-tabs.lone-home .notes-tab-list, .notes-tabs.lone-home .notes-tab-add { visibility: hidden; }
        .notes-tabs button { border: 0; padding: calc(var(--vera-space) * 1.5) 0; background: transparent; color: var(--vera-text-muted); }
        .notes-tabs button[aria-current] { color: var(--vera-text); border-bottom: thin solid var(--vera-focus); }
        .notes-notice pre { margin: calc(var(--vera-space) * 1.5) 0; white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; }
        .notes-deleted { display: flex; flex: none; align-items: center; justify-content: space-between; gap: calc(var(--vera-space) * 3); box-sizing: border-box; width: 100%; max-width: 740px; margin: calc(var(--vera-space) * 2) auto 0; padding: calc(var(--vera-space) * 2) 32px; color: var(--vera-danger); font-size: var(--vera-font-size-label); }
        .notes-error { color: var(--vera-danger); }
        .notes-empty { padding: calc(var(--vera-space) * 6) calc(var(--vera-space) * 3); color: var(--vera-text-muted); text-align: center; }
        .notes-home { flex: 1; min-height: 0; overflow: auto; padding: calc(var(--vera-space) * 5.5) calc(var(--vera-space) * 7); container-type: inline-size; }
        .notes-home > * { max-width: 880px; }
        .notes-home-new { display: block; margin-bottom: calc(var(--vera-space) * 4); padding: calc(var(--vera-space) * 1.5) calc(var(--vera-space) * 3); border: thin solid var(--vera-border); border-radius: var(--vera-radius-lg); background: var(--vera-surface-raised); color: var(--vera-text); cursor: pointer; }
        .notes-home-new:hover { background: var(--vera-surface-hover); }
        .notes-home-label { margin: 0 0 calc(var(--vera-space) * 2); color: var(--vera-text-dim); font-size: 11px; font-weight: 600; letter-spacing: .08em; text-transform: uppercase; }
        .notes-home-cards { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: calc(var(--vera-space) * 2.5); margin-bottom: calc(var(--vera-space) * 5); }
        .notes-home-card { position: relative; border: thin solid var(--vera-border); border-radius: var(--vera-radius-lg); background: var(--vera-surface-raised); }
        .notes-home-card:hover { background: var(--vera-surface-hover); }
        .notes-page .notes-home-open { display: flex; flex-direction: column; gap: calc(var(--vera-space) * 1.25); width: 100%; height: 96px; padding: calc(var(--vera-space) * 2.5); border: 0; background: transparent; color: inherit; text-align: left; overflow: hidden; }
        .notes-home-card .notes-home-title { box-sizing: border-box; padding-right: calc(var(--vera-space) * 6); font-weight: 600; color: var(--vera-text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
        .notes-home-snippet { color: var(--vera-text-muted); font-size: var(--vera-font-size-label); line-height: 1.45; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
        .notes-page .notes-home-unpin { position: absolute; top: calc(var(--vera-space) * 2); right: calc(var(--vera-space) * 2); width: 22px; height: 22px; padding: 0; border: 0; border-radius: var(--vera-radius-sm); background: var(--vera-surface-selected); color: var(--vera-text-muted); line-height: 22px; }
        .notes-page .notes-home-unpin:hover { color: var(--vera-text); }
        .notes-home-recent { border-top: thin solid var(--vera-border); }
        .notes-page .notes-home-row { display: grid; grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr) 6.5em; gap: calc(var(--vera-space) * 2); align-items: baseline; width: 100%; padding: calc(var(--vera-space) * 2) var(--vera-space); border: 0; border-bottom: thin solid var(--vera-border); border-radius: 0; background: transparent; color: inherit; text-align: left; }
        .notes-page .notes-home-row:hover { background: var(--vera-surface-hover); }
        .notes-home-row > span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .notes-home-row .notes-home-title { color: var(--vera-text); font-weight: 500; }
        .notes-home-path { color: var(--vera-text-muted); }
        .notes-home-date { color: var(--vera-text-dim); font-size: var(--vera-font-size-label); text-align: right; }
        @container (max-width: 480px) {
            .notes-home-cards { grid-template-columns: minmax(0, 1fr); }
        }
        @container (max-width: 420px) {
            .notes-page .notes-home-row { grid-template-columns: minmax(0, 1fr) 6.5em; row-gap: 2px; }
            .notes-home-path { grid-row: 2; font-size: var(--vera-font-size-label); }
        }
        @media (max-width: 620px) {
            .page:has(.notes-page) { padding: calc(var(--vera-space) * 4) calc(var(--vera-space) * 3); }
            .notes-layout:not(.layout-side) { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, auto) minmax(0, 1fr); }
            .notes-list { max-height: calc(var(--vera-row-height) * 5); }
        }

        ${discoveryStyles}
        @media (max-height: 480px) {
            .page:has(.notes-page) { height: auto; min-height: 100dvh; }
            .notes-page { height: auto; }
            .notes-page .notes-layout { min-height: calc(var(--vera-row-height) * 12); }
            .notes-page .notes-layout:is(.layout-stacked, :not(.layout-side)) { grid-template-rows: minmax(12rem, auto) minmax(calc(var(--vera-row-height) * 12), 1fr); }
        }
`;
    document.head.append(style);
}

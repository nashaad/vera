const FOLDER_ICON = `url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2024%2024%22%20fill%3D%22none%22%20stroke%3D%22currentColor%22%20stroke-width%3D%221.5%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M4%206a1%201%200%200%201%201-1h4l2%202h8a1%201%200%200%201%201%201v10a1%201%200%200%201-1%201H5a1%201%200%200%201-1-1V6Z%22%2F%3E%3C%2Fsvg%3E") center/contain no-repeat`;

export const discoveryStyles = `
    .page:has(.notes-page) { max-width: none; padding: 0; }
    .notes-page .notes-layout { display: grid; grid-template-columns: minmax(0, var(--notes-browse-width, 68%)) 5px minmax(0, 1fr); grid-template-rows: minmax(0, 1fr); gap: 0; min-height: 0; }
    .notes-layout.reading-only { grid-template-columns: minmax(0, 1fr); }
    .notes-layout.reading-only > .notes-discovery, .notes-layout.reading-only > .notes-divider { display: none; }
    .notes-divider { cursor: col-resize; touch-action: none; background: transparent; }
    .notes-divider:hover, .notes-divider:focus-visible { background: var(--vera-focus); }
    .notes-discovery { display: flex; flex-direction: column; min-width: 0; min-height: 0; overflow: hidden; color: var(--vera-text); background: var(--vera-surface-sidebar); border-inline-end: 1px solid var(--vera-border-input); container-type: inline-size; }
    .notes-editor-column { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
    .notes-editor-column > :not(.notes-strip) { flex: 1 1 0; min-height: 0; }
    .notes-layout .notes-editor { border: 0; border-radius: 0; background: var(--vera-surface); }
    .notes-strip { display: flex; align-items: center; gap: var(--vera-space); padding: var(--vera-space) calc(var(--vera-space) * 1.75); min-height: 37px; box-sizing: border-box; border-bottom: 1px solid var(--vera-border-input); }
    .notes-page .notes-strip .reading-toggle { flex: none; white-space: nowrap; margin-inline-start: auto; padding: var(--vera-space) calc(var(--vera-space) * 2); border: 0; border-radius: var(--vera-radius-sm); background: transparent; color: var(--vera-text-muted); font-size: var(--vera-font-size-label); }
    .notes-tabs { display: flex; align-items: center; gap: var(--vera-space); flex: 1 1 auto; min-width: 0; }
    .notes-tab-list { display: flex; align-items: center; gap: 2px; min-width: 0; overflow-x: auto; scrollbar-width: none; }
    .notes-tab { display: flex; align-items: center; gap: calc(var(--vera-space) * 1.5); flex: 0 0 auto; width: 140px; height: 28px; box-sizing: border-box; padding: 0 var(--vera-space) 0 calc(var(--vera-space) * 2); border-radius: var(--vera-radius-sm); color: var(--vera-text-muted); font-size: var(--vera-font-size-label); cursor: default; user-select: none; }
    .notes-tab:hover { background: var(--vera-surface-hover); color: var(--vera-text); }
    .notes-tab[aria-selected=true] { background: var(--vera-surface-selected); color: var(--vera-text); }
    .notes-tab:focus-visible { outline: 2px solid var(--vera-focus); outline-offset: -2px; }
    .notes-tab-icon { flex: none; width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.2; stroke-linecap: round; stroke-linejoin: round; }
    .notes-tab-title { flex: 1 1 auto; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
    .notes-page .notes-tab-close { flex: none; display: grid; place-items: center; width: 18px; height: 18px; padding: 0; border: 0; border-radius: var(--vera-radius-sm); background: transparent; color: var(--vera-text-muted); font-size: 14px; line-height: 1; visibility: hidden; }
    .notes-tab:hover .notes-tab-close, .notes-tab[aria-selected=true] .notes-tab-close { visibility: visible; }
    .notes-page .notes-tab-close:hover { background: var(--vera-surface-hover); color: var(--vera-text); }
    .notes-page .notes-tab-add { flex: none; width: 28px; height: 28px; padding: 0; border: 0; border-radius: var(--vera-radius-sm); background: transparent; color: var(--vera-text-muted); font-size: 18px; line-height: 1; }
    .notes-page .notes-tab-add:hover { background: var(--vera-surface-hover); color: var(--vera-text); }
    .notes-page .notes-strip .reading-toggle:hover { background: var(--vera-surface-hover); color: var(--vera-text); }
    .discovery-parts { position: relative; flex: none; color: var(--vera-text-muted); }
    .discovery-parts summary { list-style: none; display: flex; align-items: center; justify-content: center; height: 28px; min-width: 28px; box-sizing: border-box; cursor: pointer; border-radius: var(--vera-radius-sm); padding: 0 calc(var(--vera-space) * 1.5); color: var(--vera-text-muted); font-size: calc(var(--vera-font-size) * 16 / 13); }
    .discovery-parts summary::-webkit-details-marker { display: none; }
    .discovery-parts[open] summary, .discovery-parts summary:hover { background: var(--vera-surface-selected); color: var(--vera-text); }
    .discovery-parts > div { position: fixed; z-index: 10; width: min(230px, calc(100vw - 12px)); box-sizing: border-box; padding: var(--vera-space); border: 1px solid var(--vera-border-input); border-radius: var(--vera-radius); background: var(--vera-surface-menu); box-shadow: var(--vera-shadow); }
    .discovery-parts label { position: relative; display: flex; align-items: center; justify-content: space-between; min-height: 30px; box-sizing: border-box; padding: var(--vera-space) calc(var(--vera-space) * 2.25); border-radius: var(--vera-radius-sm); cursor: pointer; color: var(--vera-text); font-weight: 400; white-space: nowrap; }
    .discovery-parts label:hover, .discovery-parts label:focus-within { background: color-mix(in srgb, var(--vera-text) 8%, transparent); }
    .discovery-parts label:has(input:focus-visible) { outline: 1px solid var(--vera-focus); outline-offset: -1px; }
    .discovery-parts label input { position: absolute; opacity: 0; width: 100%; height: 100%; inset: 0; margin: 0; cursor: pointer; }
    .discovery-parts label::after { content: ''; width: 5px; height: 10px; margin-right: calc(var(--vera-space) * 0.75); border: solid transparent; border-width: 0 1.5px 1.5px 0; transform: translateY(-1px) rotate(45deg); }
    .discovery-parts label:has(input:checked)::after { border-color: var(--vera-text-muted); }
    .notes-discovery.hide-tree .notes-tree, .notes-discovery.hide-results .notes-list, .notes-discovery:is(.hide-tree, .hide-results) .notes-branchbody > .notes-divider, .notes-discovery.hide-results > .notes-paging { display: none; }
    .notes-discovery.hide-results .notes-tree { flex: 1; width: auto; max-width: none; }
    .notes-discovery-head { flex: none; padding: calc(var(--vera-space) * 2.5) calc(var(--vera-space) * 3); }
    .discovery-heading { display: flex; align-items: center; gap: calc(var(--vera-space) * 1.5); margin: 0 0 calc(var(--vera-space) * 2.5); }
    .discovery-heading h1 { flex: 1; margin: 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: calc(var(--vera-font-size) * 16 / 13); font-weight: 600; }
    .notes-page .discovery-heading button { flex: none; height: 28px; min-width: 28px; padding: 0 calc(var(--vera-space) * 1.75); border: 0; border-radius: var(--vera-radius-sm); background: transparent; color: var(--vera-text-muted); }
    .notes-page .discovery-heading button:hover:not(:disabled) { background: var(--vera-surface-hover); color: var(--vera-text); }
    .notes-page .discovery-heading button:disabled { opacity: .45; }
    .notes-page .discovery-heading .notes-new-note { background: var(--vera-accent); color: var(--vera-surface); font-size: calc(var(--vera-font-size) * 16 / 13); }
    .notes-page .discovery-heading .notes-new-note:hover:not(:disabled) { background: var(--vera-accent); color: var(--vera-surface); filter: brightness(1.08); }
    .notes-page .discovery-heading .notes-back[hidden] { display: none; }
    .notes-search-settings { position: fixed; inset: auto; margin: 0; padding: calc(var(--vera-space) * 3); box-sizing: border-box; color: var(--vera-text); background: var(--vera-surface-menu); border: 1px solid var(--vera-border-input); border-radius: var(--vera-radius); box-shadow: var(--vera-shadow); font-size: var(--vera-font-size-label); }
    .notes-search-settings { width: min(300px, calc(100vw - 32px)); }
    .notes-filter-picker { position: fixed; inset: auto; margin: 0; padding: calc(var(--vera-space) * 3); width: min(290px, calc(100vw - 32px)); box-sizing: border-box; color: var(--vera-text); background: var(--vera-surface-menu); border: 1px solid var(--vera-border-input); border-radius: var(--vera-radius); box-shadow: var(--vera-shadow); }
    .notes-filter-picker { font-size: var(--vera-font-size-label); }
    .notes-page .notes-filter-picker form { display: grid; box-sizing: border-box; width: 100%; max-width: none; grid-template-columns: minmax(0, 1fr); gap: calc(var(--vera-space) * 2); margin: 0; }
    .notes-page .notes-filter-picker :is(select, input) { box-sizing: border-box; width: 100%; height: 28px; margin: 0; padding: 0 calc(var(--vera-space) * 1.75); border: 1px solid var(--vera-border-input); border-radius: var(--vera-radius-sm); background: var(--vera-surface-raised); color: var(--vera-text); font: inherit; outline: 0; }
    .notes-page .notes-filter-picker :is(select, input):focus-visible { border-color: var(--vera-accent); }
    .notes-page .notes-palette .notes-filter-picker .notes-filter-add { justify-self: end; padding: calc(var(--vera-space) * 1.25) calc(var(--vera-space) * 3); background: var(--vera-accent); color: var(--vera-surface); }
    .notes-page .notes-palette .notes-filter-picker .notes-filter-add:hover { background: var(--vera-accent); color: var(--vera-surface); filter: brightness(1.08); }
    .notes-page .notes-chips button { --chip: var(--vera-link); margin: 0; padding: var(--vera-space) calc(var(--vera-space) * 2); border: 0; border-radius: var(--vera-radius-sm); color: var(--chip); background: color-mix(in srgb, var(--chip) 12%, var(--vera-surface)); }
    .notes-notice:empty { display: none; }
    .notes-page .discovery-heading .notes-search-open { display: flex; align-items: center; justify-content: center; padding: 0; }
    .notes-search-open svg, .notes-palette-settings-toggle svg { width: 15px; height: 15px; fill: none; stroke: currentColor; stroke-width: 1.4; stroke-linecap: round; }
    .discovery-parts hr { margin: var(--vera-space) 0; border: 0; border-top: 1px solid var(--vera-border); }
    .discovery-parts .discovery-parts-sort { cursor: default; gap: calc(var(--vera-space) * 2); }
    .discovery-parts .discovery-parts-sort::after { display: none; }
    .notes-page .discovery-parts .discovery-parts-sort select { min-width: 0; padding: calc(var(--vera-space) * 0.5) var(--vera-space); border: 0; border-radius: var(--vera-radius-sm); background: var(--vera-surface-raised); color: var(--vera-text); }
    .notes-page .notes-palette { box-sizing: border-box; width: min(760px, calc(100vw - 32px)); height: min(520px, calc(100vh - 48px)); margin: max(24px, 10vh) auto auto; padding: 0; overflow: hidden; color: var(--vera-text); background: var(--vera-surface-panel); border: 1px solid var(--vera-border-input); border-radius: var(--vera-radius-lg); box-shadow: var(--vera-shadow); font: var(--vera-font-size)/1.5 var(--vera-font-ui); }
    .notes-palette[open] { display: flex; flex-direction: column; }
    .notes-palette::backdrop { background: color-mix(in srgb, var(--vera-surface) 55%, transparent); }
    .notes-palette-head { display: flex; align-items: center; gap: var(--vera-space); padding: calc(var(--vera-space) * 2) calc(var(--vera-space) * 3); border-bottom: 1px solid var(--vera-border); }
    .notes-page .notes-palette-input { flex: 1; min-width: 0; padding: calc(var(--vera-space) * 1.5) 0; border: 0; outline: 0; background: transparent; color: var(--vera-text); font-size: calc(var(--vera-font-size) * 16 / 13); }
    .notes-palette-input::-webkit-search-cancel-button { appearance: none; }
    .notes-page .notes-palette button { border: 0; background: transparent; color: var(--vera-text-muted); border-radius: var(--vera-radius-sm); }
    .notes-page .notes-palette button:hover:not(:disabled) { background: var(--vera-surface-hover); color: var(--vera-text); }
    .notes-page .notes-palette button:disabled { opacity: .45; }
    .notes-page .notes-palette-close { padding: var(--vera-space) calc(var(--vera-space) * 1.75); font-size: calc(var(--vera-font-size) * 16 / 13); }
    .notes-palette-chips { display: flex; flex-wrap: wrap; gap: calc(var(--vera-space) * 1.5); padding: calc(var(--vera-space) * 2) calc(var(--vera-space) * 3); border-bottom: 1px solid var(--vera-border); }
    .notes-page .notes-palette .notes-palette-chip { padding: calc(var(--vera-space) * 0.75) calc(var(--vera-space) * 2.25); border: 1px solid var(--vera-border-input); border-radius: 999px; font-size: var(--vera-font-size-label); }
    .notes-page .notes-palette .notes-palette-chip[hidden] { display: none; }
    .notes-page .notes-palette .notes-palette-chip[aria-pressed=true] { border-color: var(--vera-accent); color: var(--vera-accent); }
    .notes-page .notes-palette .notes-filter-chip { --chip: var(--vera-link); border-color: transparent; color: var(--chip); background: color-mix(in srgb, var(--chip) 12%, var(--vera-surface)); }
    .notes-palette .notes-filter-chip[data-kind=include] { --chip: var(--vera-success); }
    .notes-palette .notes-filter-chip[data-kind=exclude] { --chip: var(--vera-warning); }
    .notes-palette-body { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr); flex: 1; min-height: 0; }
    .notes-palette-results { min-width: 0; padding: var(--vera-space) calc(var(--vera-space) * 1.5); overflow: auto; }
    .notes-palette-group { margin: calc(var(--vera-space) * 2.5) calc(var(--vera-space) * 1.5) var(--vera-space); color: var(--vera-text-dim); font-size: var(--vera-font-size-label); font-weight: 500; }
    .notes-palette-row { display: block; padding: calc(var(--vera-space) * 1.5) calc(var(--vera-space) * 2); border-radius: var(--vera-radius-sm); cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .notes-palette-row[aria-selected=true] { background: var(--vera-surface-selected); }
    .notes-palette-path { margin-inline-start: calc(var(--vera-space) * 2); color: var(--vera-text-dim); font-size: var(--vera-font-size-label); }
    .notes-palette-row .sub { display: block; overflow: hidden; text-overflow: ellipsis; color: var(--vera-text-dim); font-size: var(--vera-font-size-label); }
    .notes-palette-results.expandedSnippets .sub { white-space: normal; }
    .notes-palette mark { background: var(--vera-warning); color: var(--vera-surface); }
    .notes-palette .notes-empty { padding: calc(var(--vera-space) * 3) calc(var(--vera-space) * 2); color: var(--vera-text-dim); }
    .notes-palette .notes-error { color: var(--vera-warning); }
    .notes-palette-preview { min-width: 0; padding: calc(var(--vera-space) * 4) calc(var(--vera-space) * 5); overflow: auto; border-inline-start: 1px solid var(--vera-border); background: var(--vera-surface); }
    .notes-palette-preview-head { position: sticky; top: calc(var(--vera-space) * -4); z-index: 1; display: flex; align-items: center; justify-content: space-between; gap: calc(var(--vera-space) * 2); margin: calc(var(--vera-space) * -4) 0 0; padding: calc(var(--vera-space) * 4) 0 calc(var(--vera-space) * 2); background: var(--vera-surface); }
    .notes-page .notes-palette .notes-palette-open { display: inline-flex; align-items: center; gap: calc(var(--vera-space) * 1.5); height: 28px; padding: 0 calc(var(--vera-space) * 2.5); border: 0; border-radius: var(--vera-radius-sm); background: var(--vera-accent); color: var(--vera-surface); font-size: var(--vera-font-size-label); font-weight: 600; cursor: pointer; }
    .notes-page .notes-palette .notes-palette-open:hover { background: var(--vera-accent); color: var(--vera-surface); filter: brightness(1.08); }
    .notes-palette-open kbd { font: inherit; font-weight: 500; opacity: 0.75; }
    .notes-palette-preview-path { margin: 0; color: var(--vera-text-dim); font-size: var(--vera-font-size-label); }
    .notes-palette-preview h2 { margin: calc(var(--vera-space) * 1.5) 0 calc(var(--vera-space) * 3); font-size: calc(var(--vera-font-size) * 20 / 13); font-weight: 650; }
    .notes-palette-preview-text { white-space: pre-wrap; overflow-wrap: anywhere; color: var(--vera-text-muted); }
    .notes-palette-footer { display: flex; align-items: center; gap: calc(var(--vera-space) * 1.5); padding: calc(var(--vera-space) * 1.5) calc(var(--vera-space) * 3); border-top: 1px solid var(--vera-border); color: var(--vera-text-dim); font-size: var(--vera-font-size-label); }
    .notes-palette-hint { flex: 1; }
    .notes-page .notes-palette-footer button { display: flex; align-items: center; padding: calc(var(--vera-space) * 0.75) calc(var(--vera-space) * 1.5); }
    .notes-search-settings:popover-open { display: grid; gap: calc(var(--vera-space) * 2.5); }
    .notes-search-settings label { display: flex; align-items: center; gap: calc(var(--vera-space) * 1.5); }
    .notes-page .notes-search-settings select { padding: var(--vera-space) calc(var(--vera-space) * 1.75); border: 0; border-radius: var(--vera-radius-sm); background: var(--vera-surface-raised); color: inherit; }
    .notes-page .notes-search-settings .notes-pin-search { justify-self: start; padding: calc(var(--vera-space) * 1.25) calc(var(--vera-space) * 2.5); border: 1px solid var(--vera-border-input); background: var(--vera-surface-raised); color: var(--vera-text); }
    @media (max-width: 600px) {
        .notes-palette-body { grid-template-columns: minmax(0, 1fr); }
        .notes-palette-preview, .notes-palette-hint { display: none; }
    }
    .notes-page .notes-undo { margin: var(--vera-space) 0; }
    .notes-branchbody { display: flex; flex: 1; min-height: 0; overflow: hidden; }
    .notes-tree { flex: none; width: var(--notes-nav-width, 32%); min-width: 176px; padding: var(--vera-space); overflow: auto; overflow-x: hidden; box-sizing: border-box; }
    .notes-branchbody > .notes-divider { flex: 0 0 9px; background: linear-gradient(90deg, transparent 4px, var(--vera-border-input) 4px 5px, transparent 5px); }
    .notes-branchbody > .notes-divider:is(:hover, :focus-visible) { background: linear-gradient(90deg, transparent 4px, var(--vera-border-input) 4px 5px, transparent 5px); box-shadow: inset 2px 0 var(--vera-focus); }
    .notes-page .notes-tree > select { margin-bottom: calc(var(--vera-space) * 2); padding: var(--vera-space) calc(var(--vera-space) * 1.75); border: 0; border-radius: var(--vera-radius-sm); background: var(--vera-surface-raised); color: inherit; }
    .notes-page .notes-tree-items > button { display: block; width: 100%; padding: calc(var(--vera-space) * 1.25) calc(var(--vera-space) * 2); border: 0; border-radius: var(--vera-radius); background: transparent; color: var(--vera-text-muted); text-align: left; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .notes-tree-items > span { display: block; padding: calc(var(--vera-space) * 1.25) calc(var(--vera-space) * 2); color: var(--vera-text-dim); }
    .notes-page .notes-tree-items > button:hover { background: var(--vera-surface-hover); color: var(--vera-text); }
    .notes-tree-items > button[aria-current=true] { color: var(--vera-accent); }
    .notes-tree-entry { display: grid; grid-template-columns: 17px minmax(0, 1fr); align-items: center; }
    .notes-tree-entry:has(.notes-tree-item[aria-current=true]) { background: var(--vera-surface-selected); border-radius: var(--vera-radius); }
    .notes-page .notes-tree-entry button { padding: var(--vera-space) 1px; border: 0; background: transparent; color: var(--vera-text-muted); }
    .notes-page .notes-tree-entry .notes-tree-item { display: block; min-width: 0; width: 100%; text-align: left; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .notes-page .notes-tree-entry .notes-tree-item[aria-current=true] { color: var(--vera-text); }
    .notes-page .notes-tree-entry button:hover { color: var(--vera-text); }
    .notes-tree-item[data-kind=folder]::before { content: ""; display: inline-block; width: 16px; height: 16px; vertical-align: -3px; margin-right: calc(var(--vera-space) * 1.25); background: currentColor; mask: ${FOLDER_ICON}; }
    .notes-tree button:focus-visible { outline: 2px solid var(--vera-focus); outline-offset: -2px; }
    .notes-tree .notes-rename, .notes-list .notes-rename { box-sizing: border-box; width: 100%; padding: var(--vera-space) calc(var(--vera-space) * 1.5); border: 1px solid var(--vera-focus); border-radius: var(--vera-radius); background: var(--vera-surface-input); color: var(--vera-text); }
    .notes-discovery .notes-list { flex: 1; min-width: 0; padding: 0 calc(var(--vera-space) * 1.5); overflow: auto; }
    .notes-discovery .notes-row { position: relative; display: block; width: 100%; padding: calc(var(--vera-space) * 1.5) calc(var(--vera-space) * 2.25); border: 0; border-radius: var(--vera-radius-sm); color: var(--vera-text-muted); background: transparent; text-align: left; }
    .notes-discovery .notes-row:hover, .notes-discovery .notes-row:focus-within, .notes-discovery .notes-row.notes-menu-open { color: var(--vera-text); background: var(--vera-surface-hover); }
    .notes-discovery .notes-row[aria-current=true] { color: var(--vera-text); background: var(--vera-surface-selected); }
    .notes-discovery .notes-row-title { display: block; padding-inline-end: calc(var(--vera-space) * 5.5); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 400; }
    .notes-discovery .notes-row .sub { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--vera-text-dim); font-size: var(--vera-font-size-label); }
    .notes-list.titlesOnly .sub { display: none; }
    .notes-list.expandedSnippets .sub { white-space: normal; }
    .notes-discovery mark { background: var(--vera-warning); color: var(--vera-surface); }
    .notes-page .notes-row-more { position: absolute; top: 4px; right: 4px; display: none; padding: 0 calc(var(--vera-space) * 1.25); border: 0; border-radius: var(--vera-radius-sm); background: transparent; color: var(--vera-text-muted); }
    .notes-row:is(:hover, :focus-within, [aria-current=true], .notes-menu-open) > .notes-row-more { display: block; }
    .notes-page .notes-row-more:hover { background: var(--vera-surface-raised); color: var(--vera-text); }
    .notes-discovery .notes-empty { padding: calc(var(--vera-space) * 3) calc(var(--vera-space) * 2.25); text-align: left; color: var(--vera-text-dim); }
    .notes-discovery > .notes-paging { display: flex; align-items: center; justify-content: center; gap: calc(var(--vera-space) * 2); flex: none; margin: 0; padding: calc(var(--vera-space) * 1.75) calc(var(--vera-space) * 2.25); border-top: 1px solid var(--vera-border); color: var(--vera-text-dim); font-size: var(--vera-font-size); }
    .notes-page .notes-paging button { padding: calc(var(--vera-space) * 0.5) calc(var(--vera-space) * 1.5); border: 0; border-radius: var(--vera-radius-sm); background: transparent; color: var(--vera-text-muted); }
    .notes-page .notes-paging button:hover:not(:disabled) { background: var(--vera-surface-hover); color: var(--vera-text); }
    .notes-page .notes-paging button:disabled { opacity: .45; }
    .notes-menu-key { float: right; margin-inline-start: calc(var(--vera-space) * 4); color: var(--vera-text-dim); font: inherit; font-size: var(--vera-font-size-label); }
    .notes-folder-page { padding: calc(var(--vera-space) * 8) clamp(calc(var(--vera-space) * 5), 6vw, calc(var(--vera-space) * 22.5)); overflow: auto; }
    .notes-folder-page h2 { margin: calc(var(--vera-space) * 5) 0; font: 650 clamp(24px, 3vw, 38px)/1.14 var(--vera-font-ui); letter-spacing: -.025em; cursor: text; }
    .notes-folder-page .notes-rename { box-sizing: border-box; width: 100%; margin: calc(var(--vera-space) * 5) 0; padding: 0; border: 0; outline: 0; background: transparent; color: var(--vera-text); font: 650 clamp(24px, 3vw, 38px)/1.14 var(--vera-font-ui); }
    .notes-folder-page h3 { margin: 1.6em 0 .4em; font-size: calc(var(--vera-font-size) * 20 / 13); }
    .notes-page .notes-folder-page textarea { box-sizing: border-box; width: 100%; min-height: 6em; resize: vertical; padding: calc(var(--vera-space) * 1.75); border: 1px solid var(--vera-border-input); border-radius: var(--vera-radius-sm); background: transparent; color: var(--vera-text); font: inherit; }
    .notes-page .notes-folder-page > button { display: block; width: 100%; padding: calc(var(--vera-space) * 1.5) calc(var(--vera-space) * 2.25); border: 0; border-radius: var(--vera-radius-sm); background: transparent; color: var(--vera-text); text-align: start; }
    .notes-page .notes-folder-page > button:hover { background: var(--vera-surface-hover); }
    .notes-page .notes-folder-page > .notes-folder-move { width: auto; margin-top: calc(var(--vera-space) * 4); border: 1px solid var(--vera-border-input); }
    .notes-page .notes-name-dialog { width: min(21rem, 85vw); padding: 1rem; color: var(--vera-text); background: var(--vera-surface-menu); border: 1px solid var(--vera-border-input); border-radius: var(--vera-radius-lg); box-shadow: var(--vera-shadow); }
    .notes-name-dialog::backdrop, .notes-move-dialog::backdrop { background: color-mix(in srgb, var(--vera-surface) 60%, transparent); }
    .notes-name-dialog label, .notes-name-dialog input { display: block; box-sizing: border-box; width: 100%; }
    .notes-name-dialog input { margin: .5rem 0 1rem; padding: .55rem .7rem; color: var(--vera-text); background: var(--vera-surface-input); border: 1px solid var(--vera-border-input); border-radius: var(--vera-radius); }
    .notes-name-dialog footer, .notes-dialog-actions { display: flex; justify-content: flex-end; gap: .5rem; }
    .notes-page .notes-move-dialog { box-sizing: border-box; width: min(420px, calc(100vw - 32px)); padding: calc(var(--vera-space) * 5); border: 1px solid var(--vera-border-input); border-radius: var(--vera-radius-lg); background: var(--vera-surface-panel); box-shadow: var(--vera-shadow); color: var(--vera-text); font: var(--vera-font-size)/1.5 var(--vera-font-ui); }
    .notes-move-dialog h3 { margin: 0 0 calc(var(--vera-space) * 1.5); font-size: calc(var(--vera-font-size) * 18 / 13); }
    .notes-dialog-text { margin: 0 0 calc(var(--vera-space) * 3.5); color: var(--vera-text-muted); overflow-wrap: anywhere; }
    .notes-dialog-picks { max-height: 40vh; overflow: auto; }
    .notes-page .notes-dialog-picks button { display: block; box-sizing: border-box; width: 100%; margin: calc(var(--vera-space) * 0.75) 0; padding: calc(var(--vera-space) * 1.75) calc(var(--vera-space) * 2.5); border: 1px solid var(--vera-border); border-radius: var(--vera-radius); background: transparent; color: var(--vera-text); text-align: left; }
    .notes-page .notes-dialog-actions { margin-top: calc(var(--vera-space) * 3.5); }
    .notes-page .notes-dialog-actions button { padding: calc(var(--vera-space) * 1.25) calc(var(--vera-space) * 2.5); border: 1px solid var(--vera-border-input); border-radius: var(--vera-radius); background: var(--vera-surface-raised); color: var(--vera-text); }
    .notes-page .notes-dialog-actions button:disabled { opacity: .45; }
    @container (max-width: 459px) {
        .notes-tree { width: var(--notes-nav-width, 42%); min-width: 112px; }
    }
    @container (max-width: 299px) {
        .notes-branchbody > .notes-divider { display: none; }
        .notes-branchbody > .notes-tree { display: block; flex: 1; width: auto; min-width: 0; }
        .notes-branchbody > .notes-list, .notes-discovery > .notes-paging { display: none; }
    }
    .notes-page .notes-layout.layout-stacked > .notes-divider { display: none; }
    .notes-page .notes-layout.layout-stacked { grid-template-columns: 1fr; grid-template-rows: minmax(12rem, 42%) minmax(0, 1fr); }
    @media (max-width: 640px) {
        .notes-layout:not(.layout-side) > .notes-divider { display: none; }
        .notes-page .notes-layout:not(.layout-side) { grid-template-columns: 1fr; grid-template-rows: minmax(12rem, 42%) minmax(0, 1fr); }
    }
    .notes-page .notes-layout.reading-only { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, 1fr); }
`;

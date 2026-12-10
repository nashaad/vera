// Writes a standalone page whose DOM uses the real project panel classes, so the renderer
// cache cost is comparable to the live panel. The stylesheet is the built app's main.css.

import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

function threadRow(index) {
    const status = index % 4 === 0 ? "working" : index % 4 === 1 ? "waiting" : index % 4 === 2 ? "review" : "";
    return `<li class="thread-row" data-thread="thread-crow-${String(index).padStart(3, "0")}">
    <button type="button" class="thread-row-main" title="Crow thread ${index}">
        <span class="thread-state" data-state="${status}" aria-hidden="true">${status === "waiting" ? "!" : status === "review" ? "✓" : ""}</span>
        <span class="thread-row-copy">
            <span class="thread-row-title">Crow thread ${index}</span>
            <span class="thread-row-summary">Crow thread ${index} checked the nest and reported twigs, mud and feathers</span>
        </span>
        <span class="thread-row-age">${index + 1}m</span>
        <span class="thread-unread" role="img" aria-label="Unread"></span>
    </button>
    <button type="button" class="thread-row-more icon-button" aria-label="Actions for Crow thread ${index}">…</button>
</li>`;
}

function fileRow(index) {
    return `<li><button type="button" class="project-file-row" title="crow-note-${String(index).padStart(3, "0")}.md">
        <span class="project-file-name">
            <span class="project-file-title">crow-note-${String(index).padStart(3, "0")}.md</span>
            <span class="project-file-kind">File</span>
        </span>
        <span class="project-file-edited">${index + 1}m</span>
    </button></li>`;
}

export function writePanelPage(outDir, { threads = 40, files = 50 } = {}) {
    mkdirSync(outDir, { recursive: true });
    const css = join(process.cwd(), "clients", "desktop", "dist", "renderer", "main.css");
    copyFileSync(css, join(outDir, "main.css"));
    const threadRows = Array.from({ length: threads }, (_, index) => threadRow(index)).join("\n");
    const fileRows = Array.from({ length: files }, (_, index) => fileRow(index)).join("\n");
    const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Crow project panel</title>
<link rel="stylesheet" href="main.css">
<style>
    html, body { margin: 0; height: 100%; background: var(--surface, #111); }
    #pane { width: 100vw; height: 100vh; overflow: hidden; }
    .project-panel { width: 100%; height: 100%; }
    .threads-panel, .context-panel { height: 100%; }
    [hidden] { display: none !important; }
</style>
</head>
<body>
<div id="pane" class="location" data-location="rightPane">
    <div class="location-body">
        <div class="project-panel" data-project-panel="threads">
            <div class="threads-panel">
                <div class="threads-scroll">
                    <section class="thread-group" data-thread-group="working">
                        <h3 class="thread-group-title">Working <span class="thread-group-count">· 10</span></h3>
                        <ul class="thread-list">${threadRows}</ul>
                    </section>
                </div>
            </div>
        </div>
        <div class="project-panel" data-project-panel="context" hidden>
            <div class="context-panel">
                <div class="context-scroll">
                    <section class="project-instructions" data-context-section="instructions">
                        <h3 class="context-section-title">Instructions</h3>
                        <div class="project-instructions-text"><h2>Goals</h2><p>Crow work.</p><h2>Scope</h2><p>Nests and treasure.</p></div>
                    </section>
                    <section class="project-folders" data-context-section="folders">
                        <h3 class="context-section-title">Folders</h3>
                        <ul class="project-folder-list"><li class="project-folder"><button type="button" class="project-folder-path">~/crow/files</button><button type="button" class="ghost-btn project-folder-remove">Remove</button></li></ul>
                    </section>
                    <section class="project-pinned" data-context-section="pinned">
                        <h3 class="context-section-title">Pinned</h3>
                        <div class="project-pinned-drop">Drop files to pin</div>
                    </section>
                    <section class="project-files" data-context-section="files">
                        <div class="project-files-head"><span>Name</span><span>Edited</span></div>
                        <ul class="project-file-list">${fileRows}</ul>
                    </section>
                </div>
            </div>
        </div>
    </div>
</div>
<script>
    window.showPanel = (name) => {
        for (const panel of document.querySelectorAll(".project-panel")) panel.hidden = panel.dataset.projectPanel !== name;
    };
</script>
</body>
</html>
`;
    const file = join(outDir, "panel.html");
    writeFileSync(file, html);
    return file;
}

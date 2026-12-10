import "./security/trustedTypes.ts";
import { createRoot } from "react-dom/client";

import { WorkerPoolContextProvider } from "@pierre/diffs/react";

import { App } from "./App.tsx";
import { DIFF_HIGHLIGHTER_OPTIONS, DIFF_POOL_OPTIONS } from "./session/diff/pierreWorker.ts";
import { syncDesktopExtensions } from "./customize/desktop-extensions.ts";
import { syncImportedThemes } from "./theme/sync.ts";
import "./styles/all.ts";

const rootElement = document.getElementById("root");
if (rootElement === null) {
    throw new Error("Desktop page has no #root");
}

createRoot(rootElement).render(
    <WorkerPoolContextProvider poolOptions={DIFF_POOL_OPTIONS} highlighterOptions={DIFF_HIGHLIGHTER_OPTIONS}>
        <App />
    </WorkerPoolContextProvider>,
);
void syncImportedThemes();
void syncDesktopExtensions();

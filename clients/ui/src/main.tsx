import "./security/trustedTypes.ts";
import { createRoot } from "react-dom/client";

import { WorkerPoolContextProvider } from "@pierre/diffs/react";

import { App } from "./App.tsx";
import { DIFF_HIGHLIGHTER_OPTIONS, DIFF_POOL_OPTIONS } from "./session/diff/pierreWorker.ts";
import { syncDesktopExtensions } from "./customize/desktop-extensions.ts";
import { syncImportedThemes } from "./theme/sync.ts";
import "./styles/base.css";
import "./styles/titlebar.css";
import "./styles/banner.css";
import "./styles/workbench.css";
import "./styles/views.css";
import "./styles/projects.css";
import "./styles/pane.css";
import "./styles/sidebar-foot.css";
import "./styles/updates.css";
import "./styles/sidebar-nav.css";
import "./styles/pages.css";
import "./styles/arc.css";
import "./styles/message-all.css";
import "./styles/transcript.css";
import "./styles/composer.css";
import "./styles/slash.css";
import "./styles/cards.css";
import "./styles/settings.css";
import "./styles/models.css";
import "./styles/models-browser.css";
import "./styles/session-tools.css";
import "./styles/diffs.css";
import "./styles/right-views.css";
import "./styles/changes.css";
import "./styles/browser.css";
import "./styles/session-panes.css";
import "./styles/chat.css";
import "./styles/subagents.css";
import "./styles/search.css";
import "./styles/workspace.css";
import "./styles/devices.css";
import "./styles/overlays.css";
import "./styles/palette.css";
import "./styles/window-find.css";
import "./styles/customize.css";
import "./styles/plugins.css";
import "./styles/settings-more.css";
import "./styles/storage.css";
import "./styles/dialogs.css";
import "./styles/tour.css";
import "./styles/coverage.css";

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

import "./styles/feedback.css";

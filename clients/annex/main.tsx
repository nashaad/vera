import { createRoot } from "react-dom/client";

import { UsageApp } from "./App.tsx";
import { setupBuiltinPaneContext } from "./builtin-pane-context.ts";
import { ExtensionPageApp } from "./ExtensionPage.tsx";
import { RunsApp } from "./RunsPage.tsx";
import { setupThemeReceiver } from "./theme-receiver.ts";

const disposeThemeReceiver = setupThemeReceiver();
window.addEventListener("pagehide", (event) => { if (!event.persisted) disposeThemeReceiver(); });

const root = document.getElementById("root");
if (root === null) {
    throw new Error("Annex page has no #root");
}
const pathname = window.location.pathname.replace(/\/+$/, "");
if (pathname.startsWith("/x/")) {
    document.title = "Vera";
    createRoot(root).render(<ExtensionPageApp path={pathname} />);
} else {
    const runs = pathname.startsWith("/runs");
    document.title = runs ? "Vera · Workflow runs" : "Vera · Usage";
    createRoot(root).render(runs ? <RunsApp /> : <UsageApp />);
    if (pathname === "/usage" || pathname === "/runs") {
        setupBuiltinPaneContext(root, runs ? "workflow runs" : "usage");
    }
}

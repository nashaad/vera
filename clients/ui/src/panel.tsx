import "./security/trustedTypes.ts";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

import { parseProjectPanelSnapshot, type ProjectPanelBridge, type ProjectPanelSnapshot, type ProjectPanelTheme } from "./projects/panel-protocol.ts";
import { ProjectPanelSurface } from "./projects/ProjectPanelSurface.tsx";
import "./styles/all.ts";
import "./styles/panel-page.css";

declare global {
    interface Window {
        veraProjectPanel?: ProjectPanelBridge;
    }
}

function applyTheme(theme: ProjectPanelTheme): void {
    const root = document.documentElement;
    for (const [name, value] of Object.entries(theme.attributes)) {
        // color-scheme must be a property: an attribute leaves the page's native controls and
        // scrollbars on the base stylesheet's dark scheme.
        if (name === "color-scheme") root.style.colorScheme = value;
        else root.setAttribute(name, value);
    }
    for (const [name, value] of Object.entries(theme.variables)) root.style.setProperty(name, value);
}

function PanelRoot() {
    const [snapshot, setSnapshot] = useState<ProjectPanelSnapshot>();
    useEffect(() => {
        const bridge = window.veraProjectPanel;
        if (bridge === undefined) return;
        const stop = bridge.onSnapshot((value) => {
            const parsed = parseProjectPanelSnapshot(value);
            if (parsed !== undefined) setSnapshot(parsed);
        });
        bridge.ready();
        return stop;
    }, []);
    useEffect(() => {
        if (snapshot !== undefined) applyTheme(snapshot.theme);
    }, [snapshot]);
    if (snapshot === undefined) return <div className="project-panel project-panel-waiting" />;
    return <ProjectPanelSurface snapshot={snapshot}
        onCommand={(command) => window.veraProjectPanel?.send({ projectId: snapshot.project.id, ...command })} />;
}

const rootElement = document.getElementById("root");
if (rootElement === null) throw new Error("Project panel page has no #root");
createRoot(rootElement).render(<PanelRoot />);

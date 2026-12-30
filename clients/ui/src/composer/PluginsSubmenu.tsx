import { useCallback, useEffect, useMemo, useState } from "react";

import { useDesktopExtensions } from "../customize/useDesktopExtensions.ts";
import { useFolderCustomizations } from "../customize/useFolderCustomizations.ts";
import { showToast } from "../overlays/toasts.ts";
import { usePluginsChanged } from "../plugins/changes.ts";
import { ItemIcon } from "../plugins/ItemIcon.tsx";
import { pluginItems, pluginName, type PluginItem } from "../plugins/items.ts";
import { useToastReports } from "../plugins/report.ts";
import { useItemChanges } from "../plugins/useItemChanges.tsx";
import type { DesktopBridge } from "../protocol/bridge.ts";
import { useViewEnvironment } from "../views/env.tsx";

export interface PluginsSubmenuProps {
    readonly bridge: DesktopBridge;
    readonly folder: string | undefined;
    // Puts the skill's command in the composer. Absent before a session exists, where a skill command cannot be sent.
    readonly onSkill?: ((name: string) => void) | undefined;
    readonly onManage: () => void;
}

// What the composer's folder loads: plugins to turn on or off, skills to use, and the way to the Plugins page.
// It reads when it opens and keeps nothing once closed.
export function PluginsSubmenu({ bridge, folder, onSkill, onManage, onDone }: PluginsSubmenuProps & { readonly onDone: () => void }) {
    const [query, setQuery] = useState("");
    const [reload, setReload] = useState(0);
    const { connection } = useViewEnvironment();
    // A plugin switch restarts the host, so the list is read again once the window is attached.
    const reading = useFolderCustomizations(bridge, folder, connection.phase === "attached", reload);
    const extensions = useDesktopExtensions(bridge);
    const { begin, changed } = useToastReports();
    const { changesFor } = useItemChanges({ bridge, extensions, shownName: () => undefined, beginReport: begin, changed });
    usePluginsChanged(useCallback(() => setReload((current) => current + 1), []));
    useEffect(() => {
        if (extensions.report !== undefined) showToast(extensions.report.message, extensions.report.ok ? "success" : "danger", extensions.report.about);
    }, [extensions.report]);

    const items = useMemo(() => {
        if (reading.phase !== "ready") return [];
        return pluginItems(reading.reading, [], extensions.list.phase === "ready" ? extensions.list.extensions : []);
    }, [reading, extensions.list]);

    const wanted = query.trim().toLowerCase();
    const matches = (item: PluginItem): boolean => pluginName(item).toLowerCase().includes(wanted);
    const toggles = items.flatMap((item) => {
        const changes = matches(item) ? changesFor(item) : undefined;
        return changes === undefined ? [] : [{ item, changes }];
    });
    const skills = onSkill === undefined ? [] : items.filter((item) => item.kind === "skills" && matches(item));

    return (
        <div className="menu plugins-submenu" role="menu" aria-label="Plugins">
            <input className="plugins-submenu-search" type="search" placeholder="Search plugins" aria-label="Search plugins" autoFocus value={query} onChange={(event) => setQuery(event.target.value)} />
            <div className="plugins-submenu-list">
                {reading.phase === "loading" ? <p className="plugins-submenu-note">Reading plugins…</p> : null}
                {reading.phase === "failed" ? <p className="plugins-submenu-note" role="alert">{reading.reason}</p> : null}
                {toggles.map(({ item, changes }) => (
                    <button key={item.key} type="button" role="menuitemcheckbox" aria-checked={!changes.off} className="menu-item add-menu-item" title={item.description} onClick={changes.onToggle}>
                        <ItemIcon name={item.name} />
                        <span className="add-menu-label">{pluginName(item)}</span>
                        <span className="appearance-switch" aria-checked={!changes.off} aria-hidden="true"><span className="appearance-switch-knob" /></span>
                    </button>
                ))}
                {toggles.length > 0 && skills.length > 0 ? <div className="menu-separator" /> : null}
                {skills.map((item) => (
                    <button key={item.key} type="button" role="menuitem" className="menu-item add-menu-item" title={item.description} onClick={() => { onDone(); onSkill?.(item.name); }}>
                        <ItemIcon name={item.name} />
                        <span className="add-menu-skill">
                            <span className="add-menu-label">{pluginName(item)}</span>
                            <span className="add-menu-description">{item.description}</span>
                        </span>
                    </button>
                ))}
            </div>
            <div className="menu-separator" />
            {toggles.length > 0 ? <p className="plugins-submenu-note">Plugins turn on or off for every chat.</p> : null}
            <button type="button" role="menuitem" className="menu-item add-menu-item" onClick={() => { onDone(); onManage(); }}>
                <span className="add-menu-label">Manage plugins</span>
            </button>
        </div>
    );
}

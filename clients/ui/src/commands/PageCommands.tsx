import { useEffect, useRef } from "react";

import { NOTES_PAGE_PATH } from "../../../../extensions/notes/desktop-placement.ts";
import { requestHistory } from "../browser/history-request.ts";
import { BROWSER_CONTAINER } from "../browser/open.ts";
import { usePageLinks } from "../pagepane/PageLinks.tsx";
import { openPageServerPath } from "../pagepane/open.ts";
import { useDesktopFlags } from "../state/useDesktopFlags.ts";
import { useWorkbench } from "../workbench/context.tsx";
import { openNotesPage } from "../workbench/notes-open.ts";
import { revealContainer } from "../workbench/reveal.ts";
import { BROWSER_HISTORY_COMMAND } from "./keys.ts";
import { canOpenBrowser, openBrowser, registerOpenBrowser } from "./open-browser.ts";
import { pageCommandsPages, registerPageCommands } from "./page-commands.ts";
import type { CommandRegistry } from "./registry.ts";

// Registers the pages this window can open as commands.
export function PageCommands({ commands }: { readonly commands: CommandRegistry }) {
    const workbench = useWorkbench();
    const { pageServer } = usePageLinks();
    const flags = useDesktopFlags();
    const latest = useRef(workbench);
    latest.current = workbench;

    const browserAvailable = window.veraDesktop !== undefined && canOpenBrowser(workbench.layout);
    useEffect(() => registerOpenBrowser(commands, browserAvailable, () => openBrowser(latest.current)), [commands, browserAvailable]);

    useEffect(() => {
        if (window.veraDesktop === undefined) return;
        return commands.register({
            id: BROWSER_HISTORY_COMMAND,
            title: "Show Browser History",
            run: () => {
                const current = latest.current;
                if (current.hidden.has(BROWSER_HISTORY_COMMAND)) return;
                if (!current.layout.containers.some((container) => container.id === BROWSER_CONTAINER)) return;
                revealContainer(current, BROWSER_CONTAINER);
                requestHistory();
            },
        });
    }, [commands]);

    useEffect(() => registerPageCommands(commands, {
        open: (page, path) => {
            if (page.path === NOTES_PAGE_PATH) openNotesPage(latest.current, page);
            else openPageServerPath(latest.current, page, path);
        },
    }, pageCommandsPages(pageServer?.pages ?? [], flags.discover === "on")), [pageServer, commands, flags.discover]);
    return null;
}

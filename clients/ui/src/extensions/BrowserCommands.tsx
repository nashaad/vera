import { useRef, useState, useSyncExternalStore } from "react";

import { PointerIcon } from "../components/PointerIcon.tsx";
import { queuePageCapture, type PageCapture } from "../composer/page-captures.ts";
import { addOwnerCapture, closeOwnerCommand, startDraftCaptureOwner } from "../composer/draft-capture-owner.ts";
import { readExtensions } from "../customize/desktop-extensions.ts";
import { useRouter } from "../pages/router.tsx";
import type { DesktopMenuItem } from "../protocol/extensions.ts";
import { sessionForPlacement, useActiveSession } from "../session/activeSession.ts";
import { useWorkbench } from "../workbench/context.tsx";
import { desktopExtensions, subscribeDesktopExtensions } from "./state.ts";
import { browserCommandAvailable } from "./browser-command-rules.ts";

interface BrowserCommandsProps {
    readonly hasPage: boolean;
    readonly onError: (reason: string | undefined) => void;
    readonly frameName?: string;
}

export function BrowserCommands({ hasPage, onError, frameName }: BrowserCommandsProps) {
    const extensions = useSyncExternalStore(subscribeDesktopExtensions, desktopExtensions);
    const session = useActiveSession();
    const router = useRouter();
    const rightPane = useWorkbench().layout.locations.rightPane;
    const primary = sessionForPlacement(router.route, session, rightPane);
    const sessionPending = router.route.kind === "session" && primary === undefined;
    const latestRouter = useRef(router);
    latestRouter.current = router;
    const [running, setRunning] = useState(false);
    const run = async (item: DesktopMenuItem): Promise<void> => {
        if (window.veraDesktop === undefined) return;
        if (sessionPending) return;
        const owner = primary?.agentId;
        if (!browserCommandAvailable(item, owner !== undefined, frameName)) return;
        const draftRoute = router.route.kind === "home" ? router.route : undefined;
        const draft = owner === undefined ? startDraftCaptureOwner(draftRoute?.folder, draftRoute) : undefined;
        const deliver = (capture: PageCapture): void => {
            if (owner !== undefined) queuePageCapture(owner, capture);
            else if (draft !== undefined && addOwnerCapture(draft, capture) && draft.recipient.isDraft()) {
                const current = latestRouter.current;
                if (current.route.kind !== "home" || current.route.folder !== draft.folder) {
                    current.navigate({ kind: "home", ...(draft.folder === undefined ? {} : { folder: draft.folder }) });
                }
            }
        };
        setRunning(true);
        onError(undefined);
        try {
            const result = await window.veraDesktop.runExtensionCommand(item.command, undefined, (progress) => {
                if (!progress.ok) onError(progress.reason);
                else if (progress.kind === "capture") {
                    onError(undefined);
                    deliver(progress.capture);
                }
            }, frameName);
            if (!result.ok) onError(result.reason);
            else if (result.kind === "capture") deliver(result.capture);
            else if (result.kind === "themes" && result.imported.length > 0) await readExtensions(window.veraDesktop);
        } catch { onError("The page could not be read."); }
        finally {
            if (draft !== undefined) closeOwnerCommand(draft);
            setRunning(false);
        }
    };
    return extensions?.filter((entry) => entry.enabled).flatMap((entry) => entry.menus.browser ?? []).map((item) => (
        <button key={item.command} type="button" className="icon-button" aria-label={item.title} title={item.title} aria-pressed={running} disabled={!hasPage || running || sessionPending || !browserCommandAvailable(item, primary !== undefined, frameName)} onClick={() => void run(item)}>
            {item.icon === "pointer" ? <PointerIcon /> : null}
        </button>
    ));
}

import type { ReactNode } from "react";

import { pageAt } from "../browser/address.ts";
import { Composer } from "../composer/Composer.tsx";
import type { DraftCaptureOwner } from "../composer/draft-capture-owner.ts";
import { LAYOUT_COMMANDS } from "../commands/layout-commands.ts";
import { PanelIcon, PencilIcon } from "../components/Icons.tsx";
import type { IconProps } from "../components/Icons.tsx";
import { NOTES_PAGE } from "../overlays/search-open.ts";
import { usePageLinks } from "../pagepane/PageLinks.tsx";
import type { DesktopBridge } from "../protocol/bridge.ts";
import type { HomeRoute } from "./routes.ts";
import { requestPageShow } from "../views/page-show.ts";
import { useWorkbench } from "../workbench/context.tsx";
import { shortcutKeys } from "../workbench/hints.ts";

interface Hint {
    readonly title: string;
    readonly detail: string;
    readonly command: string;
    readonly Icon: (props: IconProps) => ReactNode;
}

const HINTS: readonly Hint[] = [
    { title: "Panel", detail: "Connection output", command: LAYOUT_COMMANDS.togglePanel, Icon: PanelIcon },
];

// New Chat: the greeting, the composer that starts a session, then New note and the window's panel toggle.
export interface HomePageProps {
    readonly platform: string;
    readonly folder?: string;
    readonly active?: boolean;
    readonly captureOwner?: DraftCaptureOwner;
    readonly draftRoute?: HomeRoute;
}

export function HomePage({ platform, folder, active = true, captureOwner, draftRoute }: HomePageProps) {
    const bridge = window.veraDesktop as DesktopBridge | undefined;
    const { hidden } = useWorkbench();
    const { pageServer, open } = usePageLinks();
    const notes = pageAt(NOTES_PAGE, pageServer?.pages ?? []);
    const startNote = (): void => {
        if (notes === undefined) return;
        const tab = open({ page: notes, path: NOTES_PAGE });
        if (tab !== undefined) void requestPageShow(NOTES_PAGE, { new: "1" }, tab);
    };
    return (
        <div className="page-scroll">
            <div className="home">
                <div className="home-inner">
                    <h1 className="greeting">Where to, captain?</h1>
                    {bridge === undefined ? null : (
                        <div className="home-composer">
                            <Composer key={folder ?? ""} mode="new" bridge={bridge} active={active} captureOwner={captureOwner} draftRoute={draftRoute} {...(folder === undefined ? {} : { folder })} />
                        </div>
                    )}
                    <ul className="home-keys">
                        {notes === undefined ? null : (
                            <li className="home-key home-key-row">
                                <button type="button" className="home-key-action" data-new-note onClick={startNote}>
                                    <PencilIcon className="home-key-icon" />
                                    <span className="home-key-title">New note</span>
                                    <span className="home-key-detail">Write in Notes</span>
                                </button>
                            </li>
                        )}
                        {HINTS.filter((hint) => !hidden.has(hint.command)).map(({ title, detail, command, Icon }) => (
                            <li key={command} className="home-key" data-command={command}>
                                <Icon className="home-key-icon" />
                                <span className="home-key-title">{title}</span>
                                <span className="home-key-detail">{detail}</span>
                                <span className="home-key-keys">
                                    {shortcutKeys(command, platform).map((key) => <kbd key={key} className="kbd">{key}</kbd>)}
                                </span>
                            </li>
                        ))}
                    </ul>
                </div>
            </div>
        </div>
    );
}

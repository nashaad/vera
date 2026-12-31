import { afterAll, beforeAll, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";

import { FolderRefusalNotice } from "../../clients/ui/src/components/FolderRefusalNotice.tsx";
import { listFoldersCommand, pickAndAddFolders } from "../../clients/ui/src/session/folders.ts";
import { ContextChips } from "../../clients/ui/src/composer/ContextChips.tsx";
import type { DesktopBridge } from "../../clients/ui/src/protocol/bridge.ts";
import { clearActiveSession, publishActiveSession } from "../../clients/ui/src/session/activeSession.ts";
import type { SessionWatch } from "../../clients/ui/src/session/model.ts";
import { initialWatch, reduceWatch } from "../../clients/ui/src/session/transcript.ts";
import { parseSessionLine } from "../../clients/ui/src/session/wire.ts";
import { ContextView } from "../../clients/ui/src/views/ContextView.tsx";

const window = new Window();
const saved = new Map<string, PropertyDescriptor | undefined>();

beforeAll(() => {
    const globals: Record<string, unknown> = {
        window,
        document: window.document,
        navigator: window.navigator,
        HTMLElement: window.HTMLElement,
        Node: window.Node,
        Event: window.Event,
        getComputedStyle: window.getComputedStyle.bind(window),
        IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [key, value] of Object.entries(globals)) {
        saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
});

afterAll(async () => {
    await window.happyDOM.close();
    for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
    }
});

const ATTACHED = { type: "attached", agent_id: "chat", capabilities: ["session.folders.v1"] };

function watchAfter(...frames: object[]): SessionWatch {
    return frames.reduce<SessionWatch>(
        (watch, frame) => reduceWatch(watch, parseSessionLine(JSON.stringify(frame))!),
        initialWatch("chat"),
    );
}

async function mount(node: ReactNode) {
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const root = createRoot(container as unknown as HTMLElement);
    await act(async () => root.render(node));
    const click = async (label: string): Promise<void> => {
        const button = [...container.querySelectorAll("button")].find((candidate) =>
            candidate.getAttribute("aria-label") === label || candidate.textContent === label);
        if (button === undefined) throw new Error(`No button: ${label}`);
        await act(async () => { (button as unknown as HTMLElement).click(); });
    };
    const unmount = async (): Promise<void> => {
        await act(async () => root.unmount());
        container.remove();
    };
    const render = async (next: ReactNode): Promise<void> => {
        await act(async () => root.render(next));
    };
    return { container, click, render, unmount };
}

test("@core the watch keeps the folder list and the last refusal", () => {
    const listed = { type: "session_folders", requestId: "a", folders: ["/work/notes"] };
    const refused = { type: "session_folder_rejected", requestId: "b", reason: "home" };

    expect(watchAfter(listed).folders).toEqual(["/work/notes"]);
    expect(watchAfter(listed, refused).folders).toEqual(["/work/notes"]);
    expect(watchAfter(listed, refused).folderRefusals).toEqual([{ requestId: "b", reason: "home" }]);
    expect(watchAfter(listed, refused, listed).foldersRequestId).toBe("a");
});

test("@core the Context window tab adds and removes linked folders", async () => {
    const sent: Record<string, unknown>[] = [];
    const bridge = { chooseFolders: async () => ["/work/picked"] } as unknown as DesktopBridge;
    publishActiveSession({
        bridge,
        agentId: "chat",
        contentId: "content",
        pane: "main",
        title: "Chat",
        chat: true,
        watch: watchAfter(
            ATTACHED,
            { type: "session_folders", requestId: "a", folders: ["/work/notes"] },
        ),
        // The host reads one command per line.
        send: (line) => {
            expect(line.endsWith("\n")).toBe(true);
            sent.push(JSON.parse(line));
        },
        start: () => undefined,
    });
    const view = await mount(<ContextView visible />);
    try {
        const row = view.container.querySelector(".linked-folder-row")!;
        expect(row.textContent).toContain("notes");
        expect(row.textContent).toContain("This computer");
        expect(row.textContent).toContain("Linked folder");

        await view.click("Add folder");
        expect(sent.at(-1)).toMatchObject({ type: "add_session_folder", path: "/work/picked" });

        await view.click("Remove notes");
        const escape = new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
        await act(async () => { view.container.querySelector(".project-folder-confirm button")!.dispatchEvent(escape as unknown as Event); });
        expect(view.container.querySelector(".project-folder-confirm")).toBeNull();

        await view.click("Remove notes");
        expect(sent.filter((line) => line.type === "remove_session_folder")).toEqual([]);
        const confirm = view.container.querySelector(".project-folder-confirm-remove")!;
        await act(async () => { (confirm as unknown as HTMLElement).click(); });
        expect(sent.at(-1)).toMatchObject({ type: "remove_session_folder", path: "/work/notes" });
    } finally {
        await view.unmount();
        clearActiveSession("content");
    }
});

test("@core a folder refusal shows once, where the change was asked for, until the next one", async () => {
    const sent: { requestId: string }[] = [];
    const bridge = { chooseFolders: async () => ["/home/me"] } as unknown as DesktopBridge;
    const send = (line: string): void => { sent.push(JSON.parse(line)); };
    let watch = watchAfter(ATTACHED);
    const publish = (agentId: string): void => publishActiveSession({
        bridge, agentId, contentId: "content", pane: "main", title: "Chat", chat: true, watch, send, start: () => undefined,
    });
    const composerNotice = (agentId: string) =>
        <FolderRefusalNotice place="composer" agentId={agentId} refusals={watch.folderRefusals} className="composer-notice" />;
    publish("chat");
    const pane = await mount(<ContextView visible />);
    const composer = await mount(composerNotice("chat"));
    const alerts = (): number[] => [pane, composer].map((view) => view.container.querySelectorAll('[role="alert"]').length);
    const refuseLast = async (agentId: string): Promise<void> => {
        const frame = { type: "session_folder_rejected", requestId: sent.at(-1)!.requestId, reason: "home" };
        watch = reduceWatch(watch, parseSessionLine(JSON.stringify(frame))!);
        await act(async () => publish(agentId));
        await composer.render(composerNotice(agentId));
    };
    try {
        await pane.click("Add folder");
        await refuseLast("chat");
        expect(alerts()).toEqual([1, 0]);
        expect(pane.container.textContent).toContain("Your home folder cannot be added.");

        await act(async () => { await pickAndAddFolders(bridge, send, "composer"); });
        expect(alerts()).toEqual([0, 0]);
        await refuseLast("chat");
        expect(alerts()).toEqual([0, 1]);

        await composer.render(composerNotice("other"));
        await composer.render(composerNotice("chat"));
        expect(alerts()).toEqual([0, 0]);
    } finally {
        await pane.unmount();
        await composer.unmount();
        clearActiveSession("content");
    }
});

test("@core a host without session folders gets no folder controls", async () => {
    publishActiveSession({
        bridge: {} as DesktopBridge,
        agentId: "chat",
        contentId: "content",
        pane: "main",
        title: "Chat",
        chat: true,
        watch: watchAfter({ ...ATTACHED, capabilities: [] }),
        send: () => undefined,
        start: () => undefined,
    });
    const view = await mount(<ContextView visible />);
    try {
        expect(view.container.textContent).toContain("Environment");
        expect(view.container.textContent).not.toContain("Folders");
    } finally {
        await view.unmount();
        clearActiveSession("content");
    }
});

test("@core the folder chip counts extra folders and offers Add folder", async () => {
    let added = 0;
    const view = await mount(
        <ContextChips
            folder="/work/vera"
            branch={undefined}
            folders={{ extra: 1, onAdd: () => { added += 1; }, disabled: false }}
        />,
    );
    try {
        expect(view.container.textContent).toContain("vera +1");
        await view.click("vera +1");
        await view.click("Add folder…");
        expect(added).toBe(1);
    } finally {
        await view.unmount();
    }
});

test("@core the folder list request is one whole line", () => {
    expect(listFoldersCommand("r1")).toBe('{"type":"list_session_folders","requestId":"r1"}\n');
});

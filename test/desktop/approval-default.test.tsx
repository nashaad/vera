import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { PermissionControl } from "../../clients/ui/src/composer/permissionControl.ts";
import { useNewPermission, type NewPermissionInput } from "../../clients/ui/src/composer/useNewPermission.tsx";
import { useSessionPermission, type SessionPermissionInput } from "../../clients/ui/src/composer/useSessionPermission.tsx";
import { ApprovalsSection } from "../../clients/ui/src/pages/settings/ApprovalsSection.tsx";
import type { ApprovalState } from "../../clients/ui/src/session/permissions.ts";
import { approvalDefaultLabel } from "../../clients/ui/src/state/approvalDefault.ts";
import { INITIAL_STATE, reduceConnection, type UiState } from "../../clients/ui/src/state/connection.ts";
import { ViewEnvContext, type ViewEnvironment } from "../../clients/ui/src/views/env.tsx";

const identity = { pid: 42, protocol_version: 7, build_id: "first" };

function attached(mode?: string): UiState {
    return { phase: "attached", identity: { ...identity, ...(mode === undefined ? {} : { approval_default: mode }) } };
}

test("@core the displayed default follows the host, failures and reconnects", () => {
    expect(approvalDefaultLabel(INITIAL_STATE)).toBe("Loading…");
    let state = reduceConnection(INITIAL_STATE, {
        type: "event", event: { type: "ready", pid: 42, buildId: "first", home: "/home/a" },
    });
    expect(approvalDefaultLabel(state)).toBe("Loading…");
    state = reduceConnection(state, { type: "identity", identity: { ...identity, approval_default: "auto" } });
    expect(approvalDefaultLabel(state)).toBe("Auto");
    state = reduceConnection(state, { type: "identity", identity: { ...identity, approval_default: "readonly" } });
    expect(approvalDefaultLabel(state)).toBe("Read only");
    state = reduceConnection(state, { type: "identity-failed" });
    expect(approvalDefaultLabel(state)).toBe("Unavailable");
    state = reduceConnection(state, { type: "identity", identity });
    expect(approvalDefaultLabel(state)).toBe("Unavailable");
    state = reduceConnection(state, { type: "identity", identity: { ...identity, approval_default: "team_review" } });
    expect(approvalDefaultLabel(state)).toBe("team_review");
    state = reduceConnection(state, { type: "event", event: { type: "disconnected", reason: "closed" } });
    expect(approvalDefaultLabel(state)).toBe("Unavailable");
    state = reduceConnection(state, { type: "event", event: { type: "ready", pid: 43, buildId: "second", home: "/home/b" } });
    expect(approvalDefaultLabel(state)).toBe("Loading…");
    state = reduceConnection(state, { type: "identity", identity: { pid: 43, protocol_version: 7, build_id: "second", approval_default: "ask" } });
    expect(approvalDefaultLabel(state)).toBe("Ask");
    expect(approvalDefaultLabel(attached("full_access"))).toBe("Full access");
});

test("@core sessionless Settings shows the host default and old-host unavailability", () => {
    const render = (connection: UiState): string => renderToStaticMarkup(
        <ViewEnvContext.Provider value={{ connection } as ViewEnvironment}>
            <ApprovalsSection />
        </ViewEnvContext.Provider>,
    );
    expect(render(attached("auto"))).toContain(">Auto</span>");
    expect(render(attached())).toContain(">Unavailable</span>");
    expect(render({ phase: "attached" })).toContain(">Loading…</span>");
});

async function withDom(run: (container: HTMLElement) => Promise<void>): Promise<void> {
    const window = new Window({ url: "https://example.test" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries({
        window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement,
        HTMLButtonElement: window.HTMLButtonElement, Node: window.Node, Event: window.Event,
        MouseEvent: window.MouseEvent, getComputedStyle: window.getComputedStyle.bind(window),
        IS_REACT_ACT_ENVIRONMENT: true,
    })) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    try {
        await run(container as unknown as HTMLElement);
    } finally {
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor === undefined) Reflect.deleteProperty(globalThis, key);
            else Object.defineProperty(globalThis, key, descriptor);
        }
    }
}

// The permission control as the add menu shows it: its current mode, and the menu of modes.
function Shown({ permission }: { readonly permission: PermissionControl }) {
    return (
        <>
            <button type="button" className="current" title={permission.title}>{permission.current}</button>
            {permission.menu()}
        </>
    );
}

const handlers = { onOpen: () => {}, onClose: () => {} };

function NewPermission(props: Pick<NewPermissionInput, "mode" | "defaultLabel" | "onPick">) {
    return <Shown permission={useNewPermission({ ...props, ...handlers, defaultMode: undefined, disabled: false })} />;
}

function SessionPermission(props: Omit<SessionPermissionInput, "onOpen" | "onClose">) {
    return <Shown permission={useSessionPermission({ ...props, ...handlers })} />;
}

function choice(container: HTMLElement, label: string): HTMLButtonElement {
    const button = [...container.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"], [role="menuitem"]')]
        .find((item) => item.querySelector(".approval-item-name")?.textContent === label);
    if (button === undefined) throw new Error(`No approval choice: ${label}`);
    return button;
}

test("@core new chat keeps inherited and explicit choices separate", async () => {
    await withDom(async (container) => {
        const { createRoot } = await import("react-dom/client");
        const root = createRoot(container);
        const selections: Array<string | undefined> = [];
        function Example({ defaultLabel }: { readonly defaultLabel: string }) {
            const [mode, setMode] = useState<string | undefined>(undefined);
            return <NewPermission mode={mode} defaultLabel={defaultLabel} onPick={(next) => { selections.push(next); setMode(next); }} />;
        }
        const render = async (label: string): Promise<void> => { await act(async () => { root.render(<Example defaultLabel={label} />); }); };
        const current = (): string | null => container.querySelector(".current")!.textContent;
        try {
            await render("Auto");
            expect(current()).toBe("Default (Auto)");
            expect(choice(container, "Use the default").textContent).toContain("Auto");
            expect(choice(container, "Approve for me")).not.toBeNull();
            await act(async () => { choice(container, "Read only").click(); });
            expect(selections).toEqual(["readonly"]);
            await render("Ask");
            expect(current()).toBe("Read only");
            expect(choice(container, "Use the default").textContent).toContain("Ask");
            await act(async () => { choice(container, "Use the default").click(); });
            expect(selections).toEqual(["readonly", undefined]);
            expect(current()).toBe("Default (Ask)");
        } finally {
            await act(async () => { root.unmount(); });
        }
    });
});

test("@core only a matching saved-default reply requests a fresh host read", async () => {
    await withDom(async (container) => {
        const { createRoot } = await import("react-dom/client");
        const root = createRoot(container);
        const sent: Array<{ type: string; requestId: string }> = [];
        let refreshes = 0;
        const saved = (): void => { refreshes += 1; };
        const initial: ApprovalState = { mode: "readonly", pending: false, modes: [], grants: [], preferences: [] };
        const render = async (approval: ApprovalState, refused?: string): Promise<void> => {
            await act(async () => { root.render(<SessionPermission approval={approval} refused={refused} enabled send={(line) => sent.push(JSON.parse(line))} onDefaultSaved={saved} />); });
        };
        const save = async (): Promise<string> => {
            await act(async () => { choice(container, "Make this the default for new sessions").click(); });
            const command = sent.at(-1)!;
            expect(command.type).toBe("update_permissions");
            return command.requestId;
        };
        try {
            await render(initial);
            const first = await save();
            expect(refreshes).toBe(0);
            await render({ ...initial, requestId: "another-request" });
            expect(refreshes).toBe(0);
            await render({ ...initial, requestId: first, pending: true });
            expect(refreshes).toBe(1);
            await render({ ...initial, requestId: first, pending: false });
            expect(refreshes).toBe(1);
            const refused = await save();
            await render(initial, refused);
            await render({ ...initial, requestId: refused });
            expect(refreshes).toBe(1);
            const warning = await save();
            await render({ ...initial, requestId: warning, warning: "The session changed but saving may have failed" });
            expect(refreshes).toBe(2);
        } finally {
            await act(async () => { root.unmount(); });
        }
    });
});

test("@core a mode picked mid-turn shows no wait on the control", async () => {
    await withDom(async (container) => {
        const { createRoot } = await import("react-dom/client");
        const root = createRoot(container);
        const sent: Array<{ type: string; requestId: string }> = [];
        const initial: ApprovalState = { mode: "auto", pending: true, modes: [], grants: [], preferences: [] };
        const render = async (approval: ApprovalState): Promise<void> => {
            const props = { approval, refused: undefined, enabled: true, send: (line: string) => { sent.push(JSON.parse(line)); } };
            await act(async () => { root.render(<SessionPermission {...props} />); });
        };
        try {
            await render(initial);
            const pill = container.querySelector<HTMLButtonElement>(".current")!;
            await act(async () => { choice(container, "Ask for approval").click(); });
            await render({ ...initial, mode: "ask", requestId: sent.at(-1)!.requestId });
            expect(pill.textContent).toBe("Ask for approval");
            expect(pill.title).toBe("Ask for approval\nChoose how tool calls are approved");
        } finally {
            await act(async () => { root.unmount(); });
        }
    });
});

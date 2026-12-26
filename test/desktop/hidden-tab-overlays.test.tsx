import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, useState, type ReactNode } from "react";

import { NAVIGATION_COMMANDS, registerNavigationCommands } from "../../clients/ui/src/commands/navigation-commands.ts";
import { CommandRegistry } from "../../clients/ui/src/commands/registry.ts";
import { OverlaySheet } from "../../clients/ui/src/overlays/OverlaySheet.tsx";
import { promptShown } from "../../clients/ui/src/overlays/sheetStack.ts";
import { ArcDocument } from "../../clients/ui/src/pages/arc/ArcDocument.tsx";
import { ArcRecordSheet } from "../../clients/ui/src/pages/arc/ArcRecordSheet.tsx";
import { ContextMenu } from "../../clients/ui/src/workbench/ContextMenu.tsx";
import { TabShownContext } from "../../clients/ui/src/workbench/tab-context.tsx";

test("@core a record sheet in a hidden tab leaves the app usable and keeps what was typed", async () => {
    function Field() {
        const [text, setText] = useState("Chart the shoals");
        return <input aria-label="Task title" value={text} onChange={(event) => setText(event.target.value)} />;
    }
    await withTab((shown) => <ArcRecordSheet title="New task" close={() => {}}><Field /></ArcRecordSheet>, async ({ body, show }) => {
        const sidebar = body.querySelector<HTMLElement>(".sidebar")!;
        const title = () => body.querySelector<HTMLInputElement>('input[aria-label="Task title"]')!;
        expect(sidebar.inert).toBe(true);
        await show(false);
        expect(sidebar.inert).toBeFalsy();
        expect(body.querySelector("[aria-modal='true'], [role='dialog']")).toBeNull();
        (body.ownerDocument.activeElement as HTMLElement).blur();
        await show(true);
        expect(sidebar.inert).toBe(true);
        expect(title().value).toBe("Chart the shoals");
        expect(body.ownerDocument.activeElement).toBe(title());
    });
});

test("@core a sheet in a hidden tab is not closed by Escape or by another sheet", async () => {
    let closed = 0;
    let other: (open: boolean) => void = () => {};
    function Other() {
        const [open, setOpen] = useState(false);
        other = setOpen;
        return open ? <OverlaySheet title="Shortcuts" name="shortcuts" onClose={() => setOpen(false)}>Keys</OverlaySheet> : null;
    }
    await withTab(() => <OverlaySheet title="Plugin" name="plugin-detail" onClose={() => closed++}>Facts</OverlaySheet>, async ({ body, show, escape }) => {
        await show(false);
        await escape();
        await act(async () => other(true));
        expect(body.querySelector('[data-overlay="shortcuts"]')).not.toBeNull();
        await escape();
        expect(body.querySelector('[data-overlay="shortcuts"]')).toBeNull();
        expect(closed).toBe(0);
        await show(true);
        await escape();
        expect(closed).toBe(1);
    }, <Other />);
});

test("@core a confirmation is still on top of its sheet when the tab is shown again", async () => {
    const closed: string[] = [];
    function Detail() {
        const [asking, setAsking] = useState(false);
        return <OverlaySheet title="Plugin" name="plugin-detail" onClose={() => closed.push("detail")}>
            <button type="button" data-ask onClick={() => setAsking(true)}>Remove</button>
            {asking ? <OverlaySheet prompt title="Remove plugin?" name="remove-plugin"
                onClose={() => closed.push("question")}>Gone for good</OverlaySheet> : null}
        </OverlaySheet>;
    }
    await withTab(() => <Detail />, async ({ body, show, escape }) => {
        await act(async () => body.querySelector<HTMLButtonElement>("[data-ask]")!.click());
        await show(false);
        await show(true);
        await escape();
        expect(closed).toEqual(["question"]);
    });
});

test("@core a menu closes when its tab is hidden", async () => {
    function Menu() {
        const [open, setOpen] = useState(true);
        return open ? <ContextMenu modal x={0} y={0} entries={[{ kind: "item", label: "Add", command: "add" }]}
            onRun={() => {}} onClose={() => setOpen(false)} /> : null;
    }
    await withTab(() => <Menu />, async ({ body, show }) => {
        expect(body.querySelector(".menu-backdrop")).not.toBeNull();
        await show(false);
        expect(body.querySelector(".menu-backdrop")).toBeNull();
        expect(body.querySelector("[role='menu']")).toBeNull();
    });
});

test("@core an expanded description closes its modal window when its tab is hidden", async () => {
    await withTab(() => <ArcDocument label="Description" inputLabel="Task body" value="Sound the channel" onChange={() => {}} />, async ({ body, show }) => {
        const expand = body.querySelector<HTMLButtonElement>('button[aria-label="Expand to fill"]')!;
        await act(async () => expand.click());
        expect(body.querySelector("dialog")).not.toBeNull();
        await show(false);
        expect(body.querySelector("dialog")).toBeNull();
        expect(body.textContent).toContain("Sound the channel");
    });
});

test("@core Back and Forward wait while a question is open", async () => {
    const commands = new CommandRegistry(promptShown);
    const stepped: string[] = [];
    const dispose = registerNavigationCommands(commands, (action) => stepped.push(action.type));
    let answer: () => void = () => {};
    function Question() {
        const [open, setOpen] = useState(true);
        answer = () => setOpen(false);
        return open ? <OverlaySheet prompt title="Leave task?" name="arc-dirty-draft" onClose={answer}>Unsaved</OverlaySheet> : null;
    }
    await withTab(() => <Question />, async ({ show }) => {
        const step = () => { commands.execute(NAVIGATION_COMMANDS.back); commands.execute(NAVIGATION_COMMANDS.forward); };
        step();
        expect(stepped).toEqual([]);
        // A question kept in a hidden tab is not in the way.
        await show(false);
        step();
        expect(stepped).toEqual(["back", "forward"]);
        await show(true);
        await act(async () => answer());
        step();
        expect(stepped).toEqual(["back", "forward", "back", "forward"]);
    });
    dispose();
});

interface Tab {
    readonly body: HTMLElement;
    readonly show: (shown: boolean) => Promise<void>;
    readonly escape: () => Promise<void>;
}

// An app of a sidebar and one tab, which `show` hides the way the workbench does.
async function withTab(content: (shown: boolean) => ReactNode, run: (tab: Tab) => Promise<void>, outside?: ReactNode) {
    const window = new Window({ url: "https://example.test/" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    const globals: Record<string, unknown> = {
        window, document: window.document, navigator: window.navigator,
        HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event,
        KeyboardEvent: window.KeyboardEvent, IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    const render = (shown: boolean) => act(async () => root.render(<>
        <nav className="sidebar" />
        <div hidden={!shown}><TabShownContext.Provider value={shown}>{content(shown)}</TabShownContext.Provider></div>
        {outside}
    </>));
    try {
        await render(true);
        await run({
            body: window.document.body as unknown as HTMLElement,
            show: render,
            escape: () => act(async () => {
                window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
            }),
        });
    } finally {
        await act(async () => root.unmount());
        for (const [key, descriptor] of previous) {
            if (descriptor === undefined) delete (globalThis as Record<string, unknown>)[key];
            else Object.defineProperty(globalThis, key, descriptor);
        }
        await window.happyDOM.close();
    }
}

test("@core no command runs while a question is open", async () => {
    const ran: string[] = [];
    const commands = new CommandRegistry(promptShown);
    commands.register({ id: "chat.new", title: "New chat", run: () => { ran.push("chat.new"); } });
    await withTab(() => <OverlaySheet title="Leave task?" name="arc-dirty-draft" prompt onClose={() => {}}>Leave?</OverlaySheet>, async (tab) => {
        expect(commands.execute("chat.new")).toBe(true);
        expect(ran).toEqual([]);
        await tab.show(false);
        commands.execute("chat.new");
        expect(ran).toEqual(["chat.new"]);
    });
});

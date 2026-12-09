import { afterEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

import type { ProjectSummary } from "../../clients/ui/src/protocol/projects.ts";
import { clearProjectView, selectProjectView } from "../../clients/ui/src/projects/selection.ts";
import type { Block } from "../../clients/ui/src/session/model.ts";
import { Transcript } from "../../clients/ui/src/session/Transcript.tsx";

const TITLE = "Crow survey";

function project(): ProjectSummary {
    return {
        id: "project-1",
        title: "Crow chart",
        created_at: 1,
        updated_at: 2,
        session_count: 2,
        coordinator_count: 1,
        sessions: [
            { id: "coordinator-1", role: "coordinator" },
            { id: "thread-crow", role: "thread" },
        ],
    };
}

function threadTitle(id: string): string | undefined {
    return id === "thread-crow" ? TITLE : undefined;
}

function startThread(): Block {
    return {
        kind: "tools",
        key: "tools-1",
        active: false,
        calls: [{ tool: "start_thread", title: "Start thread", args: { title: TITLE }, state: "done" }],
    };
}

function answer(text: string): Block {
    return { kind: "text", key: "answer", text };
}

interface Mounted {
    readonly window: Window;
    readonly root: Root;
    readonly clicked: string[];
    close: () => Promise<void>;
}

async function mount(blocks: readonly Block[]): Promise<Mounted> {
    const window = new Window({ url: "https://example.test" });
    const globals: Record<string, unknown> = {
        window,
        document: window.document,
        navigator: window.navigator,
        HTMLElement: window.HTMLElement,
        HTMLButtonElement: window.HTMLButtonElement,
        Node: window.Node,
        Event: window.Event,
        MouseEvent: window.MouseEvent,
        getComputedStyle: window.getComputedStyle.bind(window),
        IS_REACT_ACT_ENVIRONMENT: true,
    };
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const clicked: string[] = [];
    const root = createRoot(window.document.body);
    await act(async () => {
        root.render(<Transcript blocks={blocks} running={false} sessionId="coordinator-1"
            threadTitle={threadTitle} onOpenThread={(title) => clicked.push(title)} />);
    });
    return {
        window,
        root,
        clicked,
        close: async () => {
            await act(async () => root.unmount());
            for (const [key, descriptor] of previous) {
                if (descriptor === undefined) Reflect.deleteProperty(globalThis, key);
                else Object.defineProperty(globalThis, key, descriptor);
            }
        },
    };
}

afterEach(() => {
    clearProjectView();
});

test("@core clicking the relay label opens the thread by title", async () => {
    selectProjectView(project(), "coordinator-1");
    const mounted = await mount([startThread(), answer("Started.")]);
    try {
        const link = mounted.window.document.querySelector<HTMLButtonElement>("button.thread-link");
        expect(link?.textContent).toBe(`> ${TITLE}`);
        await act(async () => link!.click());
        expect(mounted.clicked).toEqual([TITLE]);
    } finally {
        await mounted.close();
    }
});

test("@core clicking the bold thread name in the ready notice opens the thread", async () => {
    selectProjectView(project(), "coordinator-1");
    const mounted = await mount([answer(`The new thread is ready: **${TITLE}**.`)]);
    try {
        const link = mounted.window.document.querySelector<HTMLButtonElement>(".thread-ready button.thread-link");
        expect(link?.textContent).toBe(TITLE);
        await act(async () => link!.click());
        expect(mounted.clicked).toEqual([TITLE]);
    } finally {
        await mounted.close();
    }
});

import { afterEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

import type { ProjectSummary } from "../../clients/ui/src/protocol/projects.ts";
import { clearProjectView, selectProjectView } from "../../clients/ui/src/projects/selection.ts";
import type { ThreadChipState } from "../../clients/ui/src/projects/threadRows.ts";
import type { Block } from "../../clients/ui/src/session/model.ts";
import { threadChipTarget, type ThreadChipRef } from "../../clients/ui/src/session/threadChips.ts";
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

function coordinatorOnlyProject(): ProjectSummary {
    return {
        ...project(),
        session_count: 1,
        sessions: [{ id: "coordinator-1", role: "coordinator" }],
    };
}

// A second listed thread that shares a title with an in-progress start.
const LOOKOUT = "Lookout";

function projectListingLookout(): ProjectSummary {
    return {
        ...project(),
        session_count: 3,
        sessions: [
            { id: "coordinator-1", role: "coordinator" },
            { id: "thread-crow", role: "thread" },
            { id: "thread-old", role: "thread" },
        ],
    };
}

function threadTitle(id: string): string | undefined {
    if (id === "thread-old") return LOOKOUT;
    return id === "thread-crow" ? TITLE : undefined;
}

// Mirrors the lookup Conversation uses: a chip names state only for a thread it resolves to.
function listedState(chip: ThreadChipRef): ThreadChipState | undefined {
    return threadChipTarget(chip, projectListingLookout(), threadTitle) === undefined ? undefined : "needs_you";
}

function startCall(title: string, state: "running" | "done" | "failed" | "withheld", output?: string): Block {
    return {
        kind: "tools",
        key: `tools-start-${title}-${state}`,
        active: false,
        calls: [{ tool: "start_thread", title: "Start thread", args: { title }, state, ...(output === undefined ? {} : { output }) }],
    };
}

function startThread(): Block {
    return {
        kind: "tools",
        key: "tools-1",
        active: false,
        calls: [{
            tool: "start_thread",
            title: "Start thread",
            args: { title: TITLE },
            output: JSON.stringify({ thread_id: "thread-crow" }),
            state: "done",
        }],
    };
}

function messageThread(): Block {
    return messageThreadTo("thread-crow");
}

function messageThreadTo(threadId: string, state: "done" | "failed" | "withheld" = "done"): Block {
    return {
        kind: "tools",
        key: `tools-${threadId}-${state}`,
        active: false,
        calls: [{ tool: "message_thread", title: "Message thread", args: { thread_id: threadId }, state }],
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

async function mount(blocks: readonly Block[], threadState?: (chip: ThreadChipRef) => ThreadChipState | undefined): Promise<Mounted> {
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
            threadTitle={threadTitle} onOpenThread={(chip) => clicked.push(chip.title)}
            {...(threadState === undefined ? {} : { threadState })} />);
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

test("@core clicking a thread chip opens the thread", async () => {
    selectProjectView(project(), "coordinator-1");
    const mounted = await mount([startThread(), answer("Started.")]);
    try {
        const chip = mounted.window.document.querySelector<HTMLButtonElement>("button.thread-chip");
        expect(chip?.querySelector(".thread-chip-title")?.textContent).toBe(TITLE);
        await act(async () => chip!.click());
        expect(mounted.clicked).toEqual([TITLE]);
    } finally {
        await mounted.close();
    }
});

test("@core a turn names one thread twice and still gets one chip", async () => {
    selectProjectView(project(), "coordinator-1");
    const mounted = await mount([startThread(), messageThread(), answer("Started.")]);
    try {
        expect(mounted.window.document.querySelectorAll("button.thread-chip")).toHaveLength(1);
    } finally {
        await mounted.close();
    }
});

test("@core a start chip is clickable and running before the project lists the thread", async () => {
    selectProjectView(coordinatorOnlyProject(), "coordinator-1");
    const mounted = await mount([startThread(), answer("Started.")]);
    try {
        const chip = mounted.window.document.querySelector<HTMLButtonElement>("button.thread-chip");
        expect(chip?.getAttribute("data-state")).toBe("running");
        expect(chip?.getAttribute("aria-label")).toBe(`${TITLE}, working`);
        await act(async () => chip!.click());
        expect(mounted.clicked).toEqual([TITLE]);
    } finally {
        await mounted.close();
    }
});

test("@core a chip shows the thread's live state", async () => {
    selectProjectView(project(), "coordinator-1");
    const mounted = await mount([messageThread(), answer("Sent.")], () => "needs_you");
    try {
        const chip = mounted.window.document.querySelector(".thread-chip");
        expect(chip?.getAttribute("data-state")).toBe("needs_you");
        expect(chip?.getAttribute("aria-label")).toBe(`${TITLE}, needs you`);
        expect(chip?.querySelector(".thread-chip-mark")?.textContent).toBe("!");
        expect(chip?.querySelector(".thread-chip-mark")?.getAttribute("aria-hidden")).toBe("true");
    } finally {
        await mounted.close();
    }
});

test("@core a failed or withheld message_thread call gets no chip", async () => {
    selectProjectView(project(), "coordinator-1");
    const mounted = await mount([messageThreadTo("thread-crow", "failed"), messageThreadTo("thread-crow", "withheld"), answer("Sent.")]);
    try {
        expect(mounted.window.document.querySelector(".thread-chip")).toBeNull();
    } finally {
        await mounted.close();
    }
});

test("@core a failed or withheld start_thread call gets no chip", async () => {
    selectProjectView(project(), "coordinator-1");
    const mounted = await mount([
        startCall(TITLE, "failed", JSON.stringify({ thread_id: "thread-crow" })),
        startCall(TITLE, "withheld"),
        answer("Not started."),
    ]);
    try {
        expect(mounted.window.document.querySelector(".thread-chip")).toBeNull();
    } finally {
        await mounted.close();
    }
});

test("@core a message chip for a thread the project does not list is not clickable", async () => {
    selectProjectView(coordinatorOnlyProject(), "coordinator-1");
    const mounted = await mount([messageThreadTo("thread-ghost"), answer("Sent.")]);
    try {
        expect(mounted.window.document.querySelector("button.thread-chip")).toBeNull();
        const chip = mounted.window.document.querySelector(".thread-chip");
        expect(chip?.tagName).toBe("SPAN");
        expect(chip?.textContent).toBe("thread-g");
    } finally {
        await mounted.close();
    }
});

test("@core a start still in progress is not clickable", async () => {
    selectProjectView(coordinatorOnlyProject(), "coordinator-1");
    const block: Block = {
        kind: "tools",
        key: "tools-starting",
        active: false,
        calls: [{ tool: "start_thread", title: "Start thread", args: { title: "Fresh" }, state: "running" }],
    };
    const mounted = await mount([block]);
    try {
        expect(mounted.window.document.querySelector("button.thread-chip")).toBeNull();
        expect(mounted.window.document.querySelector(".thread-chip")?.getAttribute("data-state")).toBe("running");
    } finally {
        await mounted.close();
    }
});

test("@core an in-progress start does not borrow a listed thread's title or state", async () => {
    selectProjectView(projectListingLookout(), "coordinator-1");
    const mounted = await mount([startCall(LOOKOUT, "running"), answer("Starting.")], listedState);
    try {
        expect(mounted.window.document.querySelector("button.thread-chip")).toBeNull();
        const chip = mounted.window.document.querySelector(".thread-chip");
        expect(chip?.getAttribute("data-state")).toBe("running");
        expect(chip?.getAttribute("aria-label")).toBe(`${LOOKOUT}, working`);
    } finally {
        await mounted.close();
    }
});

test("@core a start that returned no thread id is not clickable, even when a listed thread shares its title", async () => {
    selectProjectView(projectListingLookout(), "coordinator-1");
    const mounted = await mount([startCall(LOOKOUT, "done", "not json"), answer("Started.")], listedState);
    try {
        expect(mounted.window.document.querySelector("button.thread-chip")).toBeNull();
        const chip = mounted.window.document.querySelector(".thread-chip");
        expect(chip?.getAttribute("data-state")).toBe("idle");
        expect(chip?.getAttribute("aria-label")).toBe(LOOKOUT);
    } finally {
        await mounted.close();
    }
});

test("@core the ready notice still opens a listed thread by its title", async () => {
    selectProjectView(projectListingLookout(), "coordinator-1");
    const mounted = await mount([answer(`The new thread is ready: **${LOOKOUT}**.`)], listedState);
    try {
        const link = mounted.window.document.querySelector<HTMLButtonElement>(".thread-ready button.thread-link");
        expect(link?.textContent).toBe(LOOKOUT);
        await act(async () => link!.click());
        expect(mounted.clicked).toEqual([LOOKOUT]);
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

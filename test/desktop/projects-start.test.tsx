import { afterEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";

import { composerDraft } from "../../clients/ui/src/composer/draft-state.ts";
import type { ProjectSessionRef, ProjectSummary } from "../../clients/ui/src/protocol/projects.ts";
import { EmptyTranscript, ProjectStart } from "../../clients/ui/src/projects/ProjectStart.tsx";
import { clearProjectView, selectProjectView } from "../../clients/ui/src/projects/selection.ts";

function project(sessions: readonly ProjectSessionRef[] = [{ id: "coord", role: "coordinator" }]): ProjectSummary {
    return {
        id: "project-1",
        title: "Crow chart",
        created_at: 1,
        updated_at: 2,
        session_count: sessions.length,
        coordinator_count: 1,
        sessions,
    };
}

function record(): Record<string, unknown> {
    return {
        schema_version: 1,
        id: "project-1",
        title: "Crow chart",
        ask: "Plot the route",
        folders: [],
        created_at: 1,
        updated_at: 2,
        sessions: [{ id: "coord", role: "coordinator", values: {} }],
        values: {},
    };
}

async function flush(ms = 0): Promise<void> {
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, ms));
    });
}

async function waitFor(check: () => boolean, ms = 2_000): Promise<void> {
    const start = Date.now();
    while (!check()) {
        if (Date.now() - start > ms) throw new Error("Timed out waiting for condition.");
        await flush(10);
    }
}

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

afterEach(() => {
    clearProjectView();
});

test("@core project starters fill the composer without sending", async () => {
    await withDom(async (container) => {
        const { createRoot } = await import("react-dom/client");
        const root = createRoot(container);
        try {
            await act(async () => {
                root.render(<ProjectStart project={project()} agentId="coord" contentId="tab-1" />);
            });
            expect(container.querySelector(".project-start-greeting")?.textContent).toBe("What should we work on in Crow chart?");
            const buttons = [...container.querySelectorAll<HTMLButtonElement>(".project-start-action")];
            expect(buttons.map((button) => button.textContent)).toEqual(["Make a plan", "Add a folder", "Pick up recent work"]);
            await act(async () => { buttons[0]!.click(); });
            expect(composerDraft("tab-1", "coord").get("text", "")).toBe("Help me plan the work for this project.");
            await act(async () => { buttons[2]!.click(); });
            expect(composerDraft("tab-1", "coord").get("text", ""))
                .toBe("Look at my recent sessions and suggest what to continue in this project.");
        } finally {
            await act(async () => { root.unmount(); });
        }
    });
});

test("@core project starter adds a folder without filling the composer", async () => {
    await withDom(async (container) => {
        const calls: { name: string; payload: Record<string, unknown> }[] = [];
        let fail = false;
        Object.defineProperty(window, "veraDesktop", {
            configurable: true,
            value: {
                projects: async (name: string, payload: Record<string, unknown>) => {
                    calls.push({ name, payload });
                    if (name === "get") return { ok: true, value: record() };
                    if (name === "add-folder") {
                        return fail
                            ? { ok: false, reason: "folder does not exist: /tmp/nope" }
                            : { ok: true, value: { folders: ["/Users/nash/Projects/raven"], updated_at: 5 } };
                    }
                    return { ok: false, reason: `unexpected request ${name}` };
                },
                chooseFolder: async () => "/Users/nash/Projects/raven",
            },
        });
        const { createRoot } = await import("react-dom/client");
        const root = createRoot(container);
        const addButton = (): HTMLButtonElement => [...container.querySelectorAll<HTMLButtonElement>(".project-start-action")]
            .find((button) => button.textContent === "Add a folder")!;
        try {
            await act(async () => {
                root.render(<ProjectStart project={project()} agentId="coord" contentId="tab-add" />);
            });
            await waitFor(() => calls.some((call) => call.name === "get"));
            await act(async () => { addButton().click(); });
            await waitFor(() => calls.some((call) => call.name === "add-folder"));
            expect(composerDraft("tab-add", "coord").get("text", "")).toBe("");
            expect(calls.find((call) => call.name === "add-folder")?.payload)
                .toEqual({ project_id: "project-1", folder: "/Users/nash/Projects/raven" });

            fail = true;
            await act(async () => { addButton().click(); });
            await waitFor(() => container.querySelector(".project-start-error") !== null);
            expect(container.querySelector(".project-start-error")?.textContent)
                .toBe("folder does not exist: /tmp/nope");
        } finally {
            await act(async () => { root.unmount(); });
        }
    });
});

test("the empty transcript greets a project coordinator and leaves other sessions alone", async () => {
    await withDom(async (container) => {
        const { createRoot } = await import("react-dom/client");
        const root = createRoot(container);
        const render = async (agentId: string, sessions: readonly ProjectSessionRef[]): Promise<void> => {
            await act(async () => {
                selectProjectView(project(sessions), "coord");
                root.render(<EmptyTranscript agentId={agentId} contentId="tab-1" />);
            });
        };
        try {
            await render("coord", [{ id: "coord", role: "coordinator" }]);
            expect(container.querySelector(".project-start-greeting")?.textContent).toBe("What should we work on in Crow chart?");
            await render("coord", [{ id: "coord", role: "coordinator" }, { id: "thread-1", role: "thread" }]);
            expect(container.querySelector(".project-start-greeting")).toBeNull();
            expect(container.textContent).toContain("Nothing has been said in this session yet.");
            await render("thread-1", [{ id: "coord", role: "coordinator" }]);
            expect(container.querySelector(".project-start-greeting")).toBeNull();
        } finally {
            await act(async () => { root.unmount(); });
        }
    });
});

import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { ArcCreateActions } from "../../clients/ui/src/pages/arc/ArcCreateActions.tsx";
import { ArcProjectCreateView } from "../../clients/ui/src/pages/arc/NewProjectForm.tsx";
import { ArcTaskCreateView } from "../../clients/ui/src/pages/arc/NewTaskForm.tsx";
import { ArcProjectConfirmation, ArcProjectsPage, finishArcProjectCreate } from "../../clients/ui/src/pages/arc/ProjectsPage.tsx";
import { ArcTasksPage, openCreatedArcTask } from "../../clients/ui/src/pages/arc/TasksPage.tsx";
import { ArcCreateRequest } from "../../clients/ui/src/pages/arc/create-request.ts";
import type { ArcProjectCreateSource, ArcTaskCreateSource } from "../../clients/ui/src/pages/arc/create-source.ts";
import { defaultArcDisplay } from "../../clients/ui/src/pages/arc/helpers.ts";
import type { Project } from "../../packages/arc/src/types.ts";
import {
    prepareArcProjectCreate,
    prepareArcTaskCreate,
    submitArcCreateOnEnter,
} from "../../clients/ui/src/pages/arc/create-validation.ts";

interface Props {
    [key: string]: unknown;
    children?: ReactNode;
}

function elements(node: ReactNode): ReactElement<Props>[] {
    if (!isValidElement<Props>(node)) {
        return [];
    }
    return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}

async function flush(): Promise<void> {
    for (let count = 0; count < 20; count++) {
        await Promise.resolve();
    }
}

const source: ArcTaskCreateSource = {
    createTask: async () => ({ ok: false, code: "unavailable", message: "Unavailable" }),
    listProjects: async () => ({ ok: true, result: { items: [], nextCursor: null } }),
};

const projectSource: ArcProjectCreateSource = {
    createProject: async () => ({ ok: false, code: "unavailable", message: "Unavailable" }),
};

const noop = (): void => {};

function createButton(markup: string, label: string): string {
    return markup.match(new RegExp(`<button[^>]*>${label}</button>`))?.[0] ?? "";
}

describe("Arc create forms", () => {
    test("creation buttons support both callbacks and the new sources", () => {
        const tasks = {
            rows: { state: "unknown" } as const,
            display: defaultArcDisplay("tasks"),
            onDisplayChange: noop,
            onOpenTask: noop,
        };
        const projects = {
            rows: { state: "unknown" } as const,
            display: defaultArcDisplay("projects"),
            onDisplayChange: noop,
        };
        const taskCallback = renderToStaticMarkup(<ArcTasksPage {...tasks} onNewTask={noop} />);
        const taskForm = renderToStaticMarkup(<ArcTasksPage {...tasks} createSource={source} onRefreshTasks={noop} />);
        const projectCallback = renderToStaticMarkup(<ArcProjectsPage {...projects} onNewProject={noop} />);
        const projectForm = renderToStaticMarkup(<ArcProjectsPage {...projects} createSource={projectSource} onRefreshProjects={noop} />);
        for (const [markup, label] of [
            [taskCallback, "New task"], [taskForm, "New task"],
            [projectCallback, "New project"], [projectForm, "New project"],
        ]) {
            const button = createButton(markup!, label!);
            expect(button).not.toBe("");
            expect(button).not.toContain("disabled");
        }
        expect(createButton(renderToStaticMarkup(<ArcTasksPage {...tasks} />), "New task")).toContain("disabled");
        expect(createButton(renderToStaticMarkup(<ArcProjectsPage {...projects} />), "New project")).toContain("disabled");
    });

    test("@core task input maps optional fields and counts Unicode code points", () => {
        expect(prepareArcTaskCreate({ title: "  ", body: "", priority: 0, project: null }).error)
            .toBe("Title is required.");
        expect(prepareArcTaskCreate({ title: "\u{1f642}".repeat(500), body: "", priority: 0, project: null }).error)
            .toBeNull();
        expect(prepareArcTaskCreate({ title: "\u{1f642}".repeat(501), body: "", priority: 0, project: null }).error)
            .toBe("Title must be at most 500 characters.");
        expect(prepareArcTaskCreate({ title: " Write ", body: "Details", priority: 3, project: 72 })).toEqual({
            input: { title: " Write ", body: "Details", priority: 3, project: 72 },
            error: null,
        });
        expect(prepareArcTaskCreate({ title: "Write", body: "", priority: 0, project: null }).input).toEqual({
            title: "Write",
            body: "",
            priority: 0,
            project: null,
        });
        expect(prepareArcTaskCreate({ title: "Write", body: "\u{1f642}".repeat(65_537), priority: 0, project: null }).error)
            .toContain("262144 UTF-8 bytes");
    });

    test("@core project input preserves the draft and maps an optional target date", () => {
        expect(prepareArcProjectCreate({ name: " ", brief: "", targetDate: "" }).error).toBe("Name is required.");
        expect(prepareArcProjectCreate({ name: ` ${"a".repeat(500)} `, brief: "", targetDate: "" }).error).toBeNull();
        expect(prepareArcProjectCreate({ name: "a".repeat(501), brief: "", targetDate: "" }).error)
            .toBe("Name must be at most 500 characters.");
        expect(prepareArcProjectCreate({ name: " Garden ", brief: "Plan", targetDate: "2026-12-01" })).toEqual({
            input: { name: " Garden ", brief: "Plan", targetDate: "2026-12-01" },
            error: null,
        });
        expect(prepareArcProjectCreate({ name: "Garden", brief: "", targetDate: "" }).input).toEqual({
            name: "Garden",
            brief: "",
            targetDate: null,
        });
        expect(prepareArcProjectCreate({ name: "Garden", brief: "\u{1f642}".repeat(16_385), targetDate: "" }).error)
            .toContain("65536 UTF-8 bytes");
    });

    test("@core title Enter sends one task and opens the created task", async () => {
        let sent = 0;
        const navigation: string[] = [];
        const request = new ArcCreateRequest<{ title: string }, { id: string }>({
            kind: "task",
            send: async () => {
                sent++;
                return { ok: true, result: { id: "task-123" } };
            },
            validResult: (result) => Boolean(result.id),
            onCreated: (result) => openCreatedArcTask(
                result.id,
                () => navigation.push("close"),
                (id) => navigation.push(`open:${id}`),
            ),
        });
        const view = ArcTaskCreateView({
            source,
            title: "Write",
            body: "Body draft",
            priority: 0,
            project: null,
            state: request.getState(),
            onTitleChange: noop,
            onBodyChange: noop,
            onPriorityChange: noop,
            onProjectChange: noop,
            onSubmit: () => request.submit({ title: "Write" }),
            onRefresh: noop,
            onCancel: noop,
        });
        const title = elements(view).find((element) => element.props["aria-label"] === "Task title")!;
        const onKeyDown = title.props.onKeyDown as (event: unknown) => void;
        let prevented = 0;
        const event = { key: "Enter", nativeEvent: { isComposing: false }, preventDefault: () => { prevented++; } };
        onKeyDown(event);
        onKeyDown(event);
        await flush();
        expect(prevented).toBe(2);
        expect(sent).toBe(1);
        expect(navigation).toEqual(["close", "open:task-123"]);
        let composed = 0;
        submitArcCreateOnEnter({
            key: "Enter",
            nativeEvent: { isComposing: true },
            preventDefault: () => { composed++; },
        } as never, () => { composed++; });
        expect(composed).toBe(0);
    });

    test("@core the views retain drafts, expose the fields and disable duplicate submit", () => {
        const markup = renderToStaticMarkup(<ArcTaskCreateView
            source={source}
            title="Draft title"
            body="Draft body"
            priority={0}
            project={null}
            state={{ phase: "sending", message: null }}
            onTitleChange={noop}
            onBodyChange={noop}
            onPriorityChange={noop}
            onProjectChange={noop}
            onSubmit={noop}
            onRefresh={noop}
            onCancel={noop}
        />);
        expect(markup).toContain('value="Draft title"');
        expect(markup).toContain("Draft body");
        expect(markup).toContain('<label>Priority<select aria-label="Task priority"');
        expect(markup).toContain("No priority");
        expect(markup).toContain("P1");
        expect(markup).toContain("P5");
        expect(markup).toContain('type="submit" class="solid-btn" disabled');
        const project = renderToStaticMarkup(<ArcProjectCreateView
            name="Draft project"
            brief="Draft brief"
            targetDate="2026-12-01"
            state={{ phase: "idle", message: "Name is invalid." }}
            onNameChange={noop}
            onBriefChange={noop}
            onTargetDateChange={noop}
            onSubmit={noop}
            onRefresh={noop}
            onCancel={noop}
        />);
        expect(project).toContain('value="Draft project"');
        expect(project).toContain("Draft brief");
        expect(project).toContain('type="date"');
        expect(project).toContain("Name is invalid.");
    });

    test("@core uncertain results offer refresh but cannot submit again", () => {
        let refreshed: HTMLButtonElement | null = null;
        const actions = ArcCreateActions({
            kind: "task",
            state: { phase: "uncertain", message: "The task may have been created." },
            onRefresh: (button) => { refreshed = button; },
            onCancel: noop,
        });
        const buttons = elements(actions).filter((element) => element.type === "button");
        const refresh = buttons.find((button) => button.props.children === "Refresh")!;
        const submit = buttons.find((button) => button.props.type === "submit")!;
        expect(submit.props.disabled).toBe(true);
        const button = {} as HTMLButtonElement;
        (refresh.props.onClick as (event: { currentTarget: HTMLButtonElement }) => void)({ currentTarget: button });
        expect(refreshed).toBe(button);
    });

    test("@core project success confirms its name and refreshes exactly once", () => {
        const events: string[] = [];
        finishArcProjectCreate(
            "Garden",
            () => events.push("close"),
            (name) => events.push(`confirm:${name}`),
            () => events.push("refresh"),
        );
        expect(events).toEqual(["close", "confirm:Garden", "refresh"]);
        let dismissed = 0;
        const notice = ArcProjectConfirmation({ name: "Garden", onDismiss: () => { dismissed++; } });
        expect(renderToStaticMarkup(notice)).toContain("Project created: Garden.");
        const button = elements(notice).find((element) => element.type === "button")!;
        (button.props.onClick as () => void)();
        expect(dismissed).toBe(1);
    });
});

test("opening task and project forms focuses their first field", async () => {
    const window = new Window({ url: "https://example.test" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries({ window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, MouseEvent: window.MouseEvent, IS_REACT_ACT_ENVIRONMENT: true })) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    try {
        await act(async () => { root.render(<ArcTasksPage rows={{ state: "ready", value: [] }} display={defaultArcDisplay("tasks")} onDisplayChange={noop} onOpenTask={noop} createSource={source} onRefreshTasks={noop} />); });
        await act(async () => { [...container.querySelectorAll("button")].find((item) => item.textContent === "New task")!.click(); });
        expect(window.document.activeElement === container.querySelector('[aria-label="Task title"]')).toBe(true);
        await act(async () => { root.render(<ArcProjectsPage rows={{ state: "ready", value: [] }} display={defaultArcDisplay("projects")} onDisplayChange={noop} createSource={projectSource} onRefreshProjects={noop} />); });
        await act(async () => { [...container.querySelectorAll("button")].find((item) => item.textContent === "New project")!.click(); });
        expect(window.document.activeElement === container.querySelector('[aria-label="Project name"]')).toBe(true);
    } finally {
        await act(async () => { root.unmount(); });
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});

test("project failure and refresh restore focus only when it has not moved", async () => {
    const window = new Window({ url: "https://example.test" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries({ window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, MouseEvent: window.MouseEvent, IS_REACT_ACT_ENVIRONMENT: true })) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    let finish!: (value: { ok: false; code: "conflict" | "transport"; message: string }) => void;
    let finishRefresh!: () => void;
    const source: ArcProjectCreateSource = { createProject: async () => new Promise((resolve) => { finish = resolve; }) };
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const outside = window.document.createElement("button");
    window.document.body.appendChild(outside);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    const button = (label: string) => [...container.querySelectorAll("button")].find((item) => item.textContent === label)!;
    const start = async () => {
        await act(async () => { button("New project").click(); });
        const input = container.querySelector('input[aria-label="Project name"]')!;
        await act(async () => {
            Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, "Voyage");
            input.dispatchEvent(new window.Event("input", { bubbles: true }));
            input.focus();
            input.closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
            input.blur();
        });
        return input;
    };
    try {
        await act(async () => { root.render(<ArcProjectsPage rows={{ state: "ready", value: [] }} display={defaultArcDisplay("projects")} onDisplayChange={noop} createSource={source} onRefreshProjects={noop} onCheckProjects={() => new Promise((resolve) => { finishRefresh = () => resolve("Checked"); })} />); });
        let input = await start();
        await act(async () => { finish({ ok: false, code: "conflict", message: "Record already exists" }); });
        expect(window.document.activeElement === input).toBe(true);
        await act(async () => { button("Cancel").click(); });
        input = await start();
        await act(async () => { outside.focus(); finish({ ok: false, code: "conflict", message: "Record already exists" }); });
        expect(window.document.activeElement === outside).toBe(true);
        await act(async () => { button("Cancel").click(); });
        await start();
        await act(async () => { finish({ ok: false, code: "transport", message: "Lost" }); });
        const refresh = button("Refresh");
        refresh.textContent = "Check again";
        await act(async () => { refresh.focus(); refresh.click(); refresh.blur(); });
        await act(async () => { finishRefresh(); });
        expect(window.document.activeElement === refresh).toBe(true);
        await act(async () => { refresh.click(); });
        await act(async () => { outside.focus(); finishRefresh(); });
        expect(window.document.activeElement === outside).toBe(true);
    } finally {
        await act(async () => { root.unmount(); });
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});

test("project save restores New project unless focus moved", async () => {
    const window = new Window({ url: "https://example.test" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries({ window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, MouseEvent: window.MouseEvent, IS_REACT_ACT_ENVIRONMENT: true })) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    let finish!: (value: { ok: true; result: Project }) => void;
    const source: ArcProjectCreateSource = {
        createProject: async () => new Promise((resolve) => { finish = resolve; }),
    };
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    const button = (label: string) => [...container.querySelectorAll("button")].find((item) => item.textContent === label)!;
    const project = { key: 2, name: "Voyage" } as Project;
    const start = async () => {
        await act(async () => { button("New project").click(); });
        const input = container.querySelector('input[aria-label="Project name"]')!;
        await act(async () => {
            Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, "Voyage");
            input.dispatchEvent(new window.Event("input", { bubbles: true }));
            input.focus();
            input.closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
        });
    };
    try {
        await act(async () => { root.render(<ArcProjectsPage rows={{ state: "ready", value: [] }} display={defaultArcDisplay("projects")} onDisplayChange={() => {}} createSource={source} onRefreshProjects={() => {}} />); });
        await start();
        await act(async () => { finish({ ok: true, result: project }); });
        expect(window.document.activeElement).toBe(button("New project"));
        await start();
        const dismiss = button("Dismiss");
        await act(async () => { dismiss.focus(); });
        await act(async () => { finish({ ok: true, result: project }); });
        expect(window.document.activeElement).toBe(dismiss);
    } finally {
        await act(async () => { root.unmount(); });
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});

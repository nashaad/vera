import { expect, test } from "bun:test";
import { TextAttributes, type TextRenderable } from "@opentui/core";
import { createTestRenderer } from "@opentui/core/testing";

import {
    applyTuiApprovalUpdate,
    approvalRows,
    createTuiApprovalView as createApprovalView,
    renderTuiApproval,
    selectableApprovalKeys,
    tuiApprovalHint,
    type TuiApprovalSession,
} from "../../clients/tui/approval.ts";
import {
    activeTuiKeymap,
    installTuiKeymap,
    tuiBindingId,
} from "../../clients/tui/keymap.ts";
import type {
    ToolApprovalUiRequestUpdate,
} from "../../src/engine/protocol.ts";

function createTuiApprovalView(
    renderer: Parameters<typeof createApprovalView>[0],
    clock?: () => number,
): ReturnType<typeof createApprovalView> {
    let time = 0;
    return createApprovalView(renderer, clock ?? (() => time += 500));
}

const ask: TuiApprovalSession = {
    mode: "ask",
    modes: ["readonly", "ask", "auto"],
};

const request: ToolApprovalUiRequestUpdate = {
    type: "ui_request",
    requestId: "request-1",
    request: {
        type: "tool_approval",
        toolCall: {
            id: "call-1",
            name: "bash",
            input: { command: "curl https://example.com" },
        },
        reason: "This command may access the network.",
        warning: "",
        permissionGrants: [{
            kind: "command",
            when: { tool: "bash", executable: "curl" },
            scope: "session",
            lifetime: "session",
        }],
    },
    seq: 1,
};

test.each([
    { name: "145x60 link-skills", width: 145, height: 60, command: "link-skills", changes: {}, session: ask },
    { name: "100x20 link-skills", width: 100, height: 20, command: "link-skills", changes: {}, session: ask },
    { name: "80x18 warning", width: 80, height: 18, command: "printf crow", changes: { warning: "This is outside the repo folder." }, session: ask },
    { name: "80x12 wrapped with reason", width: 80, height: 12, command: `printf '${"sail ".repeat(120)}'`, changes: { reason: "This command may need permission." }, session: ask },
    { name: "80x8 no grant", width: 80, height: 8, command: "printf crow", changes: { permissionGrants: undefined }, session: ask },
    { name: "80x6 restricted", width: 80, height: 6, command: "link-skills", changes: { restrictedChoices: true as const }, session: ask },
    { name: "80x8 subagent", width: 80, height: 8, command: "printf crow", changes: { sourceAgentId: "scout", sourceTask: "Check the chart" }, session: ask },
    { name: "100x20 auto mode", width: 100, height: 20, command: "link-skills", changes: {}, session: { mode: "auto", modes: ask.modes } },
])("@core offered approval choices are visible: $name", async ({ name, width, height, command, changes, session }) => {
    const setup = await createTestRenderer({ width, height });
    const view = createTuiApprovalView(setup.renderer);
    setup.renderer.root.add(view.box);
    view.box.visible = true;
    const base = requestWithCommand(command, name);
    const update: ToolApprovalUiRequestUpdate = {
        ...base,
        request: {
            ...base.request,
            reason: "Permission mode ask requires ask: bash:unknown (ask.default).",
            ...changes,
        },
    };

    try {
        view.update(update, session);
        await setup.flush();
        expectVisibleApprovalRows(setup.captureCharFrame(), update, session, view.actions.width, name);
    } finally {
        setup.renderer.destroy();
    }
});

test("TUI approval shows the exact command and the ask answers in order", () => {
    expect(renderTuiApproval(request, ask)).toBe([
        "Run curl?",
        "This command may access the network.",
        "",
        "$ curl https://example.com",
        "",
        "1 Allow once",
        "2 Allow for this chat",
        "3 Always allow",
        "4 Allow, and switch to Approve for me",
        "5 Don't allow",
    ].join("\n"));
});

test("TUI approval renders delete and outside-write warnings", async () => {
    const setup = await createTestRenderer({ width: 100, height: 20 });
    const view = createTuiApprovalView(setup.renderer);
    setup.renderer.root.add(view.box);
    view.box.visible = true;
    try {
        for (const { command, warning } of [
            { command: "rm old.txt", warning: "Deleted files don't go to the Trash." },
            { command: "touch /outside/new.txt", warning: "This is outside the repo folder." },
        ]) {
            const update: ToolApprovalUiRequestUpdate = {
                ...request,
                requestId: command,
                request: {
                    ...request.request,
                    reason: "",
                    warning,
                    permissionGrants: undefined,
                    toolCall: { ...request.request.toolCall, input: { command } },
                },
            };
            expect(renderTuiApproval(update, ask)).toContain(warning);
            view.update(update, ask);
            await setup.flush();
            expect(setup.captureCharFrame()).toContain(warning);
        }
    } finally {
        setup.renderer.destroy();
    }
});

test("TUI approval without a known mode leaves out the switch and leaves no gap", () => {
    expect(renderTuiApproval(request)).toBe([
        "Run curl?",
        "This command may access the network.",
        "",
        "$ curl https://example.com",
        "",
        "1 Allow once",
        "2 Allow for this chat",
        "3 Always allow",
        "4 Don't allow",
    ].join("\n"));
});

test("child approvals identify their agent and task, and take only one-call answers", () => {
    const childRequest: ToolApprovalUiRequestUpdate = {
        ...request,
        request: {
            ...request.request,
            sourceAgentId: "12345678-aaaa-bbbb-cccc-123456789abc",
            sourceTask: "Run the focused tests",
            reason:
                "Permission mode ask requires ask: bash:unknown (ask.default).",
        },
    };

    expect(renderTuiApproval(childRequest, ask)).toContain(
        "Requested by agent 12345678\nTask: Run the focused tests",
    );
    // A reason that only restates the header is dropped, the mode expression
    // with it.
    expect(renderTuiApproval(childRequest, ask)).not.toContain("Permission mode");
    expect(renderTuiApproval(childRequest, ask)).not.toContain("ask.default");
    expect(renderTuiApproval(childRequest, ask)).not.toContain("Allow for this chat");
    expect(renderTuiApproval(childRequest, ask)).not.toContain("Always allow");
    expect(renderTuiApproval(childRequest, ask)).not.toContain("switch to Approve");
    expect(tuiApprovalHint(childRequest)).toBe(
        "approval required · Esc deny · Ctrl+C stop",
    );
    expect(tuiApprovalHint(request)).toBe(
        "approval required · Tab tell Vera · Esc deny · Ctrl+C stop",
    );
    expect(selectableApprovalKeys(childRequest, ask)).toEqual(["1", "2"]);
});

test("a restricted approval offers this time, no, and the typed answer", () => {
    const restricted: ToolApprovalUiRequestUpdate = {
        ...request,
        request: { ...request.request, restrictedChoices: true },
    };

    expect(selectableApprovalKeys(restricted, ask)).toEqual(["1", "2"]);
    expect(tuiApprovalHint(restricted)).toBe(
        "approval required · Tab tell Vera · Esc deny · Ctrl+C stop",
    );
    expect(renderTuiApproval(restricted, ask)).toContain("1 Allow once");
    expect(renderTuiApproval(restricted, ask)).not.toContain("for this chat");
    expect(renderTuiApproval(restricted, ask)).not.toContain("always allow");
    expect(renderTuiApproval(restricted, ask)).not.toContain("switch to Approve");
});

test("without a grant the first answer is this time and the switch still shows", () => {
    const noGrants: ToolApprovalUiRequestUpdate = {
        ...request,
        request: { ...request.request, permissionGrants: undefined },
    };
    expect(renderTuiApproval(noGrants, ask)).toBe([
        "Run this command?",
        "This command may access the network.",
        "",
        "$ curl https://example.com",
        "",
        "1 Allow once",
        "2 Allow, and switch to Approve for me",
        "3 Don't allow",
    ].join("\n"));
    expect(selectableApprovalKeys(noGrants, ask)).toEqual(["1", "2", "3"]);
});

test("@core approval ignores enter and escape until 400 ms after opening", async () => {
    const setup = await createTestRenderer({ width: 80, height: 18 });
    let now = 0;
    const view = createTuiApprovalView(setup.renderer, () => now);
    try {
        for (const name of ["return", "enter", "escape"]) {
            now += 1000;
            const update = { ...request, requestId: `${name}-${now}` };
            view.update(update, ask);
            const opened = now;
            now = opened + 399;
            expect(view.handleKey(update, { name })).toEqual({ handled: true });
            now = opened + 401;
            expect(view.handleKey(update, { name }).response).toBeDefined();
        }

        now += 1000;
        const digit = { ...request, requestId: `digit-${now}` };
        view.update(digit, ask);
        now += 399;
        expect(view.handleKey(digit, { name: "1" }).response).toBeDefined();
    } finally {
        setup.renderer.destroy();
    }
});

test("TUI approval answers map to the rows in order", async () => {
    const setup = await createTestRenderer({
        width: 80,
        height: 18,
        kittyKeyboard: true,
    });
    const view = createTuiApprovalView(setup.renderer);
    setup.renderer.root.add(view.box);
    view.box.visible = true;
    view.update(request, ask);
    const answer = (name: string) => view.handleKey(request, { name });

    try {
        expect(answer("1").response?.response).toEqual({ type: "tool_approval", decision: "allow_once" });
        expect(answer("2").response?.response).toEqual({ type: "tool_approval", decision: "allow_similar" });
        expect(answer("3").response?.response).toEqual({ type: "tool_approval", decision: "allow_always" });
        expect(answer("4")).toEqual({
            handled: true,
            response: {
                type: "ui_response",
                requestId: "request-1",
                response: { type: "tool_approval", decision: "allow_once" },
            },
            switchToAuto: true,
        });
        expect(answer("5").response?.response).toEqual({
            type: "tool_approval",
            decision: "deny",
        });
        expect(answer("6")).toEqual({ handled: false });
        expect(answer("a")).toEqual({ handled: false });
        expect(answer("escape").response?.response).toEqual({
            type: "tool_approval",
            decision: "deny",
        });
        expect(view.handleKey(request, { name: "1", ctrl: true }))
            .toEqual({ handled: false });
    } finally {
        setup.renderer.destroy();
    }
});

test("arrow selection walks every offered answer and stops at the edges", async () => {
    const setup = await createTestRenderer({
        width: 80,
        height: 18,
        kittyKeyboard: true,
    });
    const view = createTuiApprovalView(setup.renderer);
    setup.renderer.root.add(view.box);
    view.box.visible = true;
    view.update(request, ask);

    try {
        expect(view.handleKey(request, { name: "up" })).toEqual({ handled: true });
        expect(view.handleKey(request, { name: "return" }).response?.response)
            .toEqual({ type: "tool_approval", decision: "allow_once" });
        for (const _ of [1, 2, 3]) view.handleKey(request, { name: "down" });
        expect(view.handleKey(request, { name: "return" }).response?.response)
            .toEqual({ type: "tool_approval", decision: "allow_once" });
        expect(view.handleKey(request, { name: "down" }).handled).toBe(true);
        expect(view.handleKey(request, { name: "return" }).response?.response)
            .toEqual({ type: "tool_approval", decision: "deny" });
        expect(view.handleKey(request, { name: "down" }).handled).toBe(true);
        expect(view.handleKey(request, { name: "return" }).response?.response)
            .toEqual({ type: "tool_approval", decision: "deny" });
        view.handleKey(request, { name: "left" });
        expect(view.handleKey(request, { name: "return" }).response?.response)
            .toEqual({ type: "tool_approval", decision: "allow_once" });
    } finally {
        setup.renderer.destroy();
    }
});

test("every offered row is bright; none is dimmed", async () => {
    const setup = await createTestRenderer({ width: 80, height: 18 });
    const view = createTuiApprovalView(setup.renderer);
    setup.renderer.root.add(view.box);
    view.box.visible = true;
    const attributes = () => (view.actions.getChildren()[0]!.getChildren() as TextRenderable[])
        .map((row) => row.attributes);

    try {
        view.update(request, ask);
        expect(attributes()).toEqual([
            TextAttributes.BOLD,
            TextAttributes.NONE,
            TextAttributes.NONE,
            TextAttributes.NONE,
            TextAttributes.NONE,
        ]);
    } finally {
        setup.renderer.destroy();
    }
});

test("Tab opens the typed answer and Escape returns to the list", async () => {
    const setup = await createTestRenderer({
        width: 80,
        height: 18,
        kittyKeyboard: true,
    });
    const view = createTuiApprovalView(setup.renderer);
    setup.renderer.root.add(view.box);
    view.box.visible = true;
    view.update(request, ask);

    try {
        expect(view.handleKey(request, { name: "tab" })).toEqual({ handled: true });
        expect(setup.renderer.currentFocusedRenderable?.id)
            .toBe("approval-notes");
        expect(view.handleKey(request, { name: "tab" })).toEqual({ handled: true });
        expect(setup.renderer.currentFocusedRenderable).toBe(view.details);
        expect(view.handleKey(request, { name: "tab" })).toEqual({ handled: true });
        expect(view.handleKey(request, { name: "escape" })).toEqual({ handled: true });
        expect(setup.renderer.currentFocusedRenderable).toBe(view.details);
        // A subagent's call has no typed answer, so Tab stays on the list.
        const child: ToolApprovalUiRequestUpdate = {
            ...request,
            request: { ...request.request, sourceAgentId: "agent-1" },
        };
        view.update(child, ask);
        view.handleKey(child, { name: "tab" });
        expect(setup.renderer.currentFocusedRenderable).toBe(view.details);
    } finally {
        setup.renderer.destroy();
    }
});

test("modified approval chords pass through to their global owners", async () => {
    const setup = await createTestRenderer({ width: 100, height: 22, kittyKeyboard: true });
    const view = createTuiApprovalView(setup.renderer);
    setup.renderer.root.add(view.box);
    view.box.visible = true;
    view.update(longRequest(), ask);
    view.focus();

    try {
        const cases = [
            { key: { name: "tab", shift: true }, owner: "dials.open" },
            { key: { name: "tab", ctrl: true }, owner: undefined },
            { key: { name: "r", ctrl: true, option: true }, owner: undefined },
        ];
        for (const { key, owner } of cases) {
            expect(tuiBindingId("global", key)).toBe(owner);
            expect(view.handleKey(longRequest(), key)).toEqual({ handled: false });
            expect(setup.renderer.currentFocusedRenderable).toBe(view.details);
        }
        expect(view.handleKey(longRequest(), { name: "tab" })).toEqual({ handled: true });
        for (const { key } of cases) {
            expect(view.handleKey(longRequest(), key)).toEqual({ handled: false });
            expect(setup.renderer.currentFocusedRenderable?.id).toBe("approval-notes");
        }
    } finally {
        setup.renderer.destroy();
    }
});

test("approval follows installed binding changes", async () => {
    const original = activeTuiKeymap();
    const setup = await createTestRenderer({ width: 100, height: 22, kittyKeyboard: true });
    const view = createTuiApprovalView(setup.renderer);
    setup.renderer.root.add(view.box);
    view.box.visible = true;
    view.update(longRequest(), ask);
    view.focus();

    try {
        installTuiKeymap(original.map((binding) => {
            if (binding.id === "approval_notes") return { ...binding, keys: ["ctrl+j"] };
            if (binding.id === "expand_call") return { ...binding, keys: ["ctrl+k"] };
            return binding;
        }));
        const multiline = requestWithCommand(
            Array.from({ length: 25 }, (_, index) => `echo crow-${index}`).join("\n"),
            "multiline-request",
        );
        expect(renderTuiApproval(multiline, ask)).toContain("Ctrl+K expand");
        expect(tuiApprovalHint(multiline)).toContain("Ctrl+J tell Vera");
        expect(view.handleKey(longRequest(), { name: "tab" })).toEqual({ handled: false });
        expect(view.handleKey(longRequest(), { name: "j", ctrl: true })).toEqual({ handled: true });
        expect(setup.renderer.currentFocusedRenderable?.id).toBe("approval-notes");
        expect(view.handleKey(longRequest(), { name: "r", ctrl: true })).toEqual({ handled: false });
        expect(view.handleKey(longRequest(), { name: "k", ctrl: true })).toEqual({ handled: true });
        await setup.flush();
        expect(setup.captureCharFrame()).toContain("Ctrl+K collapse");
        expect(view.handleKey(longRequest(), { name: "j", ctrl: true })).toEqual({ handled: true });
        expect(setup.renderer.currentFocusedRenderable).toBe(view.details);
        await setup.flush();
        expect(setup.captureCharFrame()).toContain("Ctrl+J to tell Vera what to do instead");
    } finally {
        installTuiKeymap(original);
        setup.renderer.destroy();
    }
});

test("TUI approval closes only for its matching request ID", () => {
    expect(applyTuiApprovalUpdate(undefined, request)).toBe(request);
    expect(applyTuiApprovalUpdate(request, {
        type: "ui_request_closed",
        requestId: "another-request",
        seq: 2,
    })).toBe(request);
    expect(applyTuiApprovalUpdate(request, {
        type: "ui_request_closed",
        requestId: "request-1",
        seq: 3,
    })).toBeUndefined();
});

test("TUI approval pins its actions in short and narrow terminals", async () => {
    const setup = await createTestRenderer({
        width: 80,
        height: 18,
        kittyKeyboard: true,
    });
    const view = createTuiApprovalView(setup.renderer);
    setup.renderer.root.add(view.box);
    view.box.visible = true;
    const update = longRequest();
    view.update(update, ask);
    view.focus();

    try {
        await setup.flush();
        let frame = setup.captureCharFrame();
        expectVisibleApprovalRows(frame, update, ask, view.actions.width, "80x18 before resize");
        expect(frame).toContain("Run grep?");
        expect(frame).toContain("$ grep");
        const lines = frame.split("\n");
        const headerLine = lines.find((line) => line.includes("Run grep?"));
        const commandLine = lines.find((line) => line.includes("$ grep"));
        expect(headerLine?.indexOf("Run"))
            .toBe(commandLine?.indexOf("$"));
        expect(frame).toContain("1 Allow once");
        expect(frame).toContain("2 Allow for this chat");
        expect(frame).toContain("3 Always allow");
        expect(frame).toContain("Tab to tell Vera what to do instead · Esc to deny");
        expect(view.box.bottom).toBe(0);
        expect(view.box.width).toBe(80);
        expect(view.box.left).toBe(0);
        expect(frame.split("\n")[view.box.screenY + view.box.height - 1])
            .toBe(`┃${" ".repeat(79)}`);
        expect(view.bar.screenY).toBe(view.box.screenY);
        expect(view.bar.height).toBe(view.box.height);
        expect(setup.renderer.currentFocusedRenderable).toBe(view.details);
        expect(view.box.zIndex).toBe(20);
        expect(view.actions.screenY).toBeLessThan(18);

        setup.resize(42, 12);
        // Geometry is re-read on update, so the resize goes through one.
        view.update(update, ask);
        await setup.flush();
        frame = setup.captureCharFrame();
        expectVisibleApprovalRows(frame, update, ask, view.actions.width, "42x12 after resize");
        expect(view.box.bottom).toBe(0);
        expect(view.box.width).toBe(42);
        expect(view.box.left).toBe(0);
        expect(frame).toContain("Run grep?");
        expect(frame).toContain("$ grep");
        expect(frame).toContain("1 Allow once");
        expect(frame).toContain("2 Allow for this chat");
        expect(frame.split("\n")[view.box.screenY + view.box.height - 1])
            .toBe(`┃${" ".repeat(41)}`);
        expect(view.actions.screenY).toBeLessThan(12);
        expect(view.details.scrollHeight).toBeGreaterThan(view.details.height);

        const actionsY = view.actions.screenY;
        setup.mockInput.pressKey("\x1b[6~");
        await setup.flush();
        expect(view.details.scrollTop).toBeGreaterThan(0);
        expect(view.actions.screenY).toBe(actionsY);
        expectVisibleApprovalRows(setup.captureCharFrame(), update, ask, view.actions.width, "42x12 after scroll");

        setup.resize(30, 8);
        view.update(requestWithCommand("pwd", "short-terminal"), ask);
        await setup.flush();
        frame = setup.captureCharFrame();
        expect(view.box.left).toBe(0);
        expect(frame).toContain("1 Allow once");
        expect(frame).toContain("2 Allow for this chat");
        // Answer rows win over the footer when the terminal is this short.
        expect(frame).not.toContain("Tab to tell");
        expect(view.bar.visible).toBe(false);

        setup.resize(24, 6);
        view.update(requestWithCommand("pwd", "very-short-terminal"), ask);
        await setup.flush();
        frame = setup.captureCharFrame();
        expect(frame).not.toContain("Run pwd?");
        expect(frame).toContain("1 Allow once");
        expect(frame).toContain("2 Allow for");
        expect(frame).toContain("3 Always allow");
        expect(frame).toContain("4 Allow, and switch");
        expect(frame).toContain("5 Don't allow");
    } finally {
        setup.renderer.destroy();
    }
});

test("the always allow row stays concise and the body does not repeat it", async () => {
    const path = "/private/var/folders/qs/72rgxnlj6djf0j_rwhx0l60m0000gn/T/vera/";
    const longScope: ToolApprovalUiRequestUpdate = {
        ...request,
        requestId: "long-scope",
        request: {
            ...request.request,
            toolCall: {
                id: "call-2",
                name: "write",
                input: { path: `${path}todo.md`, content: "# Internal todo\n" },
            },
            permissionGrants: [{
                kind: "action",
                when: { verb: "write", path: `${path}todo.md` },
                scope: "session",
                lifetime: "session",
            }],
        },
    };
    const setup = await createTestRenderer({
        width: 100,
        height: 20,
        kittyKeyboard: true,
    });
    const view = createTuiApprovalView(setup.renderer);
    setup.renderer.root.add(view.box);
    view.box.visible = true;

    try {
        view.update(longScope, ask);
        await setup.flush();
        const frame = setup.captureCharFrame();
        expect(frame).toContain("3 Always allow");
        expect(frame).not.toContain("remember:");
    } finally {
        setup.renderer.destroy();
    }
});

test("TUI approval grows with content before details begin scrolling", async () => {
    const setup = await createTestRenderer({
        width: 80,
        height: 22,
        kittyKeyboard: true,
    });
    const view = createTuiApprovalView(setup.renderer);
    setup.renderer.root.add(view.box);
    view.box.visible = true;

    try {
        view.update(requestWithCommand("pwd", "short-request"), ask);
        await setup.flush();
        const shortHeight = view.box.height;
        expect(view.box.screenY + shortHeight).toBe(22);
        expect(view.details.scrollHeight).toBe(view.details.height);

        view.update(requestWithCommand(
            `grep ${"prompt.assembly|".repeat(8)}`,
            "medium-request",
        ), ask);
        await setup.flush();
        const mediumHeight = view.box.height;
        expect(mediumHeight).toBeGreaterThan(shortHeight);
        expect(view.details.scrollHeight).toBe(view.details.height);

        view.update(requestWithCommand(
            `grep ${"prompt.assembly|".repeat(100)}`,
            "overflow-request",
        ), ask);
        await setup.flush();
        expect(view.box.height).toBeGreaterThan(mediumHeight);
        expect(view.box.height).toBeLessThanOrEqual(20);
        expect(view.box.screenY + view.box.height).toBe(22);
        expect(view.details.scrollHeight).toBeGreaterThan(view.details.height);
        expect(setup.captureCharFrame()).toContain("1 Allow once");
    } finally {
        setup.renderer.destroy();
    }
});

function expectVisibleApprovalRows(
    frame: string,
    update: ToolApprovalUiRequestUpdate,
    session: TuiApprovalSession,
    width: number,
    context: string,
): void {
    expect(width).toBeGreaterThan(1);
    const lines = frame.split("\n");
    let previous = -1;
    for (const row of approvalRows(update, session)) {
        const text = `${row.key} ${row.answer.label}`.slice(0, width - 1);
        const line = lines.findIndex((value) => value.includes(text));
        if (line <= previous) {
            throw new Error(`${context}: expected visible, ordered row ${JSON.stringify(text)}\n${frame}`);
        }
        previous = line;
    }
}

function longRequest(): ToolApprovalUiRequestUpdate {
    return requestWithCommand(
        `grep -rli -i "${"prompt.assembly|".repeat(20)}" /a/very/long/project/path --include="*.md"`,
        "long-request",
    );
}

function requestWithCommand(
    command: string,
    requestId: string,
): ToolApprovalUiRequestUpdate {
    return {
        ...request,
        requestId,
        request: {
            ...request.request,
            toolCall: {
                ...request.request.toolCall,
                input: { command },
            },
            permissionGrants: [{
                kind: "command",
                when: { tool: "bash", executable: command.split(/\s+/, 1)[0] },
                scope: "session",
                lifetime: "session",
            }],
        },
    };
}

import type { PooledModel } from "../../src/model/catalog-view.ts";
import { overrideRows } from "../../src/engine/override-rows.ts";
import { expect, test } from "bun:test";
import { createTestRenderer } from "@opentui/core/testing";
import { parseColor, TextareaRenderable, type StyledText } from "@opentui/core";

import { tuiKeyHint } from "../../clients/tui/keymap.ts";
import { applyTuiTheme, TUI_ACCENT } from "../../clients/tui/state.ts";
import {
    assignmentFacts,
    assignmentNote,
    assignmentRunsFact,
    assignmentStatusWord,
    formatSessionDate,
} from "../../clients/tui/settings-picker-types.ts";
import { VERA_TUI_THEME } from "../../clients/tui/theme.ts";
import { resolveTuiTheme } from "../../clients/tui/theme-catalog.ts";

import {
    focusedPickerSection,
    pickerSections,
} from "../../clients/tui/picker-sections.ts";
import {
    handleTuiSettingsPickerKey,
    handleTuiSettingsPickerScroll,
    startTuiConfigurePicker,
    startTuiSettingsMenu,
    startTuiAnimationPicker,
    startTuiLiveReasoningRowsPicker,
    startTuiContextLimitPicker,
    startTuiOverridesMenu,
    startTuiOverrideValuePicker,
    startTuiSettingsPicker,
    switchedModelTab,
    tuiModelActionOptions,
    startTuiProviderPicker,
    TUI_DECLARE_PROVIDER_VALUE,
    TUI_REFRESH_PROVIDERS_VALUE,
    startTuiReasoningPicker,
    startTuiSessionPicker,
    startTuiCreateLeavePicker,
    startTuiExtensionPicker,
    createTuiSettingsPickerView,
    updateTuiSettingsPickerSearch,
    tuiProviderGroup,
    mergeTuiModelPickerSettings,
    moveTuiSettingsPickerPointer,
    syncTuiModelPicker,
    pickerFooter,
    tuiPickerAfterSelection,
    tuiPickerViewportRows,
    withTuiPickerParent,
    type TuiAnySettingsPickerState,
    type TuiSettingsPickerOption,
    type TuiSettingsPickerState,
    startTuiReviewerMenu,
    startTuiReviewerPicker,
    REVIEWER_CLEAR_VALUE,
    handleTuiProviderFormKey,
    handleTuiProviderFormPaste,
    createTuiProviderFormView,
    startTuiProviderForm,
    tuiProviderFormFields,
    tuiProviderFormRows,
    type TuiProviderFormState,
    startTuiCatalogRefreshScopePicker,
    startTuiPoolVerifyScopePicker,
    MODEL_ASSIGNMENT_BROWSE_VALUE,
    MODEL_ASSIGNMENT_SELF_VALUE,
    startTuiModelAssignmentPicker,
    tuiModelAssignmentOptions,
    CONTEXT_LIMIT_VALUE,
} from "../../clients/tui/settings-picker.ts";
import {
    MODEL_ARROW_HINT,
    pickerIsSearchable,
} from "../../clients/tui/settings-picker-model.ts";
import { catalogRefreshSweepProviders } from "../../clients/tui/main/settings-picker-transition.ts";

// Most capable first, matching `CatalogModel.levels` ordering: the level
// pane renders whatever order it is given, and `inferReasoningSelection`'s
// "top level" fallback is the first entry, so the fixture order is load
// bearing for the pre-highlight tests below.
const REASONING_LEVELS = [
    { id: "max", label: "Max", description: "maximum available reasoning" },
    { id: "high", label: "High", description: "deeper reasoning" },
    { id: "medium", label: "Medium", description: "balanced reasoning" },
    { id: "low", label: "Low", description: "light reasoning" },
] as const;

// The pickers render as renderable rows, so their look is asserted against a
// captured frame rather than a string projection of the same state.
async function pickerFrame(
    state: TuiAnySettingsPickerState,
    width = 100,
    height = 40,
    tip?: string,
): Promise<string> {
    const setup = await createTestRenderer({ width, height });
    const view = createTuiSettingsPickerView(setup.renderer);
    view.tip = tip;
    setup.renderer.root.add(view.surface);
    view.surface.visible = true;
    view.update(state);
    try {
        await setup.flush();
        return setup.captureCharFrame();
    } finally {
        setup.renderer.destroy();
    }
}

// The text of the one row painted on the accent fill.
async function pickerSelection(
    state: TuiAnySettingsPickerState,
    width: number,
    height: number,
): Promise<string> {
    const setup = await createTestRenderer({ width, height });
    const view = createTuiSettingsPickerView(setup.renderer);
    setup.renderer.root.add(view.surface);
    view.surface.visible = true;
    view.update(state);
    try {
        await setup.flush();
        const accent = parseColor(TUI_ACCENT);
        const lit = setup.captureSpans().lines.filter((line) =>
            line.spans.some((span) => span.text.trim().length > 0 && span.bg.equals(accent)));
        expect(lit).toHaveLength(1);
        return lit[0]!.spans.map((span) => span.text).join("");
    } finally {
        setup.renderer.destroy();
    }
}

test("pickers centre their cards while the session browser stays at the top", async () => {
    const setup = await createTestRenderer({ width: 100, height: 40 });
    try {
        const view = createTuiSettingsPickerView(setup.renderer);
        setup.renderer.root.add(view.surface);
        view.surface.visible = true;
        for (const state of [startTuiProviderPicker([]), startTuiSettingsPicker("model", undefined, undefined, "auto", availableModels, "default")]) {
            view.update(state);
            await setup.renderOnce();
            const above = view.box.screenY;
            const below = setup.renderer.height - above - view.box.height;
            expect(above).toBeGreaterThan(1);
            expect(Math.abs(above - below)).toBeLessThanOrEqual(1);
        }
        view.update(startTuiSessionPicker([], undefined, false));
        await setup.renderOnce();
        expect(view.box.screenY).toBe(0);
    } finally { setup.renderer.destroy(); }
});

test("session picker labels an imported conversation with its source", async () => {
    const state = startTuiSessionPicker([{
        id: "33333333-imported",
        workspace: "/work/alpha",
        session_path: "/sessions/imported.jsonl",
        kind: "interactive",
        status: "idle",
        live: false,
        title: "Port the parser",
        has_user_content: true,
        updated_at: "2026-07-20T20:00:00.000Z",
        imported_from: {
            tool: "codex",
            source_session_id: "src",
            source_started_at: "2026-07-19T10:00:00.000Z",
            message_count: 6,
            last_message_id: "m6",
        },
    }], undefined, false, new Date("2026-07-20T21:00:00.000Z"));

    expect(await pickerFrame(state)).toContain("Port the parser [imported · Codex]");
});

test("session picker marks a subagent with sub: before its title", async () => {
    const state = startTuiSessionPicker([{
        id: "44444444-parent",
        workspace: "/work/alpha",
        session_path: "/sessions/parent.jsonl",
        kind: "interactive",
        status: "idle",
        live: false,
        title: "Chart the reef",
        has_user_content: true,
        updated_at: "2026-07-20T20:00:00.000Z",
    }, {
        id: "55555555-child",
        workspace: "/work/alpha",
        session_path: "/sessions/child.jsonl",
        kind: "background",
        status: "idle",
        live: false,
        title: "Sound the shallows",
        has_user_content: true,
        parent_id: "44444444-parent",
        updated_at: "2026-07-20T20:30:00.000Z",
    }], undefined, false, new Date("2026-07-20T21:00:00.000Z"));

    const frame = await pickerFrame(state);
    expect(frame).toContain("sub: Sound the shallows");
    expect(frame).not.toContain("sub: Chart the reef");
});

test("session picker filters titled durable conversations and selects an agent", async () => {
    const state = startTuiSessionPicker([
        {
            id: "11111111-first-session",
            workspace: "/work/alpha",
            session_path: "/sessions/first.jsonl",
            kind: "interactive",
            status: "idle",
            live: false,
            title: "Fix the deployment race",
            updated_at: "2026-07-20T20:00:00.000Z",
        },
        {
            id: "22222222-background",
            workspace: "/work/beta",
            session_path: "/sessions/background.jsonl",
            kind: "background",
            status: "completed",
            live: false,
        },
    ], undefined, false, new Date("2026-07-20T21:00:00.000Z"));

    const frame = await pickerFrame(state);
    expect(frame).toContain("Fix the deployment race");
    expect(frame).toContain("1h ago");
    expect(frame).toContain("alpha");
    expect(frame).not.toContain("22222222");
    // Enter asks how to leave the conversation on screen before switching.
    const leave = handleTuiSettingsPickerKey(state, { name: "enter" }).state;
    expect(leave?.kind).toBe("session_leave");
    expect(leave?.options.map((option) => option.label))
        .toEqual(["Stop & switch", "Switch, keep running"]);
    expect(pickerFooter(leave!)).toBe("1/2 switch · ↑↓ choose · ⏎ switch · esc back");
    for (const [width, height] of [[80, 24], [120, 36]] as const) {
        const confirmation = await pickerFrame(leave!, width, height);
        expect(confirmation).toContain("1. Stop & switch");
        expect(confirmation).toContain("2. Switch, keep running");
        expect(confirmation).toContain("1/2 switch · ↑↓ choose · ⏎ switch · esc back");
    }
    expect(handleTuiSettingsPickerKey(leave!, { name: "escape" }).state)
        .toBe(state);
    expect(handleTuiSettingsPickerKey(leave!, { name: "up" }).state?.selectedIndex)
        .toBe(0);
    expect(handleTuiSettingsPickerKey(leave!, { name: "enter" }).selection)
        .toEqual({
            kind: "session",
            sessionPath: "/sessions/first.jsonl",
            // The id rides along so the caller can recognise the row for the
            // session already on screen and close instead of re-attaching.
            sessionId: "11111111-first-session",
            sourceDisposition: "stop",
        });
    const keep = handleTuiSettingsPickerKey(leave!, { name: "down" }).state!;
    expect(handleTuiSettingsPickerKey(keep, { name: "down" }).state?.selectedIndex)
        .toBe(1);
    expect(handleTuiSettingsPickerKey(keep, { name: "enter" }).selection)
        .toEqual({
            kind: "session",
            sessionPath: "/sessions/first.jsonl",
            sessionId: "11111111-first-session",
            sourceDisposition: "keep_running",
        });
    expect(handleTuiSettingsPickerKey(state, { name: "tab" }))
        .toEqual({ state, handled: true });
    expect(handleTuiSettingsPickerKey(
        state,
        { name: "delete" },
    ).trashCandidate).toEqual({
        sessionId: "11111111-first-session",
        label: "Fix the deployment race",
    });

    expect(handleTuiSettingsPickerKey(
        state,
        { name: "r", ctrl: true },
    ).renameCandidate).toEqual({
        sessionId: "11111111-first-session",
        label: "Fix the deployment race",
        value: "Fix the deployment race",
    });
    expect(frame).toContain("Ctrl+R rename");
    expect(frame).toContain("⏎ switch");
    expect(frame).not.toContain("tab");

    const searched = updateTuiSettingsPickerSearch(
        state,
        "11111111-first-session",
    ).state!;
    expect(searched.options.filter((option) => option.section === undefined))
        .toHaveLength(1);
});

test("new conversation asks close or keep running", async () => {
    const state = startTuiCreateLeavePicker();
    expect(state.title).toBe("New conversation");
    expect(state.options.map((option) => option.label))
        .toEqual(["Close this conversation", "Keep running"]);
    expect(pickerFooter(state)).toBe("1/2 start · ↑↓ choose · ⏎ start · esc back");
    const frame = await pickerFrame(state);
    expect(frame).toContain("1. Close this conversation");
    expect(frame).toContain("2. Keep running");
    expect(handleTuiSettingsPickerKey(state, { name: "escape" }).handled)
        .toBe(true);
    expect(handleTuiSettingsPickerKey(state, { name: "escape" }).state)
        .toBeUndefined();
    expect(handleTuiSettingsPickerKey(state, { name: "enter" }).selection)
        .toEqual({
            kind: "session_create_leave",
            sourceDisposition: "stop",
        });
    const keep = handleTuiSettingsPickerKey(state, { name: "down" }).state!;
    expect(handleTuiSettingsPickerKey(keep, { name: "enter" }).selection)
        .toEqual({
            kind: "session_create_leave",
            sourceDisposition: "keep_running",
        });
    const armed = startTuiCreateLeavePicker(true);
    expect(handleTuiSettingsPickerKey(armed, { name: "enter" }).selection)
        .toBeUndefined();
    expect(handleTuiSettingsPickerKey(
        handleTuiSettingsPickerKey(armed, { name: "enter" }).state!,
        { name: "enter" },
    ).selection).toEqual({
        kind: "session_create_leave",
        sourceDisposition: "stop",
    });
});

test("session search accepts spaces between words", () => {
    const start = startTuiSessionPicker([{
        id: "11111111-first-session",
        workspace: "/work/alpha",
        session_path: "/sessions/first.jsonl",
        kind: "interactive",
        status: "idle",
        live: false,
        title: "Turn planning",
    }]);
    const state = updateTuiSettingsPickerSearch(start, "turn p").state!;
    expect(state.query).toBe("turn p");
    expect(state.options.filter((option) => option.section === undefined))
        .toHaveLength(1);
});

test("space on a conversation row opens a preview, escape closes it", async () => {
    const start = startTuiSessionPicker([{
        id: "11111111-first-session",
        workspace: "/work/alpha",
        session_path: "/sessions/first.jsonl",
        kind: "interactive",
        status: "idle",
        live: false,
        title: "whats 2 + 2",
    }]);
    expect(pickerFooter(start)).toContain("space preview");
    const opened = handleTuiSettingsPickerKey(start, { name: "space" });
    expect(opened.state?.kind).toBe("session_preview");
    expect(opened.previewSession).toEqual({ path: "/sessions/first.jsonl" });
    expect(opened.state?.title).toBe("whats 2 + 2");
    expect(opened.state?.parent).toBe(start);
    expect(handleTuiSettingsPickerKey(opened.state!, { name: "escape" }).state)
        .toBe(start);

    const loaded = {
        ...opened.state!,
        loading: false,
        previewLines: ["You", "whats 2 + 2", "", "Vera", "4"],
    };
    const frame = await pickerFrame(loaded);
    expect(frame).toContain("whats 2 + 2");
    expect(frame).toContain("4");
    expect(frame).toContain("You");
    expect(frame).toContain("Vera");
    expect(frame).toContain("esc back");
    expect(frame).not.toContain("Search");
    expect(handleTuiSettingsPickerKey(loaded, { name: "escape" }).state)
        .toBe(start);
    const leave = handleTuiSettingsPickerKey(loaded, { name: "enter" });
    expect(leave.state?.kind).toBe("session_leave");
    expect(leave.state?.parent).toBe(start);
});

test("space types in Resume search once a query is started", async () => {
    const start = startTuiSessionPicker([{
        id: "11111111-first-session",
        workspace: "/work/alpha",
        session_path: "/sessions/first.jsonl",
        kind: "interactive",
        status: "idle",
        live: false,
        title: "Turn planning",
    }]);
    const setup = await createTestRenderer({ width: 100, height: 40 });
    const view = createTuiSettingsPickerView(setup.renderer);
    setup.renderer.root.add(view.surface);
    view.surface.visible = true;
    view.update(start);
    try {
        expect(view.handleEditorKey(start, { name: "space", sequence: " " }).handled)
            .toBe(false);
        const typed = updateTuiSettingsPickerSearch(start, "turn").state!;
        view.update(typed);
        expect(
            view.handleEditorKey(typed, { name: "space", sequence: " " }).state
                ?.query,
        ).toBe("turn ");
    } finally {
        setup.renderer.destroy();
    }
});

test("space on a group heading does not open a preview", () => {
    const start = startTuiSessionPicker([{
        id: "11111111-first-session",
        workspace: "/work/alpha",
        session_path: "/sessions/first.jsonl",
        kind: "interactive",
        status: "idle",
        live: false,
        title: "Turn planning",
    }]);
    const heading = start.options.findIndex((option) =>
        option.section !== undefined
    );
    expect(heading).toBeGreaterThanOrEqual(0);
    const next = handleTuiSettingsPickerKey(
        { ...start, selectedIndex: heading },
        { name: "space" },
    );
    expect(next.state?.kind).toBe("session");
    expect(next.previewSession).toBeUndefined();
});

test("space on a row without a session id stays on the list", () => {
    const start = startTuiSessionPicker([{
        id: "11111111-first-session",
        workspace: "/work/alpha",
        session_path: "/sessions/first.jsonl",
        kind: "interactive",
        status: "idle",
        live: false,
        title: "Turn planning",
    }]);
    const row = start.options.findIndex((option) =>
        option.section === undefined
    );
    expect(row).toBeGreaterThanOrEqual(0);
    const next = handleTuiSettingsPickerKey({
        ...start,
        selectedIndex: row,
        options: start.options.map((option, index) =>
            index === row ? { ...option, sessionId: undefined } : option
        ),
    }, { name: "space" });
    expect(next.handled).toBe(true);
    expect(next.state?.kind).toBe("session");
    expect(next.state?.selectedIndex).toBe(row);
    expect(next.previewSession).toBeUndefined();
});


test("a child picker can include an untitled hosted agent", async () => {
    const state = startTuiSessionPicker([{
        id: "frosty-frost:9f3a:UAT-tester",
        workspace: "/work/alpha",
        session_path: "/sessions/child.jsonl",
        kind: "background",
        status: "working",
        live: true,
        parent_id: "parent",
    }], "parent", false, new Date(), true);

    const frame = await pickerFrame(state);
    expect(frame).toContain("frosty-f");
    expect(frame).not.toContain("frosty-frost:9f3a:UAT-tester");
    const leave = handleTuiSettingsPickerKey(state, { name: "enter" }).state!;
    expect(handleTuiSettingsPickerKey(leave, { name: "enter" }).selection)
        .toEqual({
            kind: "session",
            sessionPath: "/sessions/child.jsonl",
            sessionId: "frosty-frost:9f3a:UAT-tester",
            sourceDisposition: "stop",
        });
});

test("a child picker Enter keeps the source running", async () => {
    const state = startTuiSessionPicker(
        [{
            id: "frosty-frost:9f3a:UAT-tester",
            workspace: "/work/alpha",
            session_path: "/sessions/child.jsonl",
            kind: "background",
            status: "working",
            live: true,
            parent_id: "parent",
        }],
        "parent",
        false,
        new Date(),
        true,
        [],
        "keep_running",
    );

    expect(handleTuiSettingsPickerKey(state, { name: "enter" }).selection)
        .toEqual({
            kind: "session",
            sessionPath: "/sessions/child.jsonl",
            sessionId: "frosty-frost:9f3a:UAT-tester",
            sourceDisposition: "keep_running",
        });
    const frame = await pickerFrame(state);
    expect(frame).toContain("⏎ switch");
    expect(frame).not.toContain("stop & switch");
    expect(frame).not.toContain("keep running");
});

test("opened from home, Enter just opens the conversation", async () => {
    const state = startTuiSessionPicker(
        [{
            id: "frosty-frost:9f3a:UAT-tester",
            workspace: "/work/alpha",
            session_path: "/sessions/one.jsonl",
            kind: "interactive",
            status: "idle",
            live: false,
            title: "a conversation",
        }],
        undefined,
        false,
        new Date(),
        false,
        [],
        "stop",
        true,
    );

    const frame = await pickerFrame(state);
    expect(frame).toContain("⏎ open");
    expect(frame).not.toContain("stop & switch");
    expect(frame).not.toContain("keep running");
});

test("session picker threads an async subagent under its parent", async () => {
    const state = startTuiSessionPicker([
        {
            id: "parent",
            workspace: "/work/vera",
            session_path: "/sessions/parent.jsonl",
            kind: "interactive",
            status: "idle",
            live: true,
            title: "Coordinate parser work",
            updated_at: "2026-07-20T20:00:00.000Z",
        },
        {
            id: "child",
            workspace: "/work/vera",
            session_path: "/sessions/child.jsonl",
            kind: "background",
            status: "working",
            live: true,
            title: "Audit both parsers",
            updated_at: "2026-07-20T20:01:00.000Z",
            parent_id: "parent",
        },
    ], "parent", false, new Date("2026-07-20T20:02:00.000Z"));

    expect(state.options.map((option) => option.sessionId))
        .toEqual([undefined, "parent", "child"]);
    expect(state.options[1]).toMatchObject({
        activity: "open",
        group: "IDLE",
        current: true,
    });
    expect(state.options[2]).toMatchObject({
        activity: "working",
        group: "IDLE",
        depth: 1,
        sessionWorking: true,
    });
    const frame = await pickerFrame(state);
    expect(frame).toContain("Coordinate parser work");
    expect(frame).toContain("Audit both parsers");
});

test("session picker excludes the current and unavailable conversations", async () => {
    const state = startTuiSessionPicker([
        session("current", "idle"),
        session("failed", "failed"),
        session("closed", "closed"),
    ], "current");

    expect(await pickerFrame(state)).toContain("No conversations found");
    expect(handleTuiSettingsPickerKey(state, { name: "enter" }).selection)
        .toBeUndefined();
    expect(await pickerFrame(startTuiSessionPicker([], undefined, true)))
        .toContain("Loading conversations…");
});

test("session picker hides empty chats and shows only meaningful live state", async () => {
    const state = startTuiSessionPicker([
        {
            ...session("empty", "idle"),
            updated_at: "2026-07-20T20:00:00.000Z",
        },
        {
            ...session("working", "working"),
            title: "Investigate the host",
            updated_at: "2026-07-20T20:00:00.000Z",
        },
    ], undefined, false, new Date("2026-07-20T21:00:00.000Z"));

    const rendered = await pickerFrame(state);
    expect(rendered).not.toContain("empty");
    expect(rendered).toContain("Investigate the host");
    expect(rendered).toContain("ACTIVE");
    expect(rendered).not.toContain("working");
    expect(rendered).toContain("ACTIVE");
    expect(rendered).toContain("alpha");
});

test("an open session says so where a stopped one says how long ago", async () => {
    const state = startTuiSessionPicker([
        {
            ...session("open", "idle"),
            live: true,
            title: "Being read right now",
            updated_at: "2026-07-20T18:00:00.000Z",
        },
        {
            ...session("stopped", "idle"),
            title: "Left alone since yesterday",
            updated_at: "2026-07-20T18:00:00.000Z",
        },
    ], undefined, false, new Date("2026-07-20T21:00:00.000Z"));

    const rows = (await pickerFrame(state)).split("\n");
    const rowFor = (title: string): string =>
        rows.find((line) => line.includes(title)) ?? "";
    // Same timestamp on both rows, so the difference on screen is liveness
    // and nothing else.
    expect(rowFor("Being read right now")).toContain("open");
    expect(rowFor("Left alone since yesterday")).toContain("3h");
});

test("session picker puts live work above parked history", async () => {
    const state = startTuiSessionPicker([
        {
            ...session("old", "idle"),
            title: "Parked last week",
            updated_at: "2026-07-19T20:00:00.000Z",
        },
        {
            ...session("live", "idle"),
            live: true,
            title: "Still resident",
            updated_at: "2026-07-18T20:00:00.000Z",
        },
        {
            ...session("busy", "working"),
            live: true,
            title: "Counting",
            updated_at: "2026-07-17T20:00:00.000Z",
        },
    ], undefined, false, new Date("2026-07-20T21:00:00.000Z"));

    expect(state.options.filter((option) => option.section === undefined)
        .map((option) => option.label))
        .toEqual(["Counting", "Still resident", "Parked last week"]);
    const frame = await pickerFrame(state);
    expect(frame.indexOf("ACTIVE")).toBeLessThan(frame.indexOf("IDLE"));
    expect(frame.indexOf("IDLE")).toBeLessThan(frame.indexOf("RECENT"));
    expect(frame.indexOf("Still resident")).toBeLessThan(frame.indexOf("Parked last week"));
});

test("session sections have no fold caret and a blank line between them", async () => {
    const state = startTuiSessionPicker([
        { ...session("old", "idle"), title: "Parked last week", updated_at: "2026-07-19T20:00:00.000Z" },
        { ...session("live", "idle"), live: true, title: "Still resident", updated_at: "2026-07-18T20:00:00.000Z" },
        { ...session("busy", "working"), live: true, title: "Counting", updated_at: "2026-07-17T20:00:00.000Z" },
    ], undefined, false, new Date("2026-07-20T21:00:00.000Z"));

    const rows = (await pickerFrame(state)).split("\n");
    const at = (text: string): number => rows.findIndex((line) => line.includes(text));
    expect(rows.join("\n")).not.toContain("▼");
    expect(at("IDLE") - at("Counting")).toBe(2);
    expect(rows[at("IDLE") - 1]?.trim()).toBe("");
    expect(at("RECENT") - at("Still resident")).toBe(2);
    expect(at("Counting") - at("ACTIVE")).toBe(1);
});

test("the resume list opens with the live-session switching tip above search", async () => {
    const rows = (await pickerFrame(startTuiSessionPicker([session("busy", "working")]))).split("\n");
    const tip = rows.findIndex((line) => line.includes("Ctrl+Shift+← / Ctrl+Shift+→ switches live sessions"));
    expect(tip).toBeGreaterThan(0);
    expect(tip).toBeLessThan(rows.findIndex((line) => line.includes("Search")));
});

test("session size and date keep fixed columns at the right edge", async () => {
    const state = startTuiSessionPicker([
        { ...session("small", "idle"), title: "Small one", size_bytes: 891, updated_at: "2026-07-19T20:00:00.000Z" },
        { ...session("large", "idle"), title: "Large one", size_bytes: 735_000, updated_at: "2026-07-02T20:00:00.000Z" },
    ], undefined, false, new Date("2026-07-20T21:00:00.000Z"));

    const rows = (await pickerFrame(state)).split("\n");
    const small = rows.find((line) => line.includes("Small one")) ?? "";
    const large = rows.find((line) => line.includes("Large one")) ?? "";
    expect(small.trimEnd().endsWith(" 891B")).toBe(true);
    expect(large.trimEnd().endsWith(" 735K")).toBe(true);
    expect(small.trimEnd().length).toBe(large.trimEnd().length);
    expect(small.indexOf("Jul 19")).toBe(large.indexOf("Jul  2"));
});

test("a session date is month and day this year, the year otherwise", () => {
    const now = new Date(2026, 8, 21, 12);
    expect(formatSessionDate(new Date(2026, 8, 3, 12).toISOString(), now)).toBe("Sep  3");
    expect(formatSessionDate(new Date(2025, 11, 30, 12).toISOString(), now)).toBe("2025");
    expect(formatSessionDate(undefined, now)).toBe("");
});

test("the two visible panes form a shared group without implying ancestry", async () => {
    const state = startTuiSessionPicker([
        {
            ...session("main", "idle"),
            live: true,
            title: "Main conversation",
            updated_at: "2026-07-20T20:00:00.000Z",
        },
        {
            ...session("unrelated", "idle"),
            title: "Unrelated conversation",
            updated_at: "2026-07-20T19:30:00.000Z",
        },
        {
            ...session("attached", "idle"),
            live: true,
            title: "Attached conversation",
            updated_at: "2026-07-20T19:00:00.000Z",
        },
    ], "main", false, new Date("2026-07-20T21:00:00.000Z"), false, [[
        "main",
        "attached",
    ]]);

    const rows = (await pickerFrame(state)).split("\n");
    const main = rows.find((row) => row.includes("Main conversation")) ?? "";
    const attached = rows.find((row) =>
        row.includes("Attached conversation")
    ) ?? "";
    const unrelated = rows.find((row) =>
        row.includes("Unrelated conversation")
    ) ?? "";
    expect(main).toContain("┌ open");
    expect(attached).toContain("└ open");
    expect(unrelated).not.toMatch(/[┌└]/);
    expect(state.options.filter((option) => option.section === undefined)
        .map((option) => option.sessionId)).toEqual([
        "main",
        "attached",
        "unrelated",
    ]);
});

test("session rows stay on one line at 80 columns", async () => {
    const setup = await createTestRenderer({ width: 80, height: 24 });
    const view = createTuiSettingsPickerView(setup.renderer);
    setup.renderer.root.add(view.surface);
    view.surface.visible = true;
    view.update(startTuiSessionPicker([{
        id: "long-session",
        workspace: "/work/a-very-long-workspace-name",
        session_path: "/sessions/long.jsonl",
        kind: "interactive",
        status: "idle",
        live: false,
        title: "This is a deliberately long first prompt title that must fit",
        updated_at: "2026-07-20T20:00:00.000Z",
    }], undefined, false, new Date("2026-07-20T21:00:00.000Z")));

    try {
        await setup.flush();
        const row = setup.captureCharFrame().split("\n").find(
            (line) => line.includes("This is a deliberately long"),
        );
        // The title runs from the time column to the workspace column rather
        // than stopping at a fixed measure well short of the terminal edge.
        expect(row).toContain("1h ago");
        expect(row).toContain("a-very-long-w…");
        expect(row).toContain("Jul 20");
        expect(row).toContain("deliberately long first");
        expect(row?.length).toBe(80);
    } finally {
        setup.renderer.destroy();
    }
});

test("session titles reach the picker whole", () => {
    const state = startTuiSessionPicker([{
        id: "unicode",
        workspace: "/work/vera",
        session_path: "/sessions/unicode.jsonl",
        kind: "interactive",
        status: "idle",
        live: false,
        title: `${"a".repeat(28)}😀tail`,
        updated_at: "2026-07-20T20:00:00.000Z",
    }]);

    // Titles are no longer cut to a fixed measure: the row clips at whatever
    // the terminal actually has, so the option keeps the whole title.
    expect(state.options.find((option) => option.section === undefined)?.label)
        .toBe(`${"a".repeat(28)}😀tail`);
    expect(state.options.find((option) => option.section === undefined)?.label)
        .not.toContain("�");
});

test("session columns are bounded in cells, not characters", () => {
    const state = startTuiSessionPicker([{
        id: "wide",
        // Fourteen characters, twenty-eight terminal cells. The workspace
        // column does not shrink, so measuring it in characters would push the
        // row past the terminal edge.
        workspace: `/work/${"界".repeat(14)}`,
        session_path: "/sessions/wide.jsonl",
        kind: "interactive",
        status: "idle",
        live: false,
        title: "x".repeat(400),
        updated_at: "2026-07-20T20:00:00.000Z",
    }]);

    const option = state.options.find((row) => row.section === undefined)!;
    expect(Bun.stringWidth(option.workspace ?? "")).toBeLessThanOrEqual(14);
    expect([...option.label]).toHaveLength(200);
    expect(option.label.endsWith("…")).toBe(true);
});

test("session forks hang under the session they came from", async () => {
    const base = {
        workspace: "/work/vera",
        kind: "interactive" as const,
        status: "idle" as const,
        live: false,
    };
    const state = startTuiSessionPicker([
        {
            ...base,
            id: "parent",
            session_path: "/sessions/parent.jsonl",
            title: "lets talk about cooking",
            updated_at: "2026-07-20T19:00:00.000Z",
        },
        {
            ...base,
            id: "child",
            session_path: "/sessions/child.jsonl",
            title: "cooking, but vegetarian",
            updated_at: "2026-07-20T20:30:00.000Z",
            forked_from: "parent",
        },
        {
            ...base,
            id: "orphan",
            session_path: "/sessions/orphan.jsonl",
            title: "forked from a trashed session",
            updated_at: "2026-07-20T20:45:00.000Z",
            forked_from: "gone",
        },
    ], undefined, false, new Date("2026-07-20T21:00:00.000Z"));

    // The fork moves next to its parent even though it is the more recent of
    // the two; a fork of a session that is not listed stays where it sorted.
    expect(state.options.filter((option) => option.section === undefined)
        .map((option) => option.sessionId))
        .toEqual(["orphan", "parent", "child"]);
    expect(state.options[3]?.depth).toBe(1);
    expect(state.options[1]?.depth).toBeUndefined();

    const frame = await pickerFrame(state);
    const rows = frame.split("\n");
    const child = rows.find((row) => row.includes("but vegetarian"));
    const orphan = rows.find((row) => row.includes("a trashed session"));
    expect(child).toContain("└");
    expect(orphan).not.toContain("└");
    // The fork's title starts right of its parent's, which is the indent.
    const parent = rows.find((row) => row.includes("talk about cooking"))!;
    expect(child!.indexOf("cooking, but"))
        .toBeGreaterThan(parent.indexOf("lets talk"));
});

test("a fork loses its thread when search hides the parent", async () => {
    const base = {
        workspace: "/work/vera",
        kind: "interactive" as const,
        status: "idle" as const,
        live: false,
        updated_at: "2026-07-20T20:00:00.000Z",
    };
    const start = startTuiSessionPicker([
        {
            ...base,
            id: "parent",
            session_path: "/sessions/parent.jsonl",
            title: "cooking",
        },
        {
            ...base,
            id: "child",
            session_path: "/sessions/child.jsonl",
            title: "cheese omelette",
            forked_from: "parent",
        },
        {
            ...base,
            id: "unrelated",
            session_path: "/sessions/unrelated.jsonl",
            title: "cheese shopping",
        },
    ]);

    const state = updateTuiSettingsPickerSearch(start, "cheese").state!;
    expect(state.options.filter((option) => option.section === undefined)
        .map((option) => option.sessionId))
        .toEqual(["child", "unrelated"]);
    // Without the parent on screen the fork is its own row, not something
    // hanging off whichever match search happened to leave above it.
    const matchingRows = (await pickerFrame(state)).split("\n").filter((line) => line.includes("cheese"));
    expect(matchingRows.join("\n")).not.toContain("└");
});

test("a cycle in reported parentage still lists every session", () => {
    const base = {
        workspace: "/work/vera",
        kind: "interactive" as const,
        status: "idle" as const,
        live: false,
        updated_at: "2026-07-20T20:00:00.000Z",
    };
    const state = startTuiSessionPicker([
        {
            ...base,
            id: "a",
            session_path: "/sessions/a.jsonl",
            title: "first",
            forked_from: "b",
        },
        {
            ...base,
            id: "b",
            session_path: "/sessions/b.jsonl",
            title: "second",
            forked_from: "a",
        },
    ]);

    expect(state.options.filter((option) => option.section === undefined)
        .map((option) => option.sessionId).toSorted())
        .toEqual(["a", "b"]);
});

test("a long fork chain threads without exhausting the stack", () => {
    const state = startTuiSessionPicker(
        Array.from({ length: 40_000 }, (_value, index) => ({
            workspace: "/work/vera",
            kind: "interactive" as const,
            status: "idle" as const,
            live: false,
            updated_at: "2026-07-20T20:00:00.000Z",
            id: `s${index}`,
            session_path: `/sessions/s${index}.jsonl`,
            title: `session ${index}`,
            ...(index === 0 ? {} : { forked_from: `s${index - 1}` }),
        })),
    );

    expect(state.options.filter((option) => option.section === undefined))
        .toHaveLength(40_000);
    expect(state.options[1]?.sessionId).toBe("s0");
    expect(state.options[2]?.depth).toBe(1);
    expect(state.options.at(-1)?.depth).toBe(39_999);
});

test("a duplicated session id keeps both rows on the list", () => {
    const base = {
        workspace: "/work/vera",
        kind: "interactive" as const,
        status: "idle" as const,
        live: false,
        updated_at: "2026-07-20T20:00:00.000Z",
        title: "same id",
    };
    const state = startTuiSessionPicker([
        { ...base, id: "dup", session_path: "/sessions/one.jsonl" },
        { ...base, id: "dup", session_path: "/sessions/two.jsonl" },
        {
            ...base,
            id: "child",
            session_path: "/sessions/child.jsonl",
            forked_from: "dup",
        },
    ]);

    // A host reporting one id twice is a host bug, but dropping a session over
    // it would hide work the user can still open.
    expect(state.options.map((option) => option.value)).toContain(
        "/sessions/one.jsonl",
    );
    expect(state.options.map((option) => option.value)).toContain(
        "/sessions/two.jsonl",
    );
    expect(state.options.filter((option) => option.section === undefined))
        .toHaveLength(3);
});

function session(
    id: string,
    status: "idle" | "working" | "failed" | "closed",
) {
    return {
        id,
        workspace: "/work/alpha",
        session_path: `/sessions/${id}.jsonl`,
        kind: "interactive" as const,
        status,
        live: status === "working",
    };
}

const availableModels = [
    {
        provider: "openrouter",
        model: "moonshotai/kimi-k3",
        label: "Kimi K3",
        description: "primary long-context model",
        refreshable: true,
    },
    {
        provider: "openrouter",
        model: "z-ai/glm-5.2",
        label: "Z-AI: GLM-5.2",
        description: "fast fallback model",
        refreshable: true,
    },
] as const;

test("model picker keeps the current model selected", async () => {
    const state = startTuiSettingsPicker(
        "model",
        "z-ai/glm-5.2",
        "high",
        "auto",
        availableModels,
        "default",
        "openrouter",
    );

    expect(state.options[state.selectedIndex]).toMatchObject({
        provider: "openrouter",
        model: "z-ai/glm-5.2",
    });
    const frame = await pickerFrame(state);
    expect(frame).toContain("Select model");
    // The provider is a group heading above its models, and the persisted
    // choice carries the current-dot. The dot hangs in the card's padding, so
    // the label starts on the same column as every other line in the card.
    expect(frame).toMatch(/openrouter\s+\n/);
    expect(frame).toMatch(/●\s+GLM-5\.2/);
    expect(frame).not.toContain("Recent");
});

test("ctrl+r on a model row asks that provider for its list again", () => {
    const state = startTuiSettingsPicker(
        "model",
        "z-ai/glm-5.2",
        "high",
        "auto",
        availableModels,
        "default",
        "openrouter",
    );

    expect(handleTuiSettingsPickerKey(state, { name: "r", ctrl: true }))
        .toMatchObject({ handled: true, refreshCatalog: "openrouter" });

    // A provider whose list Vera reads off disk rather than fetching has
    // nothing to ask for, so the key is swallowed instead of acted on.
    const row = state.options[state.selectedIndex] as TuiSettingsPickerOption;
    const onCodex = {
        ...state,
        options: [{ ...row, provider: "openai-codex", refreshable: false }],
        selectedIndex: 0,
    };
    const refused = handleTuiSettingsPickerKey(onCodex, {
        name: "r",
        ctrl: true,
    });
    expect(refused.handled).toBe(true);
    expect(refused.refreshCatalog).toBeUndefined();

    const ollama = {
        ...state,
        options: [{ ...row, provider: "ollama" }],
        selectedIndex: 0,
    };
    expect(handleTuiSettingsPickerKey(ollama, {
        name: "r",
        ctrl: true,
    })).toMatchObject({ handled: true, refreshCatalog: "ollama" });

    const omlx = {
        ...state,
        options: [{ ...row, provider: "omlx" }],
        selectedIndex: 0,
    };
    expect(handleTuiSettingsPickerKey(omlx, {
        name: "r",
        ctrl: true,
    })).toMatchObject({ handled: true, refreshCatalog: "omlx" });

    const declared = {
        ...state,
        options: [{ ...row, provider: "gateway", refreshable: true }],
        selectedIndex: 0,
    };
    expect(handleTuiSettingsPickerKey(declared, {
        name: "r",
        ctrl: true,
    })).toMatchObject({ handled: true, refreshCatalog: "gateway" });
});

test("model picker filters its choices as the user types", async () => {
    const state = startTuiSettingsPicker(
        "model",
        "moonshotai/kimi-k3",
        "max",
        "auto",
        availableModels,
        "default",
        "openrouter",
    );
    const second = updateTuiSettingsPickerSearch(state, "gl");

    expect(second.state?.query).toBe("gl");
    expect(modelRows(second.state!).map((option) => option.model)).toEqual([
        "z-ai/glm-5.2",
    ]);
    // A search result is still in provider order, so it keeps the headings
    // rather than repeating the provider on each row.
    const frame = await pickerFrame(second.state ?? state);
    expect(frame).toContain("gl");
    expect(frame).toMatch(/▼ openrouter/);
    expect(frame).toMatch(/GLM-5\.2/);
});

test("settings search edits at the native caret", async () => {
    const setup = await createTestRenderer({ width: 80, height: 24 });
    const view = createTuiSettingsPickerView(setup.renderer);
    let state = startTuiSettingsPicker(
        "model",
        "moonshotai/kimi-k3",
        "max",
        "auto",
        availableModels,
        "default",
        "openrouter",
    );
    view.update(state);
    try {
        for (const name of ["g", "m", "left", "l"]) {
            state = view.handleEditorKey(state, {
                name,
                ...(name.length === 1 ? { sequence: name } : {}),
            }).state ?? state;
            view.update(state);
        }
        expect(state.query).toBe("glm");
        expect(state.queryCursor).toBe(2);
        expect(modelRows(state).map((option) => option.model)).toEqual([
            "z-ai/glm-5.2",
        ]);
    } finally {
        setup.renderer.destroy();
    }
});

test("settings paste filters once at the caret", async () => {
    const state = startTuiSettingsPicker(
        "model",
        "moonshotai/kimi-k3",
        "max",
        "auto",
        availableModels,
        "default",
        "openrouter",
    );
    const setup = await createTestRenderer({ width: 80, height: 24 });
    const view = createTuiSettingsPickerView(setup.renderer);
    view.update(state);
    try {
        const transition = view.handleEditorPaste(state, "glm");
        expect(transition.state?.query).toBe("glm");
        expect(modelRows(transition.state!).map((option) => option.model)).toEqual([
            "z-ai/glm-5.2",
        ]);
    } finally {
        setup.renderer.destroy();
    }
});

test("model picker distinguishes the same model id across providers", async () => {
    const models = [
        ...availableModels,
        {
            provider: "ollama",
            model: "moonshotai/kimi-k3",
            label: "Kimi K3 local",
            description: "local model",
        },
    ] as const;
    const state = startTuiSettingsPicker(
        "model",
        "moonshotai/kimi-k3",
        "off",
        "auto",
        models,
        "default",
        "ollama",
    );

    expect(state.options[state.selectedIndex]).toMatchObject({
        provider: "ollama",
        model: "moonshotai/kimi-k3",
    });
    expect(new Set(state.options.map((option) => option.value)).size)
        .toBe(state.options.length);
    expect(handleTuiSettingsPickerKey(state, { name: "enter" }).selection)
        .toEqual({
            kind: "model",
            provider: "ollama",
            model: "moonshotai/kimi-k3",
        });
    const rendered = await pickerFrame(state);
    // The running model's own section is the one that opens; the rest are
    // headings with their counts.
    expect(rendered).toMatch(/ollama\s+\n/);
    expect(rendered).toContain("openrouter (2)");
});

test("every settings picker filters as the user types", async () => {
    const reasoning = startTuiReasoningPicker(REASONING_LEVELS, undefined, "high");
    const filteredReasoning = updateTuiSettingsPickerSearch(reasoning, "m");
    expect(filteredReasoning.state?.options.map((option) => option.value))
        .toEqual(["max", "medium"]);

    const permissions = startTuiSettingsPicker(
        "permissions",
        "z-ai/glm-5.2",
        "high",
        "auto",
    );
    const filteredPermissions = updateTuiSettingsPickerSearch(
        permissions,
        "full",
    ).state!;
    expect(filteredPermissions.options.map((option) => option.value))
        .toEqual(["full_access"]);
    expect(await pickerFrame(filteredPermissions)).toContain("full");
});

test("digits quick-select on the short panes and stay search input elsewhere", async () => {
    const settings = startTuiSettingsMenu("settings");
    const settingsFrame = await pickerFrame(settings);
    expect(settingsFrame).toContain("Model");
    expect(settingsFrame).not.toContain("1. Model");
    expect(handleTuiSettingsPickerKey(settings, { name: "2" }).selection)
        .toEqual({ kind: "menu", target: "reasoning" });

    const reasoning = startTuiReasoningPicker(REASONING_LEVELS, undefined, "high");
    expect(await pickerFrame(reasoning)).toContain("2. High");
    expect(handleTuiSettingsPickerKey(reasoning, { name: "3" }).selection)
        .toEqual({ kind: "reasoning", reasoningEffort: "medium" });
    // A digit past the list swallows rather than searches: there is no row 9,
    // and "9" is not a level name being typed.
    expect(handleTuiSettingsPickerKey(reasoning, { name: "9" }))
        .toMatchObject({ handled: true });

    // Once a query filters the list, digits are search input again and the
    // numbers leave the rows.
    const filtered = updateTuiSettingsPickerSearch(reasoning, "m");
    expect(await pickerFrame(filtered.state!)).not.toContain("1. Max");
    expect(handleTuiSettingsPickerKey(filtered.state!, { name: "1" })
        .selection).toBeUndefined();

    // Model names carry digits, so the model pane keeps them for search.
    const model = startTuiSettingsPicker(
        "model",
        "z-ai/glm-5.2",
        "high",
        "auto",
        [{
            provider: "openrouter",
            model: "z-ai/glm-5.2",
            label: "GLM 5.2",
            description: "",
        }],
    );
    const typed = updateTuiSettingsPickerSearch(model, "5");
    expect(typed.selection).toBeUndefined();
    expect(typed.state?.query).toBe("5");
});

test("Kimi reasoning picker renders exactly the model's own levels", () => {
    const reasoning = startTuiReasoningPicker(
        [{ id: "max", label: "Max", description: "maximum available reasoning" }],
        undefined,
        "low",
    );
    const selected = handleTuiSettingsPickerKey(reasoning, { name: "enter" });
    expect(selected.selection).toEqual({
        kind: "reasoning",
        reasoningEffort: "max",
    });
    expect(reasoning.options.map((option) => option.value)).toEqual(["max"]);
});

test("GLM reasoning picker renders exactly the model's own levels", () => {
    const reasoning = startTuiReasoningPicker(
        [{ id: "max", label: "Max", description: "maximum available reasoning" }],
        undefined,
        "off",
    );

    expect(reasoning.options.map((option) => option.value)).toEqual(["max"]);
    expect(handleTuiSettingsPickerKey(reasoning, { name: "enter" }).selection)
        .toEqual({ kind: "reasoning", reasoningEffort: "max" });
});

test("settings picker selects permissions with arrows", () => {
    const permissions = startTuiSettingsPicker(
        "permissions",
        "moonshotai/kimi-k3",
        "max",
        "auto",
    );
    const fullAccess = handleTuiSettingsPickerKey(
        permissions,
        { name: "down" },
    );
    expect(handleTuiSettingsPickerKey(
        fullAccess.state ?? permissions,
        { name: "enter" },
    ).selection).toEqual({
        kind: "permissions",
        mode: "full_access",
    });
});

test("permissions picker includes configured mode names", () => {
    const permissions = startTuiSettingsPicker(
        "permissions",
        "moonshotai/kimi-k3",
        "max",
        "unattended",
        undefined,
        undefined,
        undefined,
        ["ask", "auto", "full_access", "readonly", "unattended"],
    );

    expect(permissions.options.map((option) => option.value)).toEqual([
        "ask",
        "auto",
        "full_access",
        "readonly",
        "unattended",
    ]);
    expect(permissions.options.at(-2)).toMatchObject({
        label: "Readonly",
        description: "allow reads and deny changes",
    });
    expect(permissions.options.at(-1)).toMatchObject({
        label: "unattended",
        description: "custom permission mode",
    });
});

test("escape closes the settings picker", () => {
    const state = startTuiReasoningPicker(REASONING_LEVELS, undefined, "max");

    expect(handleTuiSettingsPickerKey(state, { name: "escape" })).toEqual({
        handled: true,
    });
});

test("configure picker lists concrete files by scope without search", async () => {
    const files = [{
        label: "Home config",
        path: "/home/nash/.vera/profiles/dev/config.json",
        displayPath: "~/.vera/profiles/dev/config.json",
        scope: "Home",
        createIfMissing: true,
    }, {
        label: "TUI preferences",
        path: "/home/nash/.vera/profiles/dev/tui.json",
        displayPath: "~/.vera/profiles/dev/tui.json",
        scope: "Home",
        createIfMissing: false,
    }, {
        label: "Repo config",
        path: "/work/vera/.vera/config.json",
        displayPath: ".vera/config.json",
        scope: "Repo",
        createIfMissing: false,
    }] as const;
    const picker = startTuiConfigurePicker(files);

    expect(picker.options.map((option) => [
        option.label,
        option.description,
        option.group,
    ])).toEqual([
        ["Home config", "~/.vera/profiles/dev/config.json", "Home"],
        ["TUI preferences", "~/.vera/profiles/dev/tui.json", "Home"],
        ["Repo config", ".vera/config.json", "Repo"],
    ]);
    expect(pickerFooter(picker)).toBe("↑↓ move · ⏎ edit · esc close");

    const typed = handleTuiSettingsPickerKey(picker, { name: "x" });
    expect(typed.handled).toBe(true);
    expect(typed.state?.query).toBe("");

    const frame = await pickerFrame(picker);
    expect(frame).toContain("Choose a configuration file to edit");
    expect(frame).toContain(
        "These files are the daily Vera home.",
    );
    expect(frame).toContain("Home");
    expect(frame).toContain("Repo");
    expect(frame).not.toContain("Search");

    const moved = handleTuiSettingsPickerKey(picker, { name: "down" });
    expect(handleTuiSettingsPickerKey(
        moved.state ?? picker,
        { name: "enter" },
    ).selection).toEqual({ kind: "configure", file: files[1] });
    expect(handleTuiSettingsPickerKey(picker, { name: "escape" })).toEqual({
        handled: true,
    });
});

test("one-section lists without groups consume left and right", () => {
    const rows = [
        { value: "one", label: "One", description: "" },
        { value: "two", label: "Two", description: "" },
    ];
    const screens: TuiSettingsPickerState[] = [
        { kind: "model_defaults", title: "Assign model defaults", query: "", selectedIndex: 1, allOptions: rows, options: rows },
        { kind: "model_menu", title: "More", query: "", selectedIndex: 1, allOptions: rows, options: rows },
        { kind: "pool_verify_scope", title: "Verify favorites", query: "", selectedIndex: 1, allOptions: rows, options: rows, verificationTargets: [] },
    ];
    for (const screen of screens) {
        for (const name of ["left", "right"]) {
            const transition = handleTuiSettingsPickerKey(screen, { name });
            expect([screen.title, name, transition.handled]).toEqual([screen.title, name, true]);
            expect([screen.title, transition.state?.selectedIndex]).toEqual([screen.title, 1]);
        }
    }
});

test("searchable pickers consume Tab and Shift+Tab without moving", () => {
    const screens: TuiSettingsPickerState[] = [
        startTuiSettingsPicker("theme", undefined, undefined, undefined),
        startTuiSettingsPicker("permissions", undefined, undefined, "auto"),
        startTuiReasoningPicker(REASONING_LEVELS, undefined, "high"),
        startTuiProviderPicker([]),
        startTuiSessionPicker([], undefined, false),
        startTuiConfigurePicker([]),
    ];
    for (const screen of screens) {
        for (const key of [{ name: "tab" }, { name: "tab", shift: true }, { name: "backtab" }]) {
            const transition = handleTuiSettingsPickerKey(screen, key);
            expect([screen.kind, key, transition.handled]).toEqual([screen.kind, key, true]);
            expect(transition.state).toBe(screen);
        }
    }
});

test("escape inside a chained level pane steps back to the model pane instead of closing", () => {
    const modelPane = startTuiSettingsPicker(
        "model",
        "moonshotai/kimi-k3",
        "max",
        "auto",
        availableModels,
        "default",
        "openrouter",
    );
    const levelPane = startTuiReasoningPicker(REASONING_LEVELS, undefined, "max", {
        provider: "openrouter",
        model: "z-ai/glm-5.2",
        modelPaneState: modelPane,
    });

    const back = handleTuiSettingsPickerKey(levelPane, { name: "escape" });
    expect(back.handled).toBe(true);
    expect(back.state).toBe(modelPane);
});

test("enter on a chained level pane folds the level into the model selection", () => {
    const modelPane = startTuiSettingsPicker(
        "model",
        "moonshotai/kimi-k3",
        "max",
        "auto",
        availableModels,
        "default",
        "openrouter",
    );
    const levelPane = startTuiReasoningPicker(REASONING_LEVELS, undefined, "low", {
        provider: "openrouter",
        model: "z-ai/glm-5.2",
        modelPaneState: modelPane,
    });

    // "low" pre-highlights because it is the current effort and is valid for
    // this model's levels, matching `inferReasoningSelection`'s placement rule.
    expect(levelPane.options[levelPane.selectedIndex]?.value).toBe("low");
    expect(handleTuiSettingsPickerKey(levelPane, { name: "enter" }).selection)
        .toEqual({
            kind: "model",
            provider: "openrouter",
            model: "z-ai/glm-5.2",
            reasoningEffort: "low",
        });
});

test("level pane pre-highlight falls back to the model's default level, then a moderate one", () => {
    const withDefault = startTuiReasoningPicker(REASONING_LEVELS, "medium", "off");
    expect(withDefault.options[withDefault.selectedIndex]?.value).toBe("medium");

    // Never "max": an unplaceable level does not arrive pre-highlighted on the
    // most expensive row the model offers.
    const withoutDefault = startTuiReasoningPicker(REASONING_LEVELS, undefined, "off");
    expect(withoutDefault.options[withoutDefault.selectedIndex]?.value).toBe("medium");
});

test("the settings menu routes into permissions and its two entries", () => {
    const settings = startTuiSettingsMenu("settings");

    expect(settings.options.map((option) => option.value)).toEqual([
        "model",
        "reasoning",
        "overrides",
        "permissions",
        "reviewer",
        "theme",
        "animation",
        "live_reasoning_rows",
        "footer_layout",
    ]);
    // The context limit is a lever inside Overrides, so searching for it by
    // its old name lands there rather than nowhere.
    const limit = updateTuiSettingsPickerSearch(settings, "context limit").state!;
    expect(limit.options.map((option) => option.value)).toEqual(["overrides"]);

    const permissions = updateTuiSettingsPickerSearch(settings, "perm").state!;
    expect(handleTuiSettingsPickerKey(permissions, { name: "enter" }).selection)
        .toEqual({ kind: "menu", target: "permissions" });

    const permissionSettings = startTuiSettingsMenu("permission_settings");
    expect(permissionSettings.options.map((option) => option.value)).toEqual([
        "permission_mode",
        "granted_permissions",
    ]);
    const granted = handleTuiSettingsPickerKey(
        permissionSettings,
        { name: "down" },
    ).state ?? permissionSettings;
    expect(handleTuiSettingsPickerKey(granted, { name: "enter" }).selection)
        .toEqual({ kind: "menu", target: "granted_permissions" });
});

test("the context limit picker offers auto and fixed global ceilings", () => {
    const picker = startTuiContextLimitPicker(204_800);
    expect(picker.options[picker.selectedIndex]?.label).toBe("200k");
    expect(handleTuiSettingsPickerKey(picker, { name: "enter" }).selection)
        .toEqual({ kind: "context_limit", limit: 204_800 });

    const automatic = startTuiContextLimitPicker(undefined);
    expect(handleTuiSettingsPickerKey(automatic, { name: "enter" }).selection)
        .toEqual({ kind: "context_limit", limit: null });
});

test("the animation picker offers off and three levels, opened from settings", () => {
    const settings = startTuiSettingsMenu("settings");
    const row = settings.options.findIndex((option) => option.value === "animation");
    expect(handleTuiSettingsPickerKey({ ...settings, selectedIndex: row }, { name: "enter" }).selection)
        .toEqual({ kind: "menu", target: "animation" });

    const picker = startTuiAnimationPicker(2);
    expect(picker.options.map((option) => option.label)).toEqual(["Off", "1 Subtle", "2 Normal", "3 Full"]);
    expect(picker.options[picker.selectedIndex]?.label).toBe("2 Normal");
    expect(handleTuiSettingsPickerKey(picker, { name: "up" }).state?.options[1]?.value).toBe("1");
    const off = handleTuiSettingsPickerKey({ ...picker, selectedIndex: 0 }, { name: "enter" });
    expect(off.selection).toEqual({ kind: "animation", level: 0 });
});

test("the live reasoning pane opens on the current rows and selects a count", () => {
    const picker = startTuiLiveReasoningRowsPicker(1);
    expect(picker.options.map((option) => option.value)).toEqual(
        ["0", "1", "8", "all"],
    );
    expect(picker.options[picker.selectedIndex]?.label).toBe("1 line");
    const hidden = handleTuiSettingsPickerKey({ ...picker, selectedIndex: 0 }, { name: "enter" });
    expect(hidden.selection).toEqual({ kind: "live_reasoning_rows", rows: 0 });
    const eight = handleTuiSettingsPickerKey({ ...picker, selectedIndex: 2 }, { name: "enter" });
    expect(eight.selection).toEqual({ kind: "live_reasoning_rows", rows: 8 });
    const all = handleTuiSettingsPickerKey({ ...picker, selectedIndex: 3 }, { name: "enter" });
    expect(all.selection).toEqual({ kind: "live_reasoning_rows", rows: "all" });
});

test("escape steps back to the pane a pane was opened from", () => {
    // A wrong turn costs one key rather than a reopen of /settings, and it
    // lands on the menu the user actually left, cursor and all, rather than a
    // fresh one built to look like it.
    const menu = handleTuiSettingsPickerKey(
        startTuiSettingsMenu("settings"),
        { name: "down" },
    ).state!;
    const submenu = withTuiPickerParent(
        startTuiSettingsMenu("permission_settings"),
        menu,
    );

    const back = handleTuiSettingsPickerKey(submenu, { name: "escape" });

    expect(back.handled).toBe(true);
    expect(back.state).toBe(menu);
    // The menu itself was opened by a slash command, so there is nothing under
    // it and escape closes.
    expect(handleTuiSettingsPickerKey(menu, { name: "escape" }))
        .toEqual({ handled: true });
});

test("a finished choice returns to the page it was opened from", () => {
    const menu = startTuiSettingsMenu("settings");
    const theme = withTuiPickerParent(
        startTuiSettingsPicker("theme", undefined, undefined, undefined),
        menu,
    );
    expect(tuiPickerAfterSelection({ kind: "theme", theme: "orng" }, theme)).toBe(menu);

    const defaults: TuiSettingsPickerState = {
        kind: "model_defaults", title: "Assign model defaults", query: "", selectedIndex: 0, allOptions: [], options: [], parent: menu,
    };
    const compactionPicker = withTuiPickerParent(startTuiModelAssignmentPicker("compaction", "Compaction", "cheap work", pooledModels), defaults);
    const selection = { kind: "model_assignment", assignment: "compaction", provider: "openrouter", model: "moonshotai/kimi-k3" } as const;
    expect(tuiPickerAfterSelection(selection, compactionPicker)).toBe(defaults);

    // The level step folds into the assignment it follows, so neither is still open.
    const levels = startTuiReasoningPicker([{ id: "high", label: "High" }], undefined, undefined, {
        provider: "openrouter",
        model: "moonshotai/kimi-k3",
        assignment: "compaction",
        modelPaneState: compactionPicker,
    });
    expect(tuiPickerAfterSelection(selection, levels)).toBe(defaults);
    expect(tuiPickerAfterSelection(selection, menu)).toBeUndefined();
});

test("extension picker renders its title, stable rows, and semantic action footer", async () => {
    const state = startTuiExtensionPicker(
        "Quickslots",
        [
            { id: "fast", label: "Fast", description: "quick model" },
            { id: "deep", label: "Deep", description: "reasoning model" },
        ],
        "deep",
        [
            { id: "apply", key: "enter", label: "apply" },
            { id: "default", key: "d", label: "default" },
            { id: "save", key: "s", label: "save" },
            { id: "clear-delete", key: "delete", label: "clear" },
            { id: "clear-backspace", key: "backspace", label: "clear" },
        ],
        "Switching models may make the next turn slower.",
    );

    expect(state.kind).toBe("extension");
    expect(state.title).toBe("Quickslots");
    expect(state.extensionRows?.map((row) => row.id)).toEqual([
        "fast",
        "deep",
    ]);
    expect(state.selectedId).toBe("deep");
    expect(state.selectedIndex).toBe(1);

    const frame = await pickerFrame(state);
    expect(frame).toContain("Quickslots");
    expect(frame).toContain("Switching models may make the next turn slower.");
    expect(frame).toContain("Fast");
    expect(frame).toContain("Deep");
    expect(frame).toContain("⏎ apply");
    expect(frame).toContain("d default");
    expect(frame).toContain("s save");
    expect(frame).toContain("del clear");
    expect(frame).toContain("⌫ clear");
    expect(frame).not.toContain("Search");
});

test("an extension picker separates its subtitle from title and rows", async () => {
    const state = startTuiExtensionPicker(
        "Agents",
        [{ id: "default", label: "default" }, { id: "plan", label: "plan" }],
        "default",
        [{ id: "select", key: "enter", label: "switch" }],
        "Switching agents re-reads the prefix, so the next turn is slower once.",
    );
    const frame = await pickerFrame(
        state,
        100,
        30,
    );
    const lines = frame.split("\n");
    const title = lines.findIndex((line) => line.includes("Agents"));
    const firstSubtitle = lines.findIndex((line) =>
        line.includes("Switching agents re-reads")
    );
    const firstRow = lines.findIndex((line) => line.includes("default"));
    expect(firstSubtitle).toBe(title + 3);
    expect(lines[title + 1]?.trim()).toMatch(/^─+$/);
    expect(lines[title + 2]?.trim()).toBe("");
    expect(lines[firstRow - 1]?.trim()).toBe("");
});

test("extension picker returns row IDs and action IDs for every semantic binding", () => {
    const state = startTuiExtensionPicker(
        "Actions",
        [
            { id: "first", label: "First" },
            { id: "second", label: "Second" },
        ],
        "first",
        [
            { id: "apply", key: "enter", label: "apply" },
            { id: "default", key: "d", label: "default" },
            { id: "save", key: "s", label: "save" },
            { id: "delete", key: "delete", label: "delete" },
            { id: "backspace", key: "backspace", label: "backspace" },
        ],
    );

    const moved = handleTuiSettingsPickerKey(state, { name: "down" });
    expect(moved.state?.selectedId).toBe("second");
    expect(moved.state?.options[moved.state.selectedIndex]?.value)
        .toBe("second");

    const selected = moved.state ?? state;
    expect(handleTuiSettingsPickerKey(selected, { name: "enter" }).selection)
        .toEqual({ kind: "extension", rowId: "second", actionId: "apply" });
    expect(handleTuiSettingsPickerKey(selected, { name: "d" }).selection)
        .toEqual({ kind: "extension", rowId: "second", actionId: "default" });
    expect(handleTuiSettingsPickerKey(selected, { name: "s" }).selection)
        .toEqual({ kind: "extension", rowId: "second", actionId: "save" });
    expect(handleTuiSettingsPickerKey(selected, { name: "delete" }).selection)
        .toEqual({ kind: "extension", rowId: "second", actionId: "delete" });
    expect(handleTuiSettingsPickerKey(selected, { name: "backspace" }).selection)
        .toEqual({
            kind: "extension",
            rowId: "second",
            actionId: "backspace",
        });
});

test("theme picker is curated, searchable, and keeps the current theme selected", () => {
    const themes = startTuiSettingsPicker(
        "theme",
        undefined,
        undefined,
        undefined,
        undefined,
        "nightowl",
    );

    expect(themes.options.map((option) => option.value)).toEqual([
        "default",
        "system",
        "orng",
        "vera-purple",
        "muted-blue",
        "onyx",
        "palenight",
        "synthwave",
        "nightowl",
        "github",
        "github-light",
        "gruvbox-dark-hard",
        "gruvbox-light-hard",
        "midnight-blue",
        "midnight-blue-ii",
        "norton-commander",
        "nc-navy",
        "windows-31",
        "vera-orange",
        "gruvbox-drakenlords-dark-draken",
    ]);
    expect(themes.options[themes.selectedIndex]?.value).toBe("nightowl");
    const filtered = updateTuiSettingsPickerSearch(themes, "owl").state!;
    expect(filtered.options.map((option) => option.value)).toEqual([
        "nightowl",
    ]);
    expect(handleTuiSettingsPickerKey(themes, { name: "down" }).previewTheme)
        .toBe("github");
    expect(handleTuiSettingsPickerKey(themes, { name: "escape" }).previewTheme)
        .toBe("nightowl");
    expect(updateTuiSettingsPickerSearch(filtered, "ow").previewTheme)
        .toBe("nightowl");
});

test("Norton Commander renders the theme picker with retro styling", async () => {
    const setup = await createTestRenderer({ width: 100, height: 24 });
    applyTuiTheme(await resolveTuiTheme(setup.renderer, "norton-commander"));
    const view = createTuiSettingsPickerView(setup.renderer);
    setup.renderer.root.add(view.surface);
    view.surface.visible = true;
    view.update(startTuiSettingsPicker(
        "theme",
        undefined,
        undefined,
        undefined,
        undefined,
        "norton-commander",
    ));
    try {
        await setup.flush();
        const frame = setup.captureCharFrame();
        expect(view.box.border).toBe(false);
        expect(frame).toContain("[Esc]");
        expect(frame).toContain("● NC");
        expect(view.box.screenY).toBeGreaterThan(0);
        expect(view.box.screenY + view.box.height)
            .toBeLessThanOrEqual(setup.renderer.height);
    } finally {
        applyTuiTheme(VERA_TUI_THEME);
        setup.renderer.destroy();
    }
});

test("theme picker renders as a borderless palette card with swatches", async () => {
    const setup = await createTestRenderer({ width: 100, height: 30 });
    const view = createTuiSettingsPickerView(setup.renderer);
    // Before the first update, so this cannot pass because `update()` reset it.
    // OpenTUI's BoxRenderable constructor overrides `border: false` when any
    // border styling option is also passed, which is what used to need resetting.
    expect(view.box.border).toBe(false);
    setup.renderer.root.add(view.surface);
    view.surface.visible = true;
    view.update(startTuiSettingsPicker(
        "theme",
        undefined,
        undefined,
        undefined,
        undefined,
        "default",
    ));

    try {
        await setup.flush();
        const frame = setup.captureCharFrame();
        expect(frame).toContain("Theme");
        expect(frame).toContain("esc");
        // Persisted theme carries the current-dot; every row shows a swatch.
        expect(frame).toContain("● Vera Blue");
        expect(frame).toContain("██ ██ ██ ██");
        const rows = frame.split("\n");
        const defaultRow = rows.find((row) => row.includes("Vera Blue"));
        const midnightBlueIiRow = rows.find((row) => row.includes("Midnight Blue II"));
        expect(midnightBlueIiRow?.indexOf("██ ██ ██ ██"))
            .toBe(defaultRow?.indexOf("██ ██ ██ ██"));
        // System is terminal-derived, so it shows a neutral placeholder swatch.
        expect(frame).toContain("░░ ░░ ░░ ░░");
        expect(frame).toContain("↑↓ move · ⏎ apply · esc cancel");
        expect(frame).not.toContain("┌");
        expect(view.box.border).toBe(false);
    } finally {
        setup.renderer.destroy();
    }
});

const pooledModels = [
    {
        provider: "openai-codex",
        model: "gpt-5.6-sol",
        label: "GPT-5.6-Sol",
        available: true,
        verified: true,
        description: "frontier coding model",
        levels: [],
    },
    {
        provider: "openrouter",
        model: "z-ai/glm-5.2",
        label: "GLM-5.2",
        available: false,
        verified: true,
        levels: [],
    },
] as const;

function modelPickerWithPool(
    pooled: readonly PooledModel[] = pooledModels,
    currentModel = "z-ai/glm-5.2",
    currentProvider = "openrouter",
) {
    return startTuiSettingsPicker(
        "model",
        currentModel,
        "max",
        "auto",
        availableModels,
        "default",
        currentProvider,
        undefined,
        pooled,
    );
}

function typedInto(
    start: TuiSettingsPickerState,
    text: string,
): TuiSettingsPickerState {
    return updateTuiSettingsPickerSearch(start, text).state ?? start;
}

test("an empty model list says which emptiness it is", async () => {
    const searched = typedInto(modelPickerWithPool(), "zzqq");
    expect(searched.options).toHaveLength(0);
    const searchedFrame = await pickerFrame(searched);
    expect(searchedFrame).toContain("No favorites match");
    expect(searchedFrame).toContain("Tab switches to Catalog");

    // Nothing shortlisted and no current model leaves More with no actions to
    // hold, so the copy must not send the user to a row that is not drawn.
    const bare = switchedModelTab(modelPickerWithPool([], "", ""), "pool");
    const bareFrame = await pickerFrame(bare);
    expect(bareFrame).toContain("No favorites yet");
    expect(bareFrame).toContain("Tab switches to Catalog");
    expect(bareFrame).not.toMatch(/More\s+.*\u203a/);

    const withMore = {
        ...switchedModelTab(
            modelPickerWithPool([], "z-ai/glm-5.2", "openrouter"),
            "pool",
        ),
        actionOptions: tuiModelActionOptions(["openrouter"], { hasPool: true }),
    };
    const moreFrame = await pickerFrame(withMore);
    expect(moreFrame).toMatch(/More\s+.*\u203a/);
    expect(moreFrame).toContain("More above adds the current");

    const noCatalog = { ...bare, modelCatalogUnavailable: true };
    const noCatalogFrame = await pickerFrame(noCatalog);
    expect(noCatalogFrame).toContain("Models arrive with a conversation");
    expect(noCatalogFrame).not.toContain("Nothing in your favorites yet");
});

test("a search that matches no model says so on Catalog", async () => {
    const empty = startTuiSettingsPicker(
        "model",
        "",
        undefined,
        "auto",
        [],
        "default",
        "",
        undefined,
        [],
    );
    const all = switchedModelTab(empty, "all");
    expect(all.tab).toBe("all");
    expect(await pickerFrame(typedInto(all, "zzqq")))
        .toContain("No models match that search");
});

test("the model pane's rows stay inside the card when it sits beside a workspace rail", async () => {
    // Mirrors what main.ts's `fitSettingsPickerBesideWorkspace` does when the
    // workspace rail stays open beside the model pane: the card is narrowed
    // and shifted right by the rail's width, so its own content has to be
    // built for that narrower width too, or the detail column (drawn from
    // `modelPaneSplit`/`pickerCardWidth`) runs past the card's right edge.
    const width = 160;
    const height = 40;
    const railInset = 44;
    const setup = await createTestRenderer({ width, height });
    const view = createTuiSettingsPickerView(setup.renderer);
    setup.renderer.root.add(view.surface);
    view.surface.visible = true;

    view.update(modelPickerWithPool(), railInset);
    const chatColumns = Math.max(0, width - railInset);
    view.box.left = railInset + Math.floor(chatColumns * 0.02);
    view.box.width = Math.max(20, Math.floor(chatColumns * 0.96));
    await setup.flush();

    const cardRight = view.box.screenX + view.box.width;
    const frame = setup.captureCharFrame();
    for (const line of frame.split("\n")) {
        const rightmost = line.trimEnd().length;
        expect(rightmost).toBeLessThanOrEqual(cardRight);
    }
    setup.renderer.destroy();
});

test("the pane opens on Library even when the running model is not in it", () => {
    // The pool is the list the user built for this moment, so it opens whether
    // or not the model in effect happens to be on it.
    const state = modelPickerWithPool(pooledModels, "sonnet-4.5", "anthropic");
    expect(state.tab).toBe("pool");
});

test("the current library model exposes an inspector and list action", async () => {
    const shortlist = modelPickerWithPool(
        pooledModels,
        "z-ai/glm-5.2",
        "openrouter",
    );

    expect(shortlist.options.some((option) =>
        option.label === "Verify current model"
    )).toBe(false);
    const frame = await pickerFrame(shortlist);
    // Verifying the whole shortlist is something the list does, so it sits on
    // the More page with the rest rather than on a band of its own.
    expect(frame).not.toContain("Verify all");
    expect(frame).toContain("Actions");
    expect(frame).toMatch(/Verify this model\s+Ctrl\+V/);
    expect(frame).toMatch(/Unpin\s+Ctrl\+F/);
    expect(frame).toMatch(/Name this model\s+Ctrl\+N/);
    expect(frame).not.toContain("Refresh model catalog from providers");
    expect(pickerFooter(shortlist)).toContain("Ctrl+V verify");
    // The way into the actions is named once, in the panel beside them, so the
    // footer and the header cannot disagree about which key it is.
    expect(pickerFooter(shortlist)).not.toContain("→ actions");
    expect(await pickerFrame(shortlist)).toMatch(/Actions\s+→ actions/);
    expect(handleTuiSettingsPickerKey(shortlist, { name: "enter" }).selection)
        .toEqual({
            kind: "model",
            provider: "openrouter",
            model: "z-ai/glm-5.2",
        });
    expect(handleTuiSettingsPickerKey(shortlist, { name: "v", ctrl: true })
        .poolVerify).toEqual({
            provider: "openrouter",
            model: "z-ai/glm-5.2",
        });
    expect(handleTuiSettingsPickerKey(
        shortlist,
        { name: "v", ctrl: true, shift: true },
    ).poolVerifySweep).toBe(true);
});

test("supported model inspectors expose exact request-option state and action", async () => {
    const support = {
        providerLabel: "OpenRouter",
        label: "OpenRouter request body",
        explanation: "Added to the OpenRouter request body.",
        documentationUrl: "https://openrouter.ai/docs/guides/routing/provider-selection",
    };
    const base = modelPickerWithPool(
        pooledModels,
        "z-ai/glm-5.2",
        "openrouter",
    );
    const unset: TuiSettingsPickerState = {
        ...base,
        requestOptionsProviders: { openrouter: support },
        configuredRequestOptions: [],
    };
    expect(await pickerFrame(unset)).toMatch(/Request options\s+none/);

    const configured = {
        ...unset,
        configuredRequestOptions: ["openrouter/z-ai/glm-5.2"],
    };
    expect(await pickerFrame(configured)).toMatch(
        /Request options\s+configured/,
    );

    const detail = handleTuiSettingsPickerKey(configured, { name: "right" })
        .state!;
    const requestRow = ["down", "down", "down"].reduce(
        (state, name) => handleTuiSettingsPickerKey(state, { name }).state!,
        detail,
    );
    const keyboard = handleTuiSettingsPickerKey(requestRow, { name: "enter" })
        .requestOptions;
    expect(keyboard).toEqual({
        provider: "openrouter",
        model: "z-ai/glm-5.2",
        support,
    });

    const clicked = moveTuiSettingsPickerPointer(
        configured,
        configured.options.length + 4,
    ) as TuiSettingsPickerState;
    expect(handleTuiSettingsPickerKey(clicked, { name: "enter" }).requestOptions)
        .toEqual(keyboard);

    const unsupported = { ...configured, selectedIndex: 0 };
    expect(await pickerFrame(unsupported)).not.toContain("Request options");
});

test("a main library refresh keeps the side agent's current model", () => {
    const side = {
        provider: "side-provider",
        model: "side/model",
        availableModels: [{
            provider: "side-provider",
            model: "side/model",
            label: "Side",
            description: "the side agent's catalog model",
            levels: [],
        }],
        pooled: pooledModels,
    };
    const refreshed = {
        provider: "main-provider",
        model: "main/model",
        pooled: [{
            provider: "side-provider",
            model: "side/model",
            label: "Side",
            available: true,
            verified: false,
            levels: [],
        }],
    };

    expect(mergeTuiModelPickerSettings(side, refreshed)).toEqual({
        ...side,
        pooled: refreshed.pooled,
    });
});

const RECOMMENDED_FIXTURE = [
    {
        provider: "openrouter",
        model: "moonshotai/kimi-k3",
        label: "Kimi K3",
        description: "runnable",
        recommended: true,
    },
    {
        provider: "openrouter",
        model: "z-ai/glm-5.2",
        label: "GLM-5.2",
        description: "runnable",
    },
];

/** The model rows of a sectioned list, headings dropped. */
function modelRows(
    state: TuiSettingsPickerState,
): readonly TuiSettingsPickerOption[] {
    return state.options.filter((option) => option.section === undefined);
}

function allTabWithRecommendations(): TuiSettingsPickerState {
    const state = startTuiSettingsPicker(
        "model",
        undefined,
        undefined,
        undefined,
        RECOMMENDED_FIXTURE,
    );
    expect(state.tab).toBe("all");
    return state;
}

/** The heading rows a sectioned list carries, with their fold state. */
function sectionRows(
    state: TuiSettingsPickerState,
): readonly (readonly [string, boolean])[] {
    return state.options
        .filter((option) => option.section !== undefined)
        .map((option) => [option.section!, option.sectionCollapsed === true]);
}

test("Catalog opens on Top picks, with the providers folded", () => {
    const state = allTabWithRecommendations();

    expect(state.options.map((option) => option.label)).toEqual([
        "Top picks",
        "Kimi K3",
        "openrouter (2)",
    ]);
    expect(state.collapsed).toEqual(["openrouter"]);
    // The section is a second listing of the same model, not a second model:
    // the pane still holds one row per model behind the views.
    expect(state.allOptions.filter((option) =>
        option.model === "moonshotai/kimi-k3"
    )).toHaveLength(1);
});

test("a top pick says so on its own row, except under the heading that says it", async () => {
    const frame = await pickerFrame(allTabWithRecommendations(), 100, 55);

    // Under the Top picks heading the words would only repeat it.
    expect(frame).not.toContain("top pick");
    const opened = await pickerFrame(
        handleTuiSettingsPickerKey(
            { ...allTabWithRecommendations(), selectedIndex: 2 },
            { name: "return" },
        ).state!,
        100,
        55,
    );
    expect(opened).toMatch(/Kimi K3\s+top pick/);
});

function listedFactsModels() {
    return {
        available: [
            {
                provider: "openrouter",
                model: "x-ai/grok-4.6",
                label: "SpaceXAI: Grok 4.6",
                description: "runnable",
                refreshable: true,
                recommended: true,
                pricing: { input: 3, output: 15 },
                imageSupport: true,
            },
            {
                provider: "openrouter",
                model: "other/steady",
                label: "Steady",
                description: "runnable",
                refreshable: true,
                pricing: { input: 1, output: 4 },
            },
            {
                provider: "openrouter",
                model: "unknown/blank",
                label: "Unknown Blank",
                description: "runnable",
                refreshable: true,
            },
        ],
        pooled: [{
            provider: "openrouter",
            model: "x-ai/grok-4.6",
            label: "SpaceXAI: Grok 4.6",
            available: true,
            verified: true,
            levels: [],
            pricing: { input: 3, output: 15 },
            imageSupport: true,
        }],
    } as const;
}

function listedFactsPicker() {
    const models = listedFactsModels();
    return startTuiSettingsPicker(
        "model",
        "x-ai/grok-4.6",
        undefined,
        "auto",
        models.available,
        "default",
        "openrouter",
        undefined,
        models.pooled,
    );
}

test("Catalog shows listed facts, glyphs, and a blank unmatched price", async () => {
    const all = switchedModelTab(listedFactsPicker(), "all");
    const frame = await pickerFrame(all, 100, 55);

    expect(frame).toContain("★");
    expect(frame).toMatch(/6\s+i ★/);
    expect(frame).not.toContain("🖼");
    expect(frame).toContain("Unknown Blank");
    expect(frame).not.toMatch(/Unknown Blank[^\n]*\b0\b/);
    expect(frame).not.toMatch(/shortlisted/);
    expect(frame).not.toContain("$");
    const strip = frame.split("\n").find((line) => line.includes("full 3/15"))!;
    expect(strip).toContain("Grok 4.6");
    expect(strip).toContain("blended 6 at 3:1");
    const stripAt = frame.indexOf("full 3/15");
    expect(frame.indexOf("Unknown Blank")).toBeLessThan(stripAt);
    expect(frame).toContain("3:1");
    expect(frame).not.toMatch(/│ +full /);
    expect(frame).not.toContain("┌");
    expect(frame).not.toContain("└");
    const headerLine = frame.split("\n").find((line) => line.includes("3:1"))!;
    expect(headerLine).not.toContain("3/15");
    const grokPick = frame.split("\n").find((line) =>
        line.includes("Grok 4.6") && line.includes("top pick")
    )!;
    const steadyLine = frame.split("\n").find((line) =>
        line.includes("Steady") && line.includes("1.75")
    )!;
    expect(grokPick).not.toContain("3/15");
    expect(steadyLine).not.toContain("1/4");
    // Every price ends at the same column as the header's ratio, whatever the row carries.
    expect(grokPick.indexOf("6  i") + 1).toBe(headerLine.indexOf("3:1") + 3);
    expect(steadyLine.indexOf("1.75") + 4).toBe(headerLine.indexOf("3:1") + 3);
});

test("Library keeps names on the list and listed facts in the inspector", async () => {
    const frame = await pickerFrame(listedFactsPicker(), 160);

    expect(frame).toContain("Full price");
    expect(frame).toContain("3/15");
    expect(frame).toContain("Blended price");
    expect(frame).toContain("3:1");
    expect(frame).toMatch(/│  Images\b/);
    expect(frame).toMatch(/│  i\b/);
    expect(frame).toContain("✓");
    expect(frame).not.toContain("★");
    expect(frame).not.toContain("🖼");
});

test("⏎ on a heading opens its section, and ⏎ again folds it", () => {
    const state = allTabWithRecommendations();
    const onHeading = { ...state, selectedIndex: 2 };

    const opened = handleTuiSettingsPickerKey(onHeading, { name: "return" })
        .state!;
    expect(opened.collapsed).toEqual([]);
    expect(opened.options.map((option) => option.label)).toEqual([
        "Top picks",
        "Kimi K3",
        "openrouter",
        "GLM-5.2",
        "Kimi K3",
    ]);
    // The cursor stays on the heading it just opened.
    expect(opened.options[opened.selectedIndex]?.section).toBe("openrouter");

    const folded = handleTuiSettingsPickerKey(opened, { name: "return" }).state!;
    expect(sectionRows(folded)).toEqual([
        ["Top picks", false],
        ["openrouter", true],
    ]);
    // The count is what a closed section says instead of its rows.
    expect(folded.options.at(-1)?.label).toBe("openrouter (2)");
});

test("← closes a section and → opens it, from the heading or a row under it", () => {
    const state = { ...allTabWithRecommendations(), selectedIndex: 0 };

    const closed = handleTuiSettingsPickerKey(state, { name: "left" }).state!;
    expect(closed.collapsed).toEqual(["openrouter", "Top picks"]);
    // Already closed: the key is claimed, and nothing else happens.
    expect(handleTuiSettingsPickerKey(closed, { name: "left" }).state)
        .toBe(closed);

    const open = handleTuiSettingsPickerKey(closed, { name: "right" }).state!;
    expect(open.collapsed).toEqual(["openrouter"]);

    // From inside a section, ← closes the section the row belongs to rather
    // than asking the user to walk back up to its heading first.
    const onModel = { ...state, selectedIndex: 1 };
    const foldedFromRow = handleTuiSettingsPickerKey(onModel, { name: "left" });
    expect(foldedFromRow.handled).toBe(true);
    expect(foldedFromRow.state!.collapsed).toEqual(["openrouter", "Top picks"]);
});

test("⇧← folds every section and ⇧→ opens every one", () => {
    const state = allTabWithRecommendations();

    const folded = handleTuiSettingsPickerKey(state, {
        name: "left",
        shift: true,
    }).state!;
    expect(sectionRows(folded)).toEqual([
        ["Top picks", true],
        ["openrouter", true],
    ]);

    // Either key answers for the whole list, whatever the sections were.
    const opened = handleTuiSettingsPickerKey(folded, {
        name: "right",
        shift: true,
    }).state!;
    expect(opened.collapsed).toEqual([]);
    expect(sectionRows(opened)).toEqual([
        ["Top picks", false],
        ["openrouter", false],
    ]);
    expect(opened.options.map((option) => option.label)).toEqual([
        "Top picks",
        "Kimi K3",
        "openrouter",
        "GLM-5.2",
        "Kimi K3",
    ]);
});

test("the footer names the fold keys the highlighted row answers to", async () => {
    const state = allTabWithRecommendations();

    expect(await pickerFrame(state)).toContain("←→ Shift+←→ fold");
    // On a model row only the whole-list keys do anything, and they yield the
    // slot to the row's own keys when the footer runs short.
    expect(await pickerFrame({ ...state, selectedIndex: 1 }, 130))
        .toContain("Shift+←→ fold all");
    expect(await pickerFrame({ ...state, selectedIndex: 1 }, 80))
        .not.toContain("Shift+←→ fold all");
});

test("a recommended level is not part of the choice, and not on the row", async () => {
    const state = { ...allTabWithRecommendations(), selectedIndex: 1 };

    // Selecting it names the model only. The level pane still follows, which is
    // what makes the row behave the same in either section.
    expect(handleTuiSettingsPickerKey(state, { name: "return" }).selection)
        .toEqual({
            kind: "model",
            provider: "openrouter",
            model: "moonshotai/kimi-k3",
        });
    // The level pane is where a level is chosen, so a row carrying one would
    // read as a setting already made.
    expect(await pickerFrame(state)).not.toContain("medium");
});

test("no model appears twice, because pool membership is a mark on its own row", () => {
    const state = modelPickerWithPool();

    expect(state.allOptions.filter((option) =>
        option.model === "z-ai/glm-5.2"
    )).toHaveLength(1);
    // The same row carries the pool mark and answers on both tabs.
    const glm = state.allOptions.find((option) =>
        option.model === "z-ai/glm-5.2"
    );
    expect(glm?.pooledRank).toBe(1);
});

test("an unprobed pool row keeps its row clean and explains the state", async () => {
    const state = modelPickerWithPool([{
        provider: "openrouter",
        model: "z-ai/glm-5.2",
        label: "GLM-5.2",
        available: true,
        verified: false,
        levels: [],
    }], "moonshotai/kimi-k3", "openrouter");
    const frame = await pickerFrame(state);

    expect(state.tab).toBe("pool");
    // The row runs like any other and says nothing about the probe it has not
    // had: the column beside the list carries that. The provider is in that
    // column too.
    expect(frame).toMatch(/GLM-5\.2\s+│/);
    expect(frame).toContain("not probed yet");
    expect(frame).toContain("verify");
    const row = state.options[state.selectedIndex];
    expect(row?.unverified).toBe(true);
    // Enter still applies the model: nothing about the row is a gate.
    expect(handleTuiSettingsPickerKey(state, { name: "return" }).selection)
        .toEqual({
            kind: "model",
            provider: "openrouter",
            model: "z-ai/glm-5.2",
        });
});

test("a verified pool row says so beside its provider", async () => {
    const state = modelPickerWithPool([{
        provider: "openrouter",
        model: "z-ai/glm-5.2",
        label: "GLM-5.2",
        available: true,
        verified: true,
        levels: [],
    }]);
    const frame = await pickerFrame(state);

    // Verification and provider are separate facts; probing a row visibly
    // changes it instead of trading one word for the other. The row carries
    // the verification, the pane beside it names the provider.
    // A tick on the row, the word in the facts block above it.
    expect(frame).toMatch(/GLM-5\.2\s+✓/);
    expect(frame).toMatch(/│  Verified\s*\n.*│  answered a live probe/);
});

test("the stacked facts leave most of a wide model pane to model names", async () => {
    const state = modelPickerWithPool([{
        provider: "openrouter",
        model: "openai/gpt-5.3-codex-spark",
        label: "OpenAI: GPT-5.3-Codex-Spark",
        available: true,
        verified: true,
        levels: [],
    }]);
    const frame = await pickerFrame(state, 100);

    expect(frame).toContain("GPT-5.3-Codex-Spark");
    expect(frame).toMatch(/│  Images\s*\n.*│  not known/);
    expect(frame).toMatch(/│  Model ID/);
    expect(frame).toContain("openai/gpt-5.");
});

test("the verify key asks for a probe of the selected pool row", () => {
    const state = modelPickerWithPool([{
        provider: "openrouter",
        model: "z-ai/glm-5.2",
        label: "GLM-5.2",
        available: true,
        verified: false,
        levels: [],
    }]);

    const expected = {
        provider: "openrouter",
        model: "z-ai/glm-5.2",
    };
    expect(
        handleTuiSettingsPickerKey(state, { name: "v", ctrl: true })
            .poolVerify,
    ).toEqual(expected);
    expect(handleTuiSettingsPickerKey(
        state,
        { name: "v", ctrl: true, shift: true },
    ).poolVerifySweep).toBe(true);
    // F is reserved for refreshing provider catalogs, never verification.
    expect(handleTuiSettingsPickerKey(state, { name: "f", ctrl: true })
        .poolVerify).toBeUndefined();
    expect(handleTuiSettingsPickerKey(
        state,
        { name: "f", ctrl: true, shift: true },
    ).poolVerify).toBeUndefined();
});

test("a model row is the name alone, with no description beside it", async () => {
    const long = startTuiSettingsPicker(
        "model",
        "moonshotai/kimi-k3",
        "high",
        "auto",
        [{
            provider: "openrouter",
            model: "moonshotai/kimi-k3",
            label: "Kimi K3",
            description:
                "a description long enough to run the whole way across the card "
                + "and into the column beside it",
        }],
        "default",
        "openrouter",
    );
    // A model's blurb is not what anyone picks on, and at card widths it only
    // ever arrived clipped to a few characters, so the row is the name and the
    // provider heading above it.
    const searched = updateTuiSettingsPickerSearch(long, "k").state!;
    const frame = await pickerFrame(searched);

    expect(frame).toContain("Kimi K3");
    expect(frame).not.toContain("a description long enough");
    expect(frame).not.toContain("…");
});

test("a search stays inside the tab it was typed on", () => {
    const onPool = modelPickerWithPool();
    const searched = updateTuiSettingsPickerSearch(onPool, "k");

    // kimi is runnable but not pooled, so it has no row on this tab, and a
    // search must not conjure one: the heading says Pool, so the rows under it
    // are the pool.
    expect(searched.state?.options.map((option) => option.model))
        .not.toContain("moonshotai/kimi-k3");

    // Clearing the query drops back to the tab's own list.
    const cleared = updateTuiSettingsPickerSearch(searched.state!, "");
    expect(cleared.state?.options.map((option) => option.model)).toEqual([
        "gpt-5.6-sol",
        "z-ai/glm-5.2",
    ]);
});

test("ctrl+s asks to pool the highlighted model, and to remove a pooled one", () => {
    const state = modelPickerWithPool([], "moonshotai/kimi-k3");
    const kimi = handleTuiSettingsPickerKey(state, { name: "s", ctrl: true });

    expect(kimi.poolToggle).toEqual({
        action: "add",
        provider: "openrouter",
        model: "moonshotai/kimi-k3",
    });
    // The pane does not edit its own list: the row is unchanged until the host
    // answers with a new snapshot.
    expect(kimi.state).toBe(state);

    // The pane opens with the cursor on the running model, so pooling or
    // unpooling it is one key with nothing to aim first.
    const cursor = modelPickerWithPool(
        pooledModels,
        "gpt-5.6-sol",
        "openai-codex",
    );

    expect(cursor.options[cursor.selectedIndex]?.model).toBe("gpt-5.6-sol");
    expect(
        handleTuiSettingsPickerKey(cursor, { name: "s", ctrl: true })
            .poolToggle,
    ).toEqual({
        action: "remove",
        provider: "openai-codex",
        model: "gpt-5.6-sol",
    });
});

test("ctrl+z asks the caller to undo only when a pool change is available", async () => {
    const state = modelPickerWithPool(pooledModels, "gpt-5.6-sol", "openai-codex");
    expect(
        handleTuiSettingsPickerKey(state, { name: "z", ctrl: true })
            .undoPoolChange,
    ).toBeUndefined();

    const undoable = { ...state, canUndoPoolChange: true };
    expect(
        handleTuiSettingsPickerKey(undoable, { name: "z", ctrl: true })
            .undoPoolChange,
    ).toBe(true);
    expect(await pickerFrame(undoable)).toContain("Ctrl+Z undo");

    const synced = syncTuiModelPicker(undoable, {
        provider: "openai-codex",
        model: "gpt-5.6-sol",
        availableModels,
        pooled: pooledModels,
    });
    expect(synced.canUndoPoolChange).toBe(true);
});

test("a settings snapshot rebuilds the open pane without moving the cursor", () => {
    const state = modelPickerWithPool([]);
    const highlighted = state.options[state.selectedIndex];
    const synced = syncTuiModelPicker(state, {
        provider: "openrouter",
        model: "moonshotai/kimi-k3",
        availableModels,
        pooled: pooledModels,
    });

    // A row gained a pool mark above the cursor. The cursor follows the model,
    // not the index.
    expect(synced.options[synced.selectedIndex]?.value)
        .toBe(highlighted?.value);
    expect(synced.allOptions.find((option) =>
        option.model === "z-ai/glm-5.2"
    )?.pooledRank).toBe(1);
});

test("a snapshot keeps the pane the pane was opened from", () => {
    // Adding a model round-trips through the host and rebuilds this pane. If
    // the rebuild dropped the parent, adding would quietly turn escape from
    // "back to /settings" into "close everything".
    const menu = startTuiSettingsMenu("settings");
    const state = withTuiPickerParent(modelPickerWithPool([]), menu);
    const synced = syncTuiModelPicker(state, {
        provider: "openrouter",
        model: "moonshotai/kimi-k3",
        availableModels,
        pooled: pooledModels,
    });

    // Escape leaves the pane for whatever opened it.
    expect(handleTuiSettingsPickerKey(synced, { name: "escape" }).state)
        .toBe(menu);
    expect(synced.parent).toBe(menu);
});

const PROVIDER_ROWS = [
    {
        id: "openai-codex",
        label: "OpenAI Codex",
        group: "Subscriptions",
        hint: "ChatGPT Plus/Pro subscription",
        hasCredential: true,
        connected: true,
        answerState: "connected",
    },
    {
        id: "openrouter",
        label: "OpenRouter",
        group: "API keys",
        hint: "API key, pay per token",
        hasCredential: false,
        refreshable: true,
        endpointEditable: true,
    },
    {
        id: "ollama",
        label: "Ollama",
        group: "Local",
        hint: "local, no account",
        hasCredential: true,
        connected: true,
        answerState: "connected",
        refreshable: true,
        endpointEditable: true,
    },
    {
        id: "gemini",
        label: "gemini",
        group: "Added in config",
        hint: "API key",
        hasCredential: true,
        connected: true,
        answerState: "key stored",
        refreshable: true,
        declared: true,
        endpointEditable: true,
    },
] as const;

test("an empty declared provider can still ask for its model list", () => {
    const pane = startTuiProviderPicker([{
        id: "empty-gateway",
        label: "Empty gateway",
        group: "Added in config",
        hasCredential: true,
        answerState: "connected",
        refreshable: true,
        declared: true,
    }]);

    expect(handleTuiSettingsPickerKey(pane, { name: "r", ctrl: true }))
        .toMatchObject({ handled: true, refreshCatalog: "empty-gateway" });
});

test("the connect pane groups providers by access and spells out connected status", async () => {
    const pane = withTuiPickerParent(
        startTuiProviderPicker(PROVIDER_ROWS),
        modelPickerWithPool(),
    );
    const frame = await pickerFrame(pane, 151, 36);

    expect(frame).toContain("Configure providers");
    expect(frame).not.toContain("Providers Ctrl+E");
    expect(frame).toContain("Subscriptions");
    expect(frame).toContain("API keys");
    expect(frame).toContain("Local");
    expect(frame).toContain("Added in config");
    expect(frame).toMatch(/OpenAI Codex.*connected/);
    expect(frame).toMatch(/Ollama.*connected/);
    expect(frame).not.toMatch(/OpenRouter.*connected/);
    expect(frame).not.toContain("✓");
    // The credential is on the row, so choosing one is not a surprise about
    // what it is going to ask for.
    expect(frame).toContain("ChatGPT Plus/Pro subscription");
    expect(frame).toContain("API key, pay per token");
    expect(frame).not.toContain("⇥ tabs");
    expect(frame).toContain("esc back");
    const lines = frame.split("\n");
    for (const label of ["API keys", "Local", "Added in config", "Add provider…"]) {
        const at = lines.findIndex((line) => line.includes(label));
        expect(lines[at - 1]?.trim()).toBe("");
    }
});

test("provider access facts map to stable TUI groups", () => {
    expect(tuiProviderGroup("subscription")).toBe("Subscriptions");
    expect(tuiProviderGroup("api_key")).toBe("API keys");
    expect(tuiProviderGroup("local")).toBe("Local");
    expect(tuiProviderGroup("api_key", true)).toBe("Added in config");
});

test("a stored key that has never answered says so, not connected", async () => {
    const pane = withTuiPickerParent(
        startTuiProviderPicker([
            ...PROVIDER_ROWS,
            {
                id: "cerebras",
                label: "Cerebras",
                group: "API keys" as const,
                hasCredential: false,
                answerState: "unverified" as const,
            },
        ]),
        modelPickerWithPool(),
    );
    const frame = await pickerFrame(pane, 151, 36);

    expect(frame).toMatch(/gemini.*key stored/);
    expect(frame).not.toMatch(/gemini.*connected/);
    expect(frame).toMatch(/Cerebras.*unverified/);
    // A provider nobody has touched stays quiet rather than reading as broken.
    expect(frame).not.toMatch(/OpenRouter.*(connected|stored|answering)/);
});

test("provider groups have a stable order and preserve order within a group", () => {
    const cerebras = {
        id: "cerebras",
        label: "Cerebras",
        group: "API keys" as const,
        hasCredential: false,
    };
    const pane = startTuiProviderPicker([
        PROVIDER_ROWS[2],
        PROVIDER_ROWS[1],
        PROVIDER_ROWS[3],
        PROVIDER_ROWS[0],
        cerebras,
    ]);

    expect(pane.allOptions.filter((option) => option.action !== true)
        .map((option) => option.value)).toEqual([
            "openai-codex",
            "openrouter",
            "cerebras",
            "ollama",
            "gemini",
        ]);
});

test("the provider highlight moves independently of the answer state", async () => {
    const pane = startTuiProviderPicker(PROVIDER_ROWS);
    const first = await pickerSelection(pane, 151, 36);
    expect(first).toContain("OpenRouter");
    expect(first).not.toContain("›");

    const moved = handleTuiSettingsPickerKey(pane, { name: "down" }).state!;
    const second = await pickerSelection(moved, 151, 36);
    expect(second).toContain("Ollama");
    expect(second).toContain("connected");
});

test("provider search keeps matching group headings in group order", async () => {
    const start = startTuiProviderPicker(PROVIDER_ROWS);
    const pane = updateTuiSettingsPickerSearch(start, "open").state!;

    expect(pane.options.map((option) => option.value)).toEqual([
        "openai-codex",
        "openrouter",
        TUI_REFRESH_PROVIDERS_VALUE,
        TUI_DECLARE_PROVIDER_VALUE,
    ]);
    const frame = await pickerFrame(pane, 151, 36);
    expect(frame.indexOf("Subscriptions"))
        .toBeLessThan(frame.indexOf("API keys"));
    expect(frame).not.toContain("Local");
    expect(frame).not.toContain("Added in config");
});

test("the connect pane opens on the first provider still to be connected", () => {
    const pane = startTuiProviderPicker(PROVIDER_ROWS);

    expect(pane.options[pane.selectedIndex]?.value).toBe("openrouter");
    expect(handleTuiSettingsPickerKey(pane, { name: "enter" }).state?.kind)
        .toBe("provider_actions");
});

test("delete on the connect pane names the row to forget", () => {
    // Whether there is a stored credential behind the row is a fact about the
    // disk, so the pane reports the row and the client that can read it answers.
    const pane = startTuiProviderPicker(PROVIDER_ROWS);
    const connected = { ...pane, selectedIndex: 0 };

    const transition = handleTuiSettingsPickerKey(connected, {
        name: "delete",
    });

    expect(transition.handled).toBe(true);
    expect(transition.forgetProvider).toBe("openai-codex");
    // The pane stays put: the caller reopens it once the store has changed.
    expect(transition.state).toBe(connected);
});

test("the connect pane offers forgetting only on a connected row", () => {
    const pane = startTuiProviderPicker(PROVIDER_ROWS);

    expect(pickerFooter({ ...pane, selectedIndex: 0 })).toContain("del forget");
    expect(pickerFooter({ ...pane, selectedIndex: 1 }))
        .not.toContain("del forget");
});

test("the declare row is last on the connect pane and is not a provider", async () => {
    const pane = startTuiProviderPicker(PROVIDER_ROWS);

    const last = pane.options[pane.options.length - 1];
    expect(last?.value).toBe(TUI_DECLARE_PROVIDER_VALUE);
    expect(last?.action).toBe(true);
    // Nothing that counts providers counts it, and it carries no connected
    // mark: it names a thing to do, not a provider to sign in to.
    expect(pane.options.filter((option) => option.action !== true))
        .toHaveLength(PROVIDER_ROWS.length);
    expect(last?.answerState).toBeUndefined();
    expect(pane.selectedIndex).toBe(1);

    const frame = await pickerFrame(pane);
    expect(frame).toContain("Add provider…");
    // It sits below the groups without inventing one of its own.
    expect(frame).not.toContain("Other");
});

test("⏎ on the declare row asks for the same form the chord asks for", () => {
    const pane = startTuiProviderPicker(PROVIDER_ROWS);
    const onDeclare = { ...pane, selectedIndex: pane.options.length - 1 };

    const transition = handleTuiSettingsPickerKey(onDeclare, { name: "enter" });

    expect(transition.handled).toBe(true);
    expect(transition.declareProvider).toBe(true);
    expect(transition.selection).toBeUndefined();
    expect(pickerFooter(onDeclare)).toContain("⏎ add provider");
});

test("the connect pane can open on a named row", () => {
    const pane = startTuiProviderPicker(PROVIDER_ROWS, {
        selected: "ollama",
    });

    expect(pane.options[pane.selectedIndex]?.value).toBe("ollama");
});

test("a row the pane cannot find falls back to the first unconnected one", () => {
    const pane = startTuiProviderPicker(PROVIDER_ROWS, { selected: "gone" });

    expect(pane.options[pane.selectedIndex]?.value).toBe("openrouter");
});

test("the connect pane carries a line the caller needs it to say", () => {
    const pane = startTuiProviderPicker(PROVIDER_ROWS, {
        selected: "openai-codex",
        subtitle: "OpenAI Codex has no stored credential to forget",
    });

    expect(pane.subtitle).toBe(
        "OpenAI Codex has no stored credential to forget",
    );
    expect(pane.options[pane.selectedIndex]?.value).toBe("openai-codex");
});

test("a refused Off lands as the pane's line without moving the selection", () => {
    const refusal =
        "OpenAI Codex provides the default model. Choose another default model before turning it off.";
    const pane = startTuiProviderPicker(PROVIDER_ROWS, {
        selected: "openai-codex",
        subtitle: refusal,
    });

    expect(pane.subtitle).toBe(refusal);
    expect(pane.options[pane.selectedIndex]?.value).toBe("openai-codex");
    expect(pickerFooter(pane)).toContain("Ctrl+Shift+O turn off");
});

test("the declare row offers its action once", () => {
    const pane = startTuiProviderPicker(PROVIDER_ROWS);
    const onDeclare = { ...pane, selectedIndex: pane.options.length - 1 };

    const footer = pickerFooter(onDeclare);
    expect(footer).toContain("⏎ add provider");
    expect(footer.split("add provider")).toHaveLength(2);
    // The chord still reads on a row that does not offer ⏎ declare.
    expect(pickerFooter(pane)).toContain(tuiKeyHint("declare_provider"));
});

test("delete on the declare row asks to forget nothing", () => {
    const pane = startTuiProviderPicker(PROVIDER_ROWS);
    const onDeclare = { ...pane, selectedIndex: pane.options.length - 1 };

    const transition = handleTuiSettingsPickerKey(onDeclare, { name: "delete" });

    expect(transition.handled).toBe(true);
    expect(transition.forgetProvider).toBeUndefined();
    expect(pickerFooter(onDeclare)).not.toContain("del forget");
});

test("ctrl+shift+o names the selected provider and its next state", () => {
    const pane = startTuiProviderPicker(PROVIDER_ROWS);
    const connected = { ...pane, selectedIndex: 0 };

    const off = handleTuiSettingsPickerKey(connected, {
        name: "o",
        ctrl: true,
        shift: true,
    });
    expect(off.handled).toBe(true);
    expect(off.toggleProviderEnabled).toEqual({
        provider: "openai-codex",
        enabled: false,
    });
    expect(off.state).toBe(connected);

    const disabled = startTuiProviderPicker([{
        ...PROVIDER_ROWS[0],
        enabled: false,
    }]);
    const on = handleTuiSettingsPickerKey({ ...disabled, selectedIndex: 0 }, {
        name: "o",
        ctrl: true,
        shift: true,
    });
    expect(on.toggleProviderEnabled).toEqual({
        provider: "openai-codex",
        enabled: true,
    });

    // A provider with no connection has nothing to turn off.
    const unconnected = handleTuiSettingsPickerKey({
        ...pane,
        selectedIndex: 1,
    }, { name: "o", ctrl: true, shift: true });
    expect(unconnected.handled).toBe(true);
    expect(unconnected.toggleProviderEnabled).toBeUndefined();
    expect(pickerFooter({ ...pane, selectedIndex: 1 }))
        .not.toContain(tuiKeyHint("toggle_provider_enabled"));

    // A local provider has no credential but is still connected.
    const credentialless = startTuiProviderPicker([{
        id: "local-runtime",
        label: "Local runtime",
        group: "Local",
        hint: "local, no account",
        hasCredential: false,
        connected: true,
        answerState: "connected",
    }]);
    const localOff = handleTuiSettingsPickerKey(credentialless, {
        name: "o",
        ctrl: true,
        shift: true,
    });
    expect(localOff.toggleProviderEnabled).toEqual({
        provider: "local-runtime",
        enabled: false,
    });
    expect(pickerFooter(credentialless)).toContain("Ctrl+Shift+O turn off");
});

test("an Off provider is marked off and offers to turn on", async () => {
    const pane = withTuiPickerParent(
        startTuiProviderPicker([{ ...PROVIDER_ROWS[0], enabled: false }]),
        modelPickerWithPool(),
    );
    const frame = await pickerFrame(pane, 151, 36);

    expect(frame).toMatch(/OpenAI Codex.*Off.*connected/);
    expect(frame).toContain("Ctrl+Shift+O turn on");
    expect(pickerFooter(pane)).toContain("Ctrl+Shift+O turn on");
});

test("the provider actions menu offers the same turn off and turn on", () => {
    const pane = startTuiProviderPicker(PROVIDER_ROWS);
    const actions = handleTuiSettingsPickerKey({
        ...pane,
        selectedIndex: 0,
    }, { name: "enter" }).state!;
    const offAt = actions.options.findIndex((option) => option.value === "turn_off");
    expect(offAt).toBeGreaterThanOrEqual(0);
    expect(handleTuiSettingsPickerKey({ ...actions, selectedIndex: offAt }, {
        name: "enter",
    }).toggleProviderEnabled).toEqual({
        provider: "openai-codex",
        enabled: false,
    });

    const disabled = startTuiProviderPicker([{
        ...PROVIDER_ROWS[0],
        enabled: false,
    }]);
    const offActions = handleTuiSettingsPickerKey({
        ...disabled,
        selectedIndex: 0,
    }, { name: "enter" }).state!;
    const onAt = offActions.options.findIndex((option) => option.value === "turn_on");
    expect(onAt).toBeGreaterThanOrEqual(0);
    expect(handleTuiSettingsPickerKey({ ...offActions, selectedIndex: onAt }, {
        name: "enter",
    }).toggleProviderEnabled).toEqual({
        provider: "openai-codex",
        enabled: true,
    });
});

test("@core an Off provider hides the refresh it cannot do", () => {
    const on = startTuiProviderPicker([PROVIDER_ROWS[2]]);
    const off = startTuiProviderPicker([{ ...PROVIDER_ROWS[2], enabled: false }]);
    const onIndex = on.options.findIndex((row) => row.value === "ollama");
    const offIndex = off.options.findIndex((row) => row.value === "ollama");

    expect(pickerFooter(on)).toContain("Ctrl+R refresh");
    expect(pickerFooter(off)).not.toContain("Ctrl+R refresh");

    const onActions = handleTuiSettingsPickerKey({ ...on, selectedIndex: onIndex }, { name: "enter" }).state!;
    expect(onActions.options.map((row) => row.label)).toContain("Refresh");
    const offActions = handleTuiSettingsPickerKey({ ...off, selectedIndex: offIndex }, { name: "enter" }).state!;
    expect(offActions.options.map((row) => row.label)).not.toContain("Refresh");

    expect(handleTuiSettingsPickerKey({ ...off, selectedIndex: offIndex }, { name: "r", ctrl: true }))
        .not.toHaveProperty("refreshCatalog");
    expect(handleTuiSettingsPickerKey({ ...on, selectedIndex: onIndex }, { name: "r", ctrl: true }))
        .toMatchObject({ refreshCatalog: "ollama" });
});

test("@core Refresh providers stays away when the only provider it would read is Off", () => {
    const pane = startTuiProviderPicker([{ ...PROVIDER_ROWS[2], enabled: false }]);

    expect(pane.options.map((row) => row.value))
        .not.toContain(TUI_REFRESH_PROVIDERS_VALUE);
});

test("@core one On provider keeps Refresh providers beside an Off one", () => {
    const pane = startTuiProviderPicker([
        { ...PROVIDER_ROWS[1], enabled: false },
        PROVIDER_ROWS[2],
    ]);

    expect(pane.options.map((row) => row.value))
        .toContain(TUI_REFRESH_PROVIDERS_VALUE);
});

test("@core the refresh sweep queues only providers that are on", () => {
    const pane = startTuiProviderPicker([
        { ...PROVIDER_ROWS[1], enabled: false },
        PROVIDER_ROWS[2],
    ]);

    expect(catalogRefreshSweepProviders(pane)).toEqual(["ollama"]);
});

test("the declare row survives a search that matches no provider", async () => {
    const pane = startTuiProviderPicker(PROVIDER_ROWS);

    const searched = updateTuiSettingsPickerSearch(pane, "zzz").state!;
    const filtered = { ...searched, selectedIndex: searched.options.length - 1 };

    // A search that found nothing is exactly when declaring is the next thing
    // to do, so the row stays and stays last.
    expect(filtered.options.map((option) => option.value))
        .toEqual([TUI_REFRESH_PROVIDERS_VALUE, TUI_DECLARE_PROVIDER_VALUE]);
    const frame = await pickerFrame(filtered, 151, 36);
    expect(frame).toMatch(/›\s+Add provider/);
    expect(frame).not.toContain("›+");
    expect(frame).not.toMatch(/\+\s+Add provider/);
    // The door it opens sits at the trailing edge, where every other pressable
    // thing on the card puts it, leaving the gutter to the cursor alone.
    expect(frame).toMatch(/Add provider….*›\s*$/m);
    expect(handleTuiSettingsPickerKey(filtered, { name: "enter" })
        .declareProvider).toBe(true);
});

test("ctrl+e in the model pane does not open providers", () => {
    // Ctrl+E means the conversation list everywhere; providers sit under Actions and Ctrl+P.
    const model = startTuiSettingsPicker(
        "model",
        "z-ai/glm-5.2",
        undefined,
        undefined,
        availableModels,
        undefined,
        "openrouter",
    );

    const transition = handleTuiSettingsPickerKey(model, {
        name: "e",
        ctrl: true,
    });

    expect(transition.openProviders).toBeUndefined();
    expect(transition.selection).toBeUndefined();
});

test("escape from the connect pane returns to the model pane it was opened over", () => {
    const model = startTuiSettingsPicker("model", undefined, undefined, undefined);
    const providers = withTuiPickerParent(
        startTuiProviderPicker(PROVIDER_ROWS),
        model,
    );

    expect(handleTuiSettingsPickerKey(providers, { name: "escape" }).state)
        .toBe(model);
});

test("Configure providers is a standalone card even when opened from a model pane", async () => {
    const providers = withTuiPickerParent(
        startTuiProviderPicker(PROVIDER_ROWS),
        modelPickerWithPool(),
    );
    const frame = await pickerFrame(providers);
    expect(frame).toContain("Configure providers");
    expect(frame).not.toContain("Select model");
    expect(frame).not.toContain("Providers Ctrl+E");
    expect(frame).not.toContain("⇥ tabs");
    expect(frame).not.toContain("Catalog");
    expect(frame).toContain("esc back");
    expect(frame).not.toContain("Ctrl+F…");
    expect(frame).toContain("OpenRouter");
    for (const shift of [false, true]) {
        const transition = handleTuiSettingsPickerKey(providers, { name: "tab", shift });
        expect(transition.state).toBe(providers);
        expect(transition.selection).toBeUndefined();
    }
    expect(handleTuiSettingsPickerKey(providers, { name: "escape" }).state).toBe(providers.parent);
});

test("the wheel moves the cursor, so enter still means the row on screen", () => {
    // The pane windows itself around selectedIndex. A wheel that slid the
    // window on its own would leave the highlight off screen, pointing at
    // something the user can no longer see.
    const state = modelPickerWithPool();
    const down = handleTuiSettingsPickerScroll(state, {
        direction: "down",
        delta: 3,
    });

    expect(down.handled).toBe(true);
    expect(down.state?.selectedIndex).toBe(
        Math.min(3, state.options.length - 1),
    );
    expect(handleTuiSettingsPickerScroll(down.state!, {
        direction: "up",
        delta: 3,
    }).state?.selectedIndex).toBe(
        Math.max(0, down.state!.selectedIndex - 3),
    );
});

test("the wheel stops at both ends and ignores a sideways scroll", () => {
    const state = modelPickerWithPool();

    expect(handleTuiSettingsPickerScroll(state, {
        direction: "up",
        delta: 40,
    }).state?.selectedIndex).toBe(0);
    expect(handleTuiSettingsPickerScroll(state, {
        direction: "down",
        delta: 400,
    }).state?.selectedIndex).toBe(state.options.length - 1);
    expect(handleTuiSettingsPickerScroll(state, {
        direction: "left",
        delta: 3,
    }).handled).toBe(false);
});

test("a trackpad delta below one row still moves a row", () => {
    // A scroll that moves nothing reads as a dead pane.
    expect(handleTuiSettingsPickerScroll(modelPickerWithPool(), {
        direction: "down",
        delta: 0.2,
    }).state?.selectedIndex).toBe(1);
});

test("the pane names the half-page keys where it names the others", async () => {
    // ctrl+d and ctrl+u are unfindable otherwise: nothing on screen says a
    // pane responds to them.
    expect(await pickerFrame(modelPickerWithPool())).toContain("Ctrl+D/U move");
});

test("a level listed twice is offered once", () => {
    const state = startTuiReasoningPicker(
        [
            { id: "high", label: "Extra High" },
            { id: "high", label: "High" },
            { id: "low", label: "Low" },
        ],
        undefined,
        "high",
    );

    expect(state.options.map((option) => option.value)).toEqual([
        "high",
        "low",
    ]);
    expect(state.options[0]?.label).toBe("Extra High");
});

test("choosing a model closes the pane, choosing a theme goes back to the menu", () => {
    const menu = startTuiSettingsMenu("settings");
    const modelPane = withTuiPickerParent(
        startTuiSettingsPicker("model", undefined, undefined, undefined),
        menu,
    );

    // Applying a model starts work that streams into the transcript, and a
    // modal left open would sit in front of it.
    expect(tuiPickerAfterSelection(
        { kind: "model", provider: "openrouter", model: "moonshotai/kimi-k3" },
        modelPane,
    )).toBeUndefined();
    const themePane = withTuiPickerParent(
        startTuiSettingsPicker("theme", undefined, undefined, "default"),
        menu,
    );
    expect(tuiPickerAfterSelection({ kind: "theme", theme: "orng" }, themePane))
        .toBe(menu);
});

test("pooling a row refreshes the open pane from the snapshot that comes back", () => {
    const state = handleTuiSettingsPickerKey(
        modelPickerWithPool([]),
        { name: "s", ctrl: true },
    );

    expect(state.state?.tab).toBe("all");
    expect(state.poolToggle).toEqual({
        action: "add",
        provider: "openrouter",
        model: "z-ai/glm-5.2",
    });

    const pooled = [{
        provider: "openrouter",
        model: "z-ai/glm-5.2",
        label: "GLM-5.2",
        available: true,
        verified: false,
        levels: [],
    }] as const;
    const synced = syncTuiModelPicker(state.state!, {
        provider: "openrouter",
        model: "z-ai/glm-5.2",
        availableModels,
        pooled,
    });

    // The row is pooled now, so ^s on it offers to take it back out.
    expect(synced.options[synced.selectedIndex]).toMatchObject({
        model: "z-ai/glm-5.2",
        pooledRank: 0,
    });
    expect(pickerFooter(synced)).toContain("unfavorite");
});

test("the footer sheds whole hints rather than splitting a chord from its label", () => {
    const state = modelPickerWithPool();
    const full = pickerFooter(state);
    const narrow = pickerFooter(state, 46);

    expect(full.length).toBeGreaterThan(narrow.length);
    expect(narrow.length).toBeLessThanOrEqual(46);
    for (const hint of narrow.split(" · ")) {
        expect(full).toContain(hint);
    }
    // Moving, choosing and leaving are what the pane is for, so they are the
    // last hints to go.
    expect(narrow).toContain("esc tabs");
});

test("ctrl+n asks to name a pooled row and does nothing on an unpooled one", () => {
    const pooled = modelPickerWithPool(
        pooledModels,
        "gpt-5.6-sol",
        "openai-codex",
    );

    expect(handleTuiSettingsPickerKey(pooled, { name: "n", ctrl: true }))
        .toEqual({
            state: pooled,
            handled: true,
            poolName: {
                provider: "openai-codex",
                model: "gpt-5.6-sol",
                label: "gpt-5.6-sol",
            },
        });

    const unpooled = modelPickerWithPool([], "moonshotai/kimi-k3");
    const refused = handleTuiSettingsPickerKey(unpooled, {
        name: "n",
        ctrl: true,
    });

    expect(refused.poolName).toBeUndefined();
    expect(refused.handled).toBe(true);
});

test("a named pool row reads by its name and keeps the model id on the row", async () => {
    const named = modelPickerWithPool(
        pooledModels.map((entry) =>
            entry.model === "gpt-5.6-sol"
                ? { ...entry, poolName: "frosty" }
                : entry
        ),
        "gpt-5.6-sol",
        "openai-codex",
    );
    const frame = await pickerFrame(named);

    expect(named.options[named.selectedIndex]?.label).toBe("frosty");
    expect(frame).toContain("frosty");
    expect(frame).toContain("gpt-5.6-sol");
    // Searching still finds the row by what the model is called.
    expect(named.options[named.selectedIndex]?.searchText)
        .toContain("gpt-5.6-sol");
});

test("the inspector offers naming on a pooled row only", async () => {
    const pooled = modelPickerWithPool(
        pooledModels,
        "gpt-5.6-sol",
        "openai-codex",
    );
    expect(await pickerFrame(pooled)).toMatch(/Name this model\s+Ctrl\+N/);

    const unpooled = modelPickerWithPool([], "moonshotai/kimi-k3");
    expect(await pickerFrame(unpooled)).not.toContain("Name this model");
});

test("an old session keeps the relative clock and puts its date in its own column", async () => {
    const state = startTuiSessionPicker([
        {
            ...session("ancient", "idle"),
            title: "Left alone for weeks",
            updated_at: "2026-06-12T21:00:00.000Z",
        },
    ], undefined, false, new Date("2026-07-20T21:00:00.000Z"));

    const rendered = await pickerFrame(state);
    const row = rendered.split("\n").find((line) => line.includes("Left alone")) ?? "";
    expect(row.trimStart().startsWith("38d ago")).toBe(true);
    expect(row.indexOf("Jun 12")).toBeGreaterThan(row.indexOf("alpha"));
});

test("a session row reports its transcript size beside the workspace", async () => {
    const state = startTuiSessionPicker([
        {
            ...session("small", "idle"),
            title: "Barely started",
            size_bytes: 4_200,
        },
        {
            ...session("large", "idle"),
            title: "Ran for weeks",
            size_bytes: 3_500_000,
        },
        {
            ...session("gone", "idle"),
            title: "File went missing",
        },
    ], undefined, false, new Date("2026-07-20T21:00:00.000Z"));

    const rows = (await pickerFrame(state)).split("\n");
    const rowFor = (title: string): string =>
        rows.find((line) => line.includes(title)) ?? "";
    expect(rowFor("Barely started")).toContain("4K");
    expect(rowFor("Ran for weeks")).toContain("3.5M");
    // An unstattable session still lists, with the workspace column alone.
    expect(rowFor("File went missing")).not.toBe("");
    expect(rowFor("File went missing")).not.toMatch(/\d[BKM]\s/);
});

test("the reviewer menu shows what each slot resolves to", () => {
    const unset = startTuiReviewerMenu();
    expect(unset.options.map((option) => option.description)).toEqual([
        "the agent's own model",
        "not set",
    ]);

    const set = startTuiReviewerMenu({
        mode: "fixed",
        primary: { provider: "openrouter", model: "haiku" },
        fallback: { model: "sonnet" },
    });
    expect(set.options.map((option) => option.description)).toEqual([
        "haiku · openrouter",
        "sonnet",
    ]);
});

test("the reviewer picker offers a clear row above every pooled model", () => {
    const pooled = [
        {
            provider: "openrouter",
            model: "haiku",
            label: "Haiku",
            available: true,
            verified: true,
        },
    ] as unknown as readonly PooledModel[];
    const picker = startTuiReviewerPicker("fallback", pooled, {
        provider: "openrouter",
        model: "haiku",
    });

    expect(picker.options.map((option) => option.value)).toEqual([
        REVIEWER_CLEAR_VALUE,
        "openrouter/haiku",
    ]);
    expect(picker.selectedIndex).toBe(1);
    expect(handleTuiSettingsPickerKey(picker, { name: "enter" }).selection)
        .toEqual({
            kind: "reviewer",
            slot: "fallback",
            provider: "openrouter",
            model: "haiku",
        });
});

test("choosing the clear row returns the slot with no model", () => {
    const picker = startTuiReviewerPicker("primary");
    expect(handleTuiSettingsPickerKey(picker, { name: "enter" }).selection)
        .toEqual({ kind: "reviewer", slot: "primary" });
});

test("ctrl+shift+n on the connect pane asks for the declaration form", () => {
    // The form ends in a write to config.json, so the pane reports the request
    // and the client that owns the file answers.
    const pane = startTuiProviderPicker(PROVIDER_ROWS);

    const transition = handleTuiSettingsPickerKey(pane, {
        name: "n",
        ctrl: true,
        shift: true,
    });

    expect(transition.handled).toBe(true);
    expect(transition.declareProvider).toBe(true);
    expect(transition.state).toBe(pane);
});

test("the connect pane offers declaring on every row", () => {
    const pane = startTuiProviderPicker(PROVIDER_ROWS);

    expect(pickerFooter({ ...pane, selectedIndex: 0 })).toContain("add provider");
    expect(pickerFooter({ ...pane, selectedIndex: 1 })).toContain("add provider");
});

test("the declaration form opens on the name, ready to type", () => {
    const form = startTuiProviderForm();

    expect(form.field).toBe("id");
    expect(form.id).toBe("");
    expect(form.protocol).toBe("openai-chat");
    expect(form.credential).toBe("api_key");
});

test("provider text fields use the native editor cursor", async () => {
    const setup = await createTestRenderer({ width: 100, height: 24 });
    const view = createTuiProviderFormView(setup.renderer);
    setup.renderer.root.add(view.surface);
    view.surface.visible = true;
    let form = startTuiProviderForm();
    view.update(form);
    view.focus();
    try {
        for (const character of "gateway") {
            form = view.handleKey(form, {
                name: character,
                sequence: character,
            }).state!;
            view.update(form);
        }
        form = view.handleKey(form, { name: "left" }).state!;
        form = view.handleKey(form, { name: "left" }).state!;
        form = view.handleKey(form, { name: "x", sequence: "x" }).state!;
        view.update(form);
        expect(form.id).toBe("gatewxay");

        form = view.handleKey(form, { name: "down" }).state!;
        view.update(form);
        expect(setup.renderer.currentFocusedRenderable?.id)
            .toBe("provider-form-id-editor");
        view.focus();
        expect(setup.renderer.currentFocusedRenderable?.id)
            .toBe("provider-form-base_url-editor");
        form = view.handleKey(form, { name: "h", sequence: "h" }).state!;
        view.update(form);

        expect(form.field).toBe("base_url");
        expect(form.baseUrl).toBe("h");
        expect(setup.renderer.currentFocusedRenderable?.id)
            .toBe("provider-form-base_url-editor");
        expect(view.box.findDescendantById("provider-form-base_url-editor"))
            .toBeInstanceOf(TextareaRenderable);
    } finally {
        setup.renderer.destroy();
    }
});

test("the choice fields toggle rather than take text", () => {
    let form = startTuiProviderForm();
    form = { ...form, field: "protocol" };
    form = handleTuiProviderFormKey(form, { name: "right" }).state!;
    expect(form.protocol).toBe("anthropic-messages");

    form = { ...form, field: "credential" };
    form = handleTuiProviderFormKey(form, { name: "space" }).state!;
    expect(form.credential).toBe("none");

    const typed = handleTuiProviderFormKey(form, { name: "x", sequence: "x" });
    expect(typed.handled).toBe(true);
    expect(typed.state?.credential).toBe("none");
});

test("a paste lands in the focused text field", () => {
    const form = handleTuiProviderFormPaste(
        { ...startTuiProviderForm(), field: "base_url" },
        "https://gateway.example/v1\n",
    );

    expect(form.baseUrl).toBe("https://gateway.example/v1");
});

test("a finished form submits the declaration", () => {
    const form: TuiProviderFormState = {
        ...startTuiProviderForm(),
        id: "gateway",
        baseUrl: "https://gateway.example/v1",
        field: "credential",
    };

    const transition = handleTuiProviderFormKey(form, { name: "enter" });

    expect(transition.state).toBeUndefined();
    expect(transition.submitted).toEqual({
        id: "gateway",
        declaration: {
            protocol: "openai-chat",
            base_url: "https://gateway.example/v1",
            credential: "api_key",
        },
    });
});

test("a shipped provider can be connected with an endpoint override", () => {
    const form: TuiProviderFormState = {
        ...startTuiProviderForm(),
        id: "openrouter",
        baseUrl: "https://gateway.example/v1",
    };

    const transition = handleTuiProviderFormKey(form, { name: "enter" });

    expect(transition.submitted?.id).toBe("openrouter");
    expect(transition.submitted?.shipped).toBe(true);
});

test("a provider id that is not a safe lowercase slug is refused", () => {
    const form: TuiProviderFormState = {
        ...startTuiProviderForm(),
        id: "./../../config",
        baseUrl: "https://gateway.example/v1",
    };

    const transition = handleTuiProviderFormKey(form, { name: "enter" });

    expect(transition.submitted).toBeUndefined();
    expect(transition.state?.field).toBe("id");
    expect(transition.state?.error).toContain("lowercase letters");
});

test("an empty base URL is refused and lands the cursor on it", () => {
    const form: TuiProviderFormState = {
        ...startTuiProviderForm(),
        id: "gateway",
    };

    const transition = handleTuiProviderFormKey(form, { name: "enter" });

    expect(transition.submitted).toBeUndefined();
    expect(transition.state?.field).toBe("base_url");
});

test("editing clears a refusal", () => {
    const refused: TuiProviderFormState = {
        ...startTuiProviderForm(),
        id: "openrouter",
        error: "openrouter is a provider Vera ships",
    };

    const transition = handleTuiProviderFormKey(refused, {
        name: "x",
        sequence: "x",
    });

    expect(transition.state?.error).toBeUndefined();
});

test("escape closes the form without a declaration", () => {
    const transition = handleTuiProviderFormKey(startTuiProviderForm(), {
        name: "escape",
    });

    expect(transition.handled).toBe(true);
    expect(transition.state).toBeUndefined();
    expect(transition.submitted).toBeUndefined();
});

const providerFormRowText = (row: StyledText | undefined): string =>
    (row?.chunks ?? []).map((chunk) => chunk.text).join("");

test("the form draws a key row while the credential is a key", () => {
    const rows = tuiProviderFormRows({
        ...startTuiProviderForm(),
        id: "gateway",
        baseUrl: "https://gateway.example/v1",
    });

    expect(rows).toHaveLength(5);
    expect(providerFormRowText(rows[0])).toContain("gateway");
    expect(providerFormRowText(rows[1])).toContain(
        "https://gateway.example/v1",
    );
    expect(providerFormRowText(rows[2])).toContain("OpenAI chat");
    expect(providerFormRowText(rows[3])).toContain("API key");
    expect(providerFormRowText(rows[3])).toContain("No key");
    expect(providerFormRowText(rows[4])).toContain("Key");
});

test("the credential row marks both choices without color", () => {
    let form: TuiProviderFormState = {
        ...startTuiProviderForm(),
        field: "credential",
    };
    let row = providerFormRowText(tuiProviderFormRows(form)[3]);
    expect(row).toContain("● API key");
    expect(row).toContain("○ No key");

    form = handleTuiProviderFormKey(form, { name: "right" }).state!;
    row = providerFormRowText(tuiProviderFormRows(form)[3]);
    expect(row).toContain("○ API key");
    expect(row).toContain("● No key");
});

test("the provider form visibly offers no-key authentication", async () => {
    const setup = await createTestRenderer({ width: 100, height: 24 });
    const view = createTuiProviderFormView(setup.renderer);
    setup.renderer.root.add(view.surface);
    view.surface.visible = true;
    let form: TuiProviderFormState = {
        ...startTuiProviderForm(),
        id: "custom-local",
        baseUrl: "http://127.0.0.1:11435/v1",
        field: "credential",
    };
    view.update(form);
    view.focus();
    try {
        await setup.flush();
        let frame = setup.captureCharFrame();
        expect(frame).toContain("› Credential  ● API key   ○ No key");
        expect(frame).toContain("←→ change");

        form = view.handleKey(form, { name: "right" }).state!;
        view.update(form);
        await setup.flush();
        frame = setup.captureCharFrame();
        expect(frame).toContain("› Credential  ○ API key   ● No key");
        expect(frame).not.toContain("Key           paste or type");
    } finally {
        setup.renderer.destroy();
    }
});

test("the key row leaves the form when the credential does", () => {
    let form = startTuiProviderForm();
    expect(tuiProviderFormFields(form)).toContain("api_key");

    form = { ...form, field: "credential" };
    form = handleTuiProviderFormKey(form, { name: "space" }).state!;

    expect(form.credential).toBe("none");
    expect(tuiProviderFormFields(form)).not.toContain("api_key");
    expect(tuiProviderFormRows(form)).toHaveLength(4);

    form = handleTuiProviderFormKey(form, { name: "space" }).state!;
    expect(tuiProviderFormFields(form)).toContain("api_key");
});

test("the entered key is drawn in the clear while it is being edited", () => {
    let form: TuiProviderFormState = {
        ...startTuiProviderForm(),
        field: "api_key",
    };
    form = handleTuiProviderFormPaste(form, "sk-live-secret");

    expect(form.apiKey).toBe("sk-live-secret");
    // A paste that arrived short has to be visible while it can still be
    // fixed, which dots would hide.
    const drawn = tuiProviderFormRows(form).map(providerFormRowText).join("\n");
    expect(drawn).toContain("sk-live-secret");
    expect(drawn).not.toContain("•");
});

test("an empty field draws its placeholder softened, not as a value", () => {
    const name = tuiProviderFormRows(startTuiProviderForm())[0]!;

    expect(providerFormRowText(name)).toContain("my-endpoint");
    const placeholder = name.chunks.find((chunk) =>
        chunk.text.includes("my-endpoint")
    );
    expect(placeholder?.attributes ?? 0).not.toBe(0);
    const filled = tuiProviderFormRows({
        ...startTuiProviderForm(),
        id: "gateway",
    })[0]!;
    const value = filled.chunks.find((chunk) => chunk.text.includes("gateway"));
    expect(value?.attributes ?? 0).toBe(0);
});

test("turning the credential off drops the key that was typed", () => {
    let form: TuiProviderFormState = {
        ...startTuiProviderForm(),
        apiKey: "sk-live-secret",
        field: "credential",
    };
    form = handleTuiProviderFormKey(form, { name: "space" }).state!;

    expect(form.apiKey).toBe("");
});

test("tab and shift+tab walk the fields and wrap both ways", () => {
    let form = startTuiProviderForm();
    const seen: string[] = [];
    for (let step = 0; step < 5; step += 1) {
        form = handleTuiProviderFormKey(form, { name: "tab" }).state!;
        seen.push(form.field);
    }

    expect(seen).toEqual([
        "base_url",
        "protocol",
        "credential",
        "api_key",
        "id",
    ]);

    form = handleTuiProviderFormKey(form, { name: "tab", shift: true }).state!;
    expect(form.field).toBe("api_key");
    form = handleTuiProviderFormKey(form, { name: "backtab" }).state!;
    expect(form.field).toBe("credential");
});

test("tab skips the hidden key field", () => {
    let form: TuiProviderFormState = {
        ...startTuiProviderForm(),
        credential: "none",
        field: "credential",
    };
    form = handleTuiProviderFormKey(form, { name: "tab" }).state!;

    expect(form.field).toBe("id");
});

test("a refused save keeps every other typed value and names the field", () => {
    const form: TuiProviderFormState = {
        ...startTuiProviderForm(),
        id: "gateway",
        apiKey: "sk-live-secret",
        field: "api_key",
    };

    const transition = handleTuiProviderFormKey(form, { name: "enter" });

    expect(transition.submitted).toBeUndefined();
    expect(transition.state?.field).toBe("base_url");
    expect(transition.state?.error).toContain("Not a valid URL");
    expect(transition.state?.error).toEndWith("Your input is preserved");
    expect(transition.state?.error).not.toContain("sk-live-secret");
    expect(transition.state?.id).toBe("gateway");
    expect(transition.state?.apiKey).toBe("sk-live-secret");
});

test("a filled form submits the declaration and the key together", () => {
    const form: TuiProviderFormState = {
        ...startTuiProviderForm(),
        id: "gateway",
        baseUrl: "https://gateway.example/v1",
        apiKey: "sk-live-secret",
        field: "api_key",
    };

    const transition = handleTuiProviderFormKey(form, { name: "enter" });

    expect(transition.state).toBeUndefined();
    expect(transition.submitted).toEqual({
        id: "gateway",
        declaration: {
            protocol: "openai-chat",
            base_url: "https://gateway.example/v1",
            credential: "api_key",
        },
        apiKey: "sk-live-secret",
    });
});

test("a keyless declaration submits without a key", () => {
    const form: TuiProviderFormState = {
        ...startTuiProviderForm(),
        id: "gateway",
        baseUrl: "https://gateway.example/v1",
        credential: "none",
    };

    const transition = handleTuiProviderFormKey(form, { name: "enter" });

    expect(transition.submitted?.apiKey).toBeUndefined();
});


test("provider Enter offers its actions without starting any of them", async () => {
    for (const provider of ["gemini", "openrouter", "ollama"]) {
        // Only a provider that has answered is past the point of connecting.
        const connected = provider === "ollama";
        const pane = startTuiProviderPicker(PROVIDER_ROWS, { selected: provider });
        const opened = handleTuiSettingsPickerKey(pane, { name: "enter" });
        const actions = opened.state as TuiSettingsPickerState;
        expect(actions.kind).toBe("provider_actions");
        expect(actions.options.map((row) => row.label)).toEqual(
            provider === "ollama" ? ["Edit", "Turn off", "Refresh"]
                : provider === "gemini" ? ["Connect", "Edit", "Turn off", "Refresh"]
                : ["Connect", "Edit", "Refresh"],
        );
        expect(opened.selection).toBeUndefined();
        expect(opened).not.toHaveProperty("refreshCatalog");
        expect(pickerFooter(pane)).toContain("⏎ actions");
        expect(handleTuiSettingsPickerKey(actions, { name: "escape" }).state).toBe(pane);
        const at = (index: number): TuiSettingsPickerState => ({ ...actions, selectedIndex: index });
        const editIndex = connected ? 0 : 1;
        const edit = handleTuiSettingsPickerKey(at(editIndex), { name: "enter" });
        expect(edit).toMatchObject(provider === "gemini"
            ? { editProvider: provider, state: pane }
            : { editEndpoint: provider, state: pane });
        const refresh = handleTuiSettingsPickerKey(
            at(actions.options.findIndex((row) => row.value === "refresh")),
            { name: "enter" },
        );
        expect(refresh).toMatchObject({ refreshCatalog: provider, state: pane });
        expect(refresh.selection).toBeUndefined();
        const frame = await pickerFrame(actions, 100, 30);
        expect(frame).toContain("Edit");
        expect(frame).toContain("Refresh");
        expect(frame).toContain("esc back");
    }
});

test("a provider that has never answered is connected from its actions, not its endpoint form", () => {
    const pane = startTuiProviderPicker(PROVIDER_ROWS, { selected: "openrouter" });
    const actions = handleTuiSettingsPickerKey(pane, { name: "enter" }).state!;

    expect(actions.options[0]?.label).toBe("Connect");
    expect(handleTuiSettingsPickerKey(actions, { name: "enter" })).toMatchObject({
        selection: { kind: "provider", providerId: "openrouter" },
        state: pane,
    });
});

test("fixed subscription endpoints retain reconnect without unsupported actions", () => {
    const pane = startTuiProviderPicker(PROVIDER_ROWS, { selected: "openai-codex" });
    const actions = handleTuiSettingsPickerKey(pane, { name: "enter" }).state!;
    expect(actions.options.map((row) => row.label)).toEqual(["Reconnect", "Turn off"]);
    expect(handleTuiSettingsPickerKey(actions, { name: "enter" })).toMatchObject({
        state: pane, selection: { kind: "provider", providerId: "openai-codex" },
    });
});

test("a subscription that is not connected offers Connect alone, not Reconnect too", () => {
    const rows = PROVIDER_ROWS.map((row) => row.id === "openai-codex"
        ? { ...row, hasCredential: false, connected: false, answerState: undefined }
        : row);
    const pane = startTuiProviderPicker(rows, { selected: "openai-codex" });
    const actions = handleTuiSettingsPickerKey(pane, { name: "enter" }).state!;
    expect(actions.options.map((row) => row.label)).toEqual(["Connect"]);
});

test("a shipped row's endpoint opens on the chord, and Codex's does not", () => {
    const pane = startTuiProviderPicker(PROVIDER_ROWS, { selected: "ollama" });
    const chord = { name: "r", ctrl: true, shift: true };

    const moved = handleTuiSettingsPickerKey(pane, chord);
    expect("editEndpoint" in moved ? moved.editEndpoint : undefined)
        .toBe("ollama");
    expect(pickerFooter(pane)).toContain("endpoint");

    // The direct chord reaches the same form as the Edit action.
    const declared = handleTuiSettingsPickerKey(
        startTuiProviderPicker(PROVIDER_ROWS, { selected: "gemini" }),
        chord,
    );
    expect("editProvider" in declared ? declared.editProvider : undefined)
        .toBe("gemini");

    const fixed = startTuiProviderPicker(PROVIDER_ROWS, {
        selected: "openai-codex",
    });
    const refused = handleTuiSettingsPickerKey(fixed, chord);
    expect("editEndpoint" in refused ? refused.editEndpoint : undefined)
        .toBeUndefined();
    expect(pickerFooter(fixed)).not.toContain("endpoint");
});

test("a shipped provider's form asks for the endpoint, its fixed protocol, and the key", () => {
    const form = startTuiProviderForm(undefined, {
        id: "cerebras",
        baseUrl: "https://api.cerebras.ai/v1",
        protocol: "openai-chat",
        credential: "api_key",
        shipped: true,
    });

    expect(tuiProviderFormFields(form)).toEqual(["base_url", "protocol", "api_key"]);

    const saved = handleTuiProviderFormKey(
        { ...form, baseUrl: "https://eu.cerebras.example/v1" },
        { name: "return" },
    );
    // The name is a provider Vera ships, which the declaration form refuses
    // and this one is for.
    expect(saved.submitted?.id).toBe("cerebras");
    expect(saved.submitted?.shipped).toBe(true);
    expect(saved.submitted?.declaration.base_url)
        .toBe("https://eu.cerebras.example/v1");

    // An emptied URL is the way back to the host Vera ships, which a shipped
    // provider always has and a declared one never does.
    const restored = handleTuiProviderFormKey(
        { ...form, baseUrl: "" },
        { name: "return" },
    );
    expect(restored.submitted?.restore).toBe(true);
});

test("a shipped provider's protocol row does not toggle", () => {
    const form = startTuiProviderForm(undefined, {
        id: "openai",
        baseUrl: "https://api.openai.com/v1",
        protocol: "openai-responses",
        credential: "api_key",
        shipped: true,
    });

    const toggled = handleTuiProviderFormKey(
        { ...form, field: "protocol" },
        { name: "right" },
    );

    expect(toggled.state?.protocol).toBe("openai-responses");
});

test("a shipped provider's save carries its definition protocol", () => {
    const form: TuiProviderFormState = {
        ...startTuiProviderForm(undefined, {
            id: "openai",
            baseUrl: "https://api.openai.com/v1",
            protocol: "openai-chat",
            credential: "api_key",
            shipped: true,
        }),
        field: "api_key",
    };

    const saved = handleTuiProviderFormKey(form, { name: "return" });

    expect(saved.submitted?.declaration.protocol).toBe("openai-responses");
});

test("renaming a shipped provider to a custom id resets its protocol", () => {
    const form: TuiProviderFormState = {
        ...startTuiProviderForm(),
        id: "openai",
        shipped: true,
        protocol: "openai-responses",
        field: "id",
    };

    const renamed = handleTuiProviderFormKey(form, { name: "x", sequence: "x" });

    expect(renamed.state?.id).toBe("openaix");
    expect(renamed.state?.shipped).toBe(false);
    expect(renamed.state?.protocol).toBe("openai-chat");
});

test("the edit form opens filled in and a rename says what it replaces", () => {
    const form = startTuiProviderForm(undefined, {
        id: "gemini",
        baseUrl: "https://example.test/v1",
        protocol: "openai-chat",
        credential: "api_key",
        apiKey: "stored-key",
    });

    // The cursor skips the name, since the field a user came to change is the
    // one they could not reach before.
    expect(form.field).toBe("base_url");
    expect(form.editing).toBe("gemini");

    const saved = handleTuiProviderFormKey(form, { name: "return" });
    expect(saved.submitted?.id).toBe("gemini");
    expect(saved.submitted?.apiKey).toBe("stored-key");
    expect(saved.submitted?.replaces).toBeUndefined();

    const renamed = handleTuiProviderFormKey(
        { ...form, id: "gemini-eu" },
        { name: "return" },
    );
    expect(renamed.submitted?.id).toBe("gemini-eu");
    expect(renamed.submitted?.replaces).toBe("gemini");
});

test("the defaults pane offers a way to the collection it draws from", () => {
    const pane = startTuiModelAssignmentPicker("reviewer", "Classifier", "the heaviest job", []);
    // Nothing kept yet is the case that used to dead-end: one row that unsets
    // the default, and nothing saying where a model would come from.
    const browse = pane.options.at(-1);
    expect(browse?.value).toBe(MODEL_ASSIGNMENT_BROWSE_VALUE);
    const selected = handleTuiSettingsPickerKey(
        { ...pane, selectedIndex: pane.options.length - 1 },
        { name: "enter" },
    ).selection;
    expect(selected).toEqual({ kind: "model_assignment_browse" });
});

test("the compaction picker marks the bound model as assigned", async () => {
    const assignedRef = "openai-codex/gpt-5.6-sol";
    const pane = startTuiModelAssignmentPicker(
        "compaction",
        "compaction",
        "summarising a session that has run long",
        pooledModels,
        [assignedRef],
    );
    expect(pane.options.find((option) => option.value === assignedRef))
        .toMatchObject({
            description: "openai-codex",
            rowMeta: [{ text: "assigned 1", tone: "positive" }],
        });
    const frame = await pickerFrame(pane);
    expect(frame).toContain("assigned 1");
});

test("the subagent picker separates assigned, available, and parent fallback", async () => {
    const assignedRef = "openai-codex/gpt-5.6-sol";
    const availableRef = "openrouter/z-ai/glm-5.2";
    const parentRef = "openrouter/google/gemini-3.1-pro-preview";
    const pane = startTuiModelAssignmentPicker(
        "subagents",
        "subagents",
        "delegated work",
        pooledModels.map((row) => ({ ...row, available: true })),
        [assignedRef],
        false,
        { provider: "openrouter", model: "google/gemini-3.1-pro-preview" },
    );

    expect(pane.title).toBe("Subagent models");
    expect(pane.options.some((option) => option.label === "Not set")).toBe(false);
    expect(pane.options.find((option) => option.value === assignedRef))
        .toMatchObject({
            label: "1. GPT-5.6-Sol",
            group: "Assigned · fallback order",
        });
    expect(pane.options.find((option) => option.value === availableRef))
        .toMatchObject({ group: "Connected models" });
    expect(pane.options.find((option) =>
        option.value === MODEL_ASSIGNMENT_SELF_VALUE))
        .toMatchObject({
            label: "Spawning session model",
            description: "off · on by default",
            card: true,
            rowMeta: `currently ${parentRef}`,
            group: "Parent model fallback",
        });

    const frame = await pickerFrame(pane);
    expect(frame).toContain("Assigned · fallback order");
    expect(frame).toContain("Connected models");
    expect(frame).toContain("Parent model fallback");
    expect(frame).toContain(`currently ${parentRef}`);
    expect(frame).not.toContain("currently openrouter/google/…");
    expect(frame).toContain("Search");
});

test("the subagent picker lists favorites first among connected models", () => {
    const rows = pooledModels.map((row) => ({ ...row, available: true }));
    const favoriteRef = `${rows.at(-1)!.provider}/${rows.at(-1)!.model}`;
    const pane = startTuiModelAssignmentPicker(
        "subagents", "subagents", "delegated work", rows, [], false,
        undefined, undefined, false, new Set([favoriteRef]),
    );
    const connected = pane.options.filter((option) => option.group === "Connected models");

    expect(connected[0]).toMatchObject({ value: favoriteRef, rowMeta: "favorite" });
    expect(connected.slice(1).some((option) => option.rowMeta === "favorite")).toBe(false);
});

test("Enter assigns, removes, or toggles in the subagent picker", () => {
    const assignedRef = "openai-codex/gpt-5.6-sol";
    const pane = startTuiModelAssignmentPicker(
        "subagents",
        "subagents",
        "delegated work",
        pooledModels.map((row) => ({ ...row, available: true })),
        [assignedRef],
        false,
        { provider: "openrouter", model: "z-ai/glm-5.2" },
    );

    expect(handleTuiSettingsPickerKey(pane, { name: "return" }).selection)
        .toEqual({
            kind: "model_assignment",
            assignment: "subagents",
            provider: "openai-codex",
            model: "gpt-5.6-sol",
            remove: true,
        });
    expect(pickerFooter(pane)).toContain("⏎ remove");

    const availableIndex = pane.options.findIndex((option) =>
        option.value === "openrouter/z-ai/glm-5.2");
    const addPane = { ...pane, selectedIndex: availableIndex };
    expect(handleTuiSettingsPickerKey(addPane, { name: "return" }).selection)
        .toEqual({
            kind: "model_assignment",
            assignment: "subagents",
            provider: "openrouter",
            model: "z-ai/glm-5.2",
        });
    expect(pickerFooter(addPane)).toContain("⏎ assign");
    expect(pickerFooter(addPane)).not.toContain("p assign");

    const parentIndex = pane.options.findIndex((option) =>
        option.value === MODEL_ASSIGNMENT_SELF_VALUE);
    const parentPane = { ...pane, selectedIndex: parentIndex };
    expect(handleTuiSettingsPickerKey(parentPane, { name: "return" }).selection)
        .toEqual({
            kind: "model_assignment",
            assignment: "subagents",
            allowSelf: true,
        });
    expect(pickerFooter(parentPane)).toContain("⏎ toggle");

    expect(handleTuiSettingsPickerKey(addPane, { name: "p" }).selection)
        .toBeUndefined();
});

test("typing filters the subagent picker and Enter assigns the filtered row", () => {
    const pane = startTuiModelAssignmentPicker(
        "subagents",
        "subagents",
        "delegated work",
        pooledModels.map((row) => ({ ...row, available: true })),
        ["openai-codex/gpt-5.6-sol"],
        false,
        { provider: "openrouter", model: "z-ai/glm-5.2" },
    );
    expect(pickerIsSearchable(pane)).toBe(true);

    const searched = updateTuiSettingsPickerSearch(pane, "glm").state!;
    expect(searched.query).toBe("glm");
    expect(searched.options.map((option) => option.value))
        .toEqual(["openrouter/z-ai/glm-5.2"]);
    expect(handleTuiSettingsPickerKey(searched, { name: "return" }).selection)
        .toEqual({
            kind: "model_assignment",
            assignment: "subagents",
            provider: "openrouter",
            model: "z-ai/glm-5.2",
        });

    const escaped = handleTuiSettingsPickerKey(
        withTuiPickerParent(searched, pane),
        { name: "escape" },
    );
    expect(escaped.state).toBe(pane);
});

test("the subagent assignment says Not set only while its model list is empty", () => {
    const pane = startTuiModelAssignmentPicker(
        "subagents",
        "subagents",
        "delegated work",
        pooledModels,
        [],
        true,
        { provider: "openrouter", model: "z-ai/glm-5.2" },
    );

    expect(pane.options[0]).toMatchObject({
        label: "Not set",
        description: "no assigned models · parent fallback only",
        group: "Assigned · fallback order",
    });
});

test("the Defaults row reports the subagent assignment instead of generic set", () => {
    const assigned = {
        provider: "openrouter",
        model: "openai/gpt-5.6-luna",
        name: "luna",
    } as const;
    const row = (declared: readonly (typeof assigned)[]) => ({
        assignment: "subagents" as const,
        label: "subagents",
        intent: "delegated work, in fallback order",
        bound: declared.length > 0,
        declared,
        models: declared,
        source: "assignment" as const,
        allowSelf: false,
    });

    expect(tuiModelAssignmentOptions([row([assigned])])[2]?.description)
        .toBe("1 · openai/gpt-5.6-luna");
    expect(tuiModelAssignmentOptions([row([])])[2]?.description)
        .toBe("not set");
    expect(tuiModelAssignmentOptions([{
        ...row([]),
        bound: true,
        allowSelf: true,
    }])[2]?.description).toBe("parent fallback");

    const fallback = { ...row([]), allowSelf: true };
    expect(assignmentStatusWord(fallback)).toBe("parent fallback");
    expect(assignmentRunsFact(fallback)).toBe("parent model");
    expect(assignmentFacts(fallback).find(([label]) => label === "If unset")?.[1])
        .toBe("parent model");
    expect(assignmentNote(fallback)).toContain("spawning session's model");
    expect(assignmentRunsFact(row([]))).toBe("not configured");
    expect(assignmentNote(row([]))).toContain("spawns are refused");
});

test("the model picker names the context ceiling by the session's role", () => {
    const contextRow = (scope: "coordinator" | "global", limit?: number) =>
        tuiModelAssignmentOptions([], undefined, undefined, limit, scope)
            .find((option) => option.value === CONTEXT_LIMIT_VALUE);

    expect(contextRow("global", 131_072)).toMatchObject({
        group: "Global",
        detailTitle: "context limit",
    });
    expect(contextRow("global", 131_072)?.note).toContain("global ceiling");
    expect(contextRow("coordinator")).toMatchObject({
        group: "Coordinator",
        detailTitle: "coordinator context limit",
    });
    expect(contextRow("coordinator")?.note).toContain("coordinator ceiling");
    expect(contextRow("coordinator")?.detailFacts)
        .toContainEqual(["Limit", "Auto (project default)"]);
});

test("the verify-favorites action asks how much of the collection it covers", () => {
    const actions = switchedModelTab(pickerWithActions(), "actions");
    const selectedIndex = actions.options.findIndex((option) =>
        option.label === "Verify favorites"
    );
    const transition = handleTuiSettingsPickerKey(
        { ...actions, selectedIndex },
        { name: "enter" },
    );
    expect(transition.handled).toBe(true);
    expect(transition.poolVerifySweep).toBe(true);
});

test("the sweep scope pane offers the cheaper answer first", () => {
    const pane = startTuiPoolVerifyScopePicker(2, 9);
    expect(pane.options.map((option) => option.label)).toEqual([
        "Only the ones never probed (2)",
        "Everything in your favorites (9)",
    ]);
    // Nothing left unprobed makes the first row a no-op, so the cursor starts
    // on the one that would actually do something.
    expect(pane.selectedIndex).toBe(0);
    expect(startTuiPoolVerifyScopePicker(0, 9).selectedIndex).toBe(1);
    expect(
        handleTuiSettingsPickerKey(pane, { name: "enter" }).selection,
    ).toEqual({ kind: "pool_verify_scope", onlyUnverified: true });
});

function pickerWithActions() {
    return {
        ...modelPickerWithPool(),
        actionOptions: tuiModelActionOptions(["openrouter"], { hasPool: true }),
    } as TuiSettingsPickerState;
}

test("the Actions tab lists what the pane can do in words", () => {
    const actions = switchedModelTab(pickerWithActions(), "actions");

    expect(actions.options.map((option) => option.label)).toEqual([
        "Refresh model catalog from providers",
        "Verify favorites",
        "Show or hide the rarely used models",
        "Connect, edit or forget a provider",
    ]);
    // The chord sits on the row, so the tab teaches the key rather than
    // replacing it.
    expect(actions.options[0]?.description).toBe(
        tuiKeyHint("refresh_catalog").split(" ")[0],
    );
});

test("an action is found by word from the model list, above the models", () => {
    const state = updateTuiSettingsPickerSearch(
        pickerWithActions(),
        "refresh",
    ).state!;

    // Searching the shortlist narrows models. Actions are not models, so they
    // never appear in the column and never bring a heading with them.
    const labels = state.options.map((option) => option.label);
    expect(labels).not.toContain("Actions");
    expect(labels).not.toContain("Refresh model catalog from providers");
});

test("the refresh row asks which providers before asking any", () => {
    const actions = switchedModelTab(pickerWithActions(), "actions");
    const transition = handleTuiSettingsPickerKey(actions, { name: "return" });

    // Not a refresh yet: the row opens the question of scope, and the answer
    // to that is what spends the calls.
    expect(transition.refreshCatalogScope).toBe(true);
    expect(transition.refreshCatalog).toBeUndefined();
    expect(transition.selection).toBeUndefined();
});

test("the refresh scope pane leads with every provider and its size", () => {
    const scope = startTuiCatalogRefreshScopePicker([
        { name: "cerebras", models: 12 },
        { name: "openrouter", models: 348 },
    ]);

    expect(scope.options.map((option) => option.label)).toEqual([
        "Every provider (2)",
        "cerebras",
        "openrouter",
    ]);
    expect(scope.options[0]?.description).toBe("360 in their catalogs");
    expect(scope.selectedIndex).toBe(0);
});

test("one provider gets no every-provider row", () => {
    const scope = startTuiCatalogRefreshScopePicker([
        { name: "openrouter", models: 348 },
    ]);

    expect(scope.options.map((option) => option.label)).toEqual(["openrouter"]);
});

test("a scope answer names the providers to ask, and all names none", () => {
    const scope = startTuiCatalogRefreshScopePicker([
        { name: "cerebras", models: 12 },
        { name: "openrouter", models: 348 },
    ]);

    expect(handleTuiSettingsPickerKey(scope, { name: "return" }).selection)
        .toEqual({
            kind: "catalog_refresh_scope",
            providers: ["cerebras", "openrouter"],
        });
    expect(
        handleTuiSettingsPickerKey(
            { ...scope, selectedIndex: 2 },
            { name: "return" },
        ).selection,
    ).toEqual({ kind: "catalog_refresh_scope", providers: ["openrouter"] });
});

test("the providers row opens the provider pane", () => {
    let actions = switchedModelTab(pickerWithActions(), "actions");
    actions = {
        ...actions,
        selectedIndex: actions.options.findIndex((option) =>
            option.label.startsWith("Connect,")
        ),
    };

    expect(handleTuiSettingsPickerKey(actions, { name: "return" }).openProviders)
        .toBe(true);
});

test("an unsearched model list lists models only", () => {
    const all = switchedModelTab(pickerWithActions(), "all");

    expect(all.options.some((option) =>
        option.label.startsWith("Refresh openrouter")
    )).toBe(false);
});

test("the show-or-hide row lands on the list it changed", () => {
    let actions = switchedModelTab(pickerWithActions(), "actions");
    actions = {
        ...actions,
        selectedIndex: actions.options.findIndex((option) =>
            option.label.startsWith("Show or hide")
        ),
    };

    const revealed = handleTuiSettingsPickerKey(actions, { name: "return" })
        .state as TuiSettingsPickerState;
    expect(revealed.revealAll).toBe(true);
    expect(revealed.tab).toBe("all");
});

const OVERRIDE_FACTS = {
    rows: [
        { key: "contextLimit", value: 32_768, source: "configured" },
        { key: "compactionTriggerFraction", value: 0.82, source: "default" },
        {
            key: "compactionTriggerTokens",
            source: "default",
            inert: "the window is known, so the fraction decides",
        },
        {
            key: "compactionTargetTokens",
            source: "default",
            inert: "the window is known, so the target is a share of it",
        },
        { key: "postCompactionTargetFraction", value: 0.45, source: "default" },
        { key: "summaryWordCap", value: 3_000, source: "default" },
        { key: "retainedUserTurns", value: 2, source: "default" },
        { key: "toolResultCeilingBytes", value: 8_192, source: "configured" },
        { key: "toolResultTotalBudgetBytes", value: 131_072, source: "default" },
        { key: "toolResultStubAfterTurns", value: 3, source: "default" },
        { key: "toolResultAgingLevel", value: "normal", source: "default" },
    ],
} as const;

test("the overrides pane puts every lever on one screen, with a reset last", () => {
    const pane = startTuiOverridesMenu(OVERRIDE_FACTS);

    expect(pane.options.map((option) => option.value)).toEqual([
        "override_contextLimit",
        "override_compactionTriggerFraction",
        "override_compactionTriggerTokens",
        "override_compactionTargetTokens",
        "override_postCompactionTargetFraction",
        "override_summaryWordCap",
        "override_retainedUserTurns",
        "override_toolResultCeilingBytes",
        "override_toolResultTotalBudgetBytes",
        "override_toolResultStubAfterTurns",
        "override_toolResultAgingLevel",
        "overrides_reset",
    ]);
    expect(pane.subtitle).toBe("2 set, the rest shipped");
});

test("a row reads without colour: value, source and whether it fires", () => {
    const pane = startTuiOverridesMenu(OVERRIDE_FACTS);
    const columns = (value: string) =>
        pane.options.find((option) => option.value === value)?.label
            .split(/\s+/).filter((part) => part.length > 0);

    expect(columns("override_contextLimit")?.slice(-3))
        .toEqual(["32k", "set", "live"]);
    expect(columns("override_compactionTriggerFraction")?.slice(-3))
        .toEqual(["0.82", "default", "live"]);
    // A lever the engine never reaches says so in the row, not in a colour.
    expect(columns("override_compactionTargetTokens")?.slice(-3))
        .toEqual(["none", "default", "inert"]);
    expect(
        pane.options.find((option) =>
            option.value === "override_compactionTargetTokens"
        )?.description,
    ).toBe("the window is known, so the target is a share of it");
});

test("tool-result rows show when the total holds down the ceiling", async () => {
    const overrides = {
        rows: overrideRows({ toolResultCeilingBytes: 65_536 }, 8_192),
    };
    const pane = startTuiOverridesMenu(overrides);
    const caution = "The 65,536-byte ceiling is held to 32,768 total bytes.";
    for (const key of ["override_toolResultCeilingBytes", "override_toolResultTotalBudgetBytes"]) {
        const option = pane.options.find((row) => row.value === key);
        expect(option?.label).toEndWith("caution");
        expect(option?.detailFacts).toContainEqual(["Now", "32k"]);
        expect(option?.description).toBe(caution);
        expect(option?.note).toStartWith(caution);
        const frame = await pickerFrame({
            ...pane,
            selectedIndex: pane.options.findIndex((row) => row.value === key),
        }, 160, 40);
        expect(frame).toContain("Now: 32k");
        expect(frame).toContain("65,536-byte");
        expect(frame).toContain("32,768 total bytes.");
    }
    const narrow = await pickerFrame({
        ...pane,
        selectedIndex: pane.options.findIndex((row) => row.value === "override_toolResultCeilingBytes"),
    }, 80, 40);
    expect(narrow).toContain("caution");
    expect(narrow).toContain("65,536-byte");
    expect(narrow).toContain("32,768 total bytes.");
    expect(narrow).toMatch(/total bytes\.\s*\n\s*\n/);
    const picker = startTuiOverrideValuePicker("override_toolResultCeilingBytes", overrides);
    expect(picker?.options[picker.selectedIndex]?.value).toBe("65536");

    const equal = startTuiOverridesMenu({
        rows: overrideRows({ toolResultCeilingBytes: 32_768 }, 8_192),
    });
    expect(equal.options.find((row) => row.value === "override_toolResultCeilingBytes")?.label)
        .toEndWith("live");
    const unknown = startTuiOverridesMenu({
        rows: overrideRows({ toolResultCeilingBytes: 262_144 }, undefined),
    });
    expect(unknown.options.find((row) => row.value === "override_toolResultCeilingBytes")?.note)
        .toBe("The 262,144-byte ceiling is held to 131,072 total bytes.");
});

test("reset asks the host to clear every lever, and the pane stays put", () => {
    const pane = startTuiOverridesMenu(OVERRIDE_FACTS);
    const reset = {
        ...pane,
        selectedIndex: pane.options.length - 1,
        parent: startTuiSettingsMenu("settings"),
    };
    const selection =
        handleTuiSettingsPickerKey(reset, { name: "enter" }).selection;

    expect(selection).toEqual({ kind: "overrides", patch: null });
    expect(tuiPickerAfterSelection(selection!, reset)?.kind)
        .toBe("overrides_settings");
});

test("the settings menu counts what is set", () => {
    const none = startTuiSettingsMenu("settings");
    const some = startTuiSettingsMenu("settings", OVERRIDE_FACTS);
    const rowOf = (pane: typeof none) =>
        pane.options.find((option) => option.value === "overrides");

    expect(rowOf(none)?.description)
        .toBe("how much context Vera keeps, and when it summarises");
    expect(rowOf(some)?.description).toBe("2 set");
    // Only that row changes.
    expect(some.options.map((option) => option.value))
        .toEqual(none.options.map((option) => option.value));
});

test("an override value pane writes one field, and Default clears it", () => {
    const pane = startTuiOverrideValuePicker(
        "override_toolResultCeilingBytes",
        OVERRIDE_FACTS,
    );
    if (pane === undefined) throw new Error("no override value pane");

    expect(pane.options[pane.selectedIndex]?.value).toBe("8192");
    expect(handleTuiSettingsPickerKey(pane, { name: "enter" }).selection).toEqual({
        kind: "overrides",
        patch: { toolResultCeilingBytes: 8_192 },
    });
    expect(handleTuiSettingsPickerKey({ ...pane, selectedIndex: 0 }, { name: "enter" })
        .selection).toEqual({
        kind: "overrides",
        patch: { toolResultCeilingBytes: null },
    });
});

test("the aging level pane writes a word, and Auto clears it", () => {
    const pane = startTuiOverrideValuePicker(
        "override_toolResultAgingLevel",
        OVERRIDE_FACTS,
    );
    if (pane === undefined) throw new Error("no override value pane");

    // Nothing is configured, so the pane sits on Auto rather than on the row
    // the window happened to pick.
    expect(pane.options[pane.selectedIndex]?.value).toBe("auto");
    expect(handleTuiSettingsPickerKey(pane, { name: "enter" }).selection).toEqual({
        kind: "overrides",
        patch: { toolResultAgingLevel: null },
    });
    expect(handleTuiSettingsPickerKey({ ...pane, selectedIndex: 3 }, { name: "enter" })
        .selection).toEqual({
        kind: "overrides",
        patch: { toolResultAgingLevel: "tight" },
    });
});

test("the list keeps its cursor while another section is being used", () => {
    const all = { ...switchedModelTab(listedFactsPicker(), "all"), selectedIndex: 2 };
    const cutoff = handleTuiSettingsPickerKey(all, {
        name: "tab",
        shift: true,
    }).state!;
    const back = handleTuiSettingsPickerKey(cutoff, { name: "tab" }).state!;
    expect(focusedPickerSection(back)).toBe("list");
    expect(back.selectedIndex).toBe(2);
});

test("the list cursor stays visible, and quiet, while the inspector has the keys", async () => {
    const shortlist = { ...modelPickerWithPool(), selectedIndex: 0 };
    const onRow = await pickerFrame(shortlist);
    const inspector = handleTuiSettingsPickerKey(shortlist, { name: "right" })
        .state!;
    expect(focusedPickerSection(inspector)).toBe("details");

    // The row the actions act on is still marked. It was disappearing before,
    // which left the inspector looking like it belonged to nothing.
    const label = shortlist.options[0]?.label ?? "";
    expect(onRow).toContain(label);
    expect(await pickerFrame(inspector)).toContain(label);
});

test("named provider connection prefills its endpoint and protocol without hiding the name", () => {
    let form = startTuiProviderForm();
    form = handleTuiProviderFormPaste(form, "anthropic");
    expect(form.baseUrl).toBe("https://api.anthropic.com/v1");
    expect(form.protocol).toBe("anthropic-messages");
    expect(tuiProviderFormFields(form)).toEqual(["id", "base_url", "protocol", "api_key"]);
    expect(form.editing).toBeUndefined();
});


test("a rule divides the provider groups from the actions under them", async () => {
    const lines = (await pickerFrame(startTuiProviderPicker(PROVIDER_ROWS), 151, 40)).split("\n");
    const refresh = lines.findIndex((line) => line.includes("Refresh providers"));
    const rule = lines.findLastIndex((line, index) => index < refresh && /─{20,}/.test(line));

    expect(rule).toBeGreaterThan(lines.findIndex((line) => line.includes("gemini")));
    expect(lines[rule - 1]!.replace(/[│┃\s]/g, "")).toBe("");
    expect(lines[rule + 1]!.replace(/[│┃\s]/g, "")).toBe("");
    expect(refresh).toBe(rule + 2);

    const searched = updateTuiSettingsPickerSearch(startTuiProviderPicker(PROVIDER_ROWS), "zzz").state!;
    const searchedFrame = await pickerFrame(searched, 151, 40);
    // Only the title underline is left when no provider is listed above the actions.
    expect(searchedFrame.split("\n").filter((line) => /─{20,}/.test(line))).toHaveLength(1);
});

test("a cut-off list says how many rows sit above and below it", async () => {
    const many = [...PROVIDER_ROWS, ...Array.from({ length: 12 }, (_, n) => ({
        id: `crow-${n}`, label: `crow-${n}`, group: "Added in config" as const, hint: "http://127.0.0.1:8080/v1",
        hasCredential: true, answerState: "connected" as const, declared: true,
    }))];
    const pane = startTuiProviderPicker(many, { selected: "crow-6" });
    const frame = await pickerFrame(pane, 120, 30);
    const lines = frame.split("\n");
    const above = lines.findIndex((line) => /↑ \d+ more above/.test(line));
    const below = lines.findIndex((line) => /↓ \d+ more below/.test(line));

    expect(above).toBeGreaterThan(-1);
    expect(below).toBeGreaterThan(above);
    expect(frame).toContain("crow-6");
    const shown = pane.options.filter((option) =>
        lines.some((line) => line.trim().split(/\s{2,}/)[0] === option.label.trim())).length;
    const count = (line: string) => Number(/(\d+) more/.exec(line)![1]);
    expect(shown + count(lines[above]!) + count(lines[below]!)).toBe(pane.options.length);

    // Short terminals keep the highlighted row and the lines, without their spacing.
    for (const height of [26, 22, 14]) {
        const short = await pickerFrame(pane, 120, height);
        expect(short).toContain("crow-6");
        expect(short).toMatch(/↑ \d+ more above/);
        expect(short).toMatch(/↓ \d+ more below/);
    }

    // A list that fits says nothing.
    expect(await pickerFrame(startTuiProviderPicker(PROVIDER_ROWS), 120, 40)).not.toMatch(/more (above|below)/);
});

test("Refresh providers is a visible action that preserves the provider list", async () => {
    const pane = startTuiProviderPicker(PROVIDER_ROWS, { selected: TUI_REFRESH_PROVIDERS_VALUE });
    const frame = await pickerFrame(pane, 151, 36);
    expect(frame).toContain("Refresh providers");
    expect(frame).toContain("read model catalogs from all providers that are on");
    const transition = handleTuiSettingsPickerKey(pane, { name: "enter" });
    expect(transition).toMatchObject({ state: pane, refreshAllCatalogs: true });
    expect(transition.selection).toBeUndefined();
    expect(transition).not.toHaveProperty("declareProvider");
    expect(handleTuiSettingsPickerKey(pane, { name: "delete" })).not.toHaveProperty("forgetProvider");
    expect(pickerFooter(pane)).toContain("⏎ refresh providers");
    expect(startTuiProviderPicker([]).options.map((row) => row.value)).toEqual([TUI_DECLARE_PROVIDER_VALUE]);
});


test("Narrow catalog keeps the fact columns aligned", async () => {
    const all = switchedModelTab(listedFactsPicker(), "all");
    const frame = await pickerFrame(all, 64, 55);
    const lines = frame.split("\n");
    const header = lines.find((line) => line.includes("3:1"))!;
    const grok = lines.find((line) =>
        line.includes("Grok 4.6") && /6\s+i ★/.test(line)
    )!;
    const steady = lines.find((line) => line.includes("Steady"))!;

    // The columns are fixed width, so they survive whole and stay aligned.
    expect(header).toContain("3:1");
    expect(grok).toMatch(/6\s+i ★/);
    expect(grok.indexOf("6  i") + 1).toBe(header.indexOf("3:1") + 3);
    expect(steady.indexOf("1.75") + 4).toBe(header.indexOf("3:1") + 3);
    // Nothing ends on an ellipsis that hides only padding.
    for (const line of [header, grok, steady]) {
        expect(line.trimEnd().endsWith("…")).toBe(false);
    }
});

test("an unchanged picker state does not rebuild its rows", async () => {
    const setup = await createTestRenderer({ width: 100, height: 40 });
    const view = createTuiSettingsPickerView(setup.renderer);
    setup.renderer.root.add(view.surface);
    view.surface.visible = true;
    const state = startTuiSessionPicker([{
        id: "66666666-steady",
        workspace: "/work/alpha",
        session_path: "/sessions/steady.jsonl",
        kind: "interactive",
        status: "idle",
        live: false,
        title: "Hold the course",
        has_user_content: true,
        updated_at: "2026-07-20T20:00:00.000Z",
    }], undefined, false, new Date("2026-07-20T21:00:00.000Z"));
    try {
        view.update(state);
        const rows = view.box.getChildren();
        expect(rows.length).toBeGreaterThan(0);
        view.update(state);
        const again = view.box.getChildren();
        expect(again.length).toBe(rows.length);
        for (let index = 0; index < rows.length; index++) {
            expect(again[index]).toBe(rows[index]);
        }
        view.update({ ...state, selectedIndex: state.selectedIndex + 2 });
        expect(view.box.getChildren()[0]).not.toBe(rows[0]);
    } finally {
        setup.renderer.destroy();
    }
});

test("session picker counts connected clients at the top and on live rows", async () => {
    const now = new Date("2026-07-20T21:00:00.000Z");
    const state = startTuiSessionPicker([
        {
            id: "live-one",
            workspace: "/work/alpha",
            session_path: "/sessions/live-one.jsonl",
            kind: "interactive",
            status: "idle",
            live: true,
            title: "Fix the plank parser",
            updated_at: "2026-07-20T20:00:00.000Z",
            attached_clients: 2,
        },
        {
            id: "live-two",
            workspace: "/work/beta",
            session_path: "/sessions/live-two.jsonl",
            kind: "interactive",
            status: "working",
            live: true,
            title: "Crow's nest refactor",
            updated_at: "2026-07-20T20:30:00.000Z",
            attached_clients: 1,
        },
        {
            id: "parked",
            workspace: "/work/alpha",
            session_path: "/sessions/parked.jsonl",
            kind: "interactive",
            status: "idle",
            live: false,
            title: "Old voyage log",
            updated_at: "2026-07-20T19:00:00.000Z",
        },
    ], "live-one", false, now, false, [], "stop", false, 3);

    expect(state.subtitle).toBe("3 clients connected");
    const frame = await pickerFrame(state);
    expect(frame).toContain("3 clients connected");
    expect(frame).toMatch(/Fix the plank parser.*2 clients · here/);
    expect(frame).toMatch(/Crow's nest refactor.*1 client/);
    expect(frame).not.toMatch(/Old voyage log.*\d+ client/);
});

test("session picker stays as it was against a host without client counts", async () => {
    const state = startTuiSessionPicker([{
        id: "live-one",
        workspace: "/work/alpha",
        session_path: "/sessions/live-one.jsonl",
        kind: "interactive",
        status: "idle",
        live: true,
        title: "Fix the plank parser",
        updated_at: "2026-07-20T20:00:00.000Z",
    }], "live-one", false, new Date("2026-07-20T21:00:00.000Z"));

    expect(state.subtitle).toBeUndefined();
    const frame = await pickerFrame(state);
    expect(frame).not.toContain("clients connected");
    expect(frame).not.toContain("clients · here");
});

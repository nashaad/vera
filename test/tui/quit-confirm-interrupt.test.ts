import { expect, test } from "bun:test";
import {
    finishQuitConfirmation,
    quitConfirmIsOpen,
} from "../../clients/tui/main/quit-confirm.ts";
import type { TuiRuntime } from "../../clients/tui/main/runtime.ts";
import { startTuiQuitConfirmPicker } from "../../clients/tui/settings-picker-starters.ts";

function fakeRuntime(sessionCloseConfirm: unknown): {
    rt: TuiRuntime;
    destroyed: () => number;
} {
    let destroys = 0;
    const rt = {
        sessionCloseConfirm,
        keepRunningOnExit: undefined,
        renderer: { destroy: () => { destroys += 1; } },
    } as unknown as TuiRuntime;
    return { rt, destroyed: () => destroys };
}

test("@core Ctrl+C dispatch only applies while the quit prompt is open", () => {
    expect(quitConfirmIsOpen(fakeRuntime(undefined).rt)).toBe(false);
    expect(quitConfirmIsOpen(fakeRuntime(startTuiQuitConfirmPicker("1 background command is running.")).rt)).toBe(true);
});

test("@core quit prompt Ctrl+C stops the background commands and exits", () => {
    const { rt, destroyed } = fakeRuntime(startTuiQuitConfirmPicker("1 background command is running."));
    finishQuitConfirmation(rt, false);
    expect(rt.sessionCloseConfirm).toBeUndefined();
    expect(rt.keepRunningOnExit).toBe(false);
    expect(destroyed()).toBe(1);
});

test("@core quit prompt choice 2 keeps running and exits", () => {
    const { rt, destroyed } = fakeRuntime(startTuiQuitConfirmPicker("1 background command is running."));
    finishQuitConfirmation(rt, true);
    expect(rt.sessionCloseConfirm).toBeUndefined();
    expect(rt.keepRunningOnExit).toBe(true);
    expect(destroyed()).toBe(1);
});

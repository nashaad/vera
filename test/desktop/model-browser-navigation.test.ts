import { expect, test } from "bun:test";
import { markSetupConfigured, modelBrowserOrigin, queueModelPick, rememberModelBrowser, rememberSessionChoice, settingsModelTarget, takeModelBrowserOpening, takeModelPick, takeSetupConfigured } from "../../clients/ui/src/models/browser/navigation.ts";

test("a pick returns only to the session that opened the browser", () => {
    const route = { kind: "session" as const, agentId: "one", title: "Chat" };
    const choice = { provider: "provider", model: "model" };
    rememberModelBrowser(route, choice, "Defaults");
    expect(takeModelBrowserOpening()?.route).toEqual(route);
    expect(takeModelBrowserOpening()).toBeUndefined();
    expect(modelBrowserOrigin()).toEqual({ route, choice, tab: "Defaults" });
    queueModelPick(route, choice);
    expect(takeModelPick({ kind: "session", agentId: "two", title: "Other" })).toBeUndefined();
    expect(takeModelPick(route)).toEqual(choice);
    expect(takeModelPick(route)).toBeUndefined();
});

test("Settings targets the latest session and retains it after a pick", () => {
    const route = { kind: "session" as const, agentId: "target", title: "Chat" };
    const choice = { provider: "provider", model: "first" };
    rememberSessionChoice(route, choice);
    const state = { history: [{ kind: "home" as const }, route, { kind: "settings" as const }], cursor: 2 };
    expect(settingsModelTarget(state)).toEqual({ route, choice });
    const next = { provider: "provider", model: "next" };
    queueModelPick(route, next);
    expect(settingsModelTarget(state)).toEqual({ route, choice: next });
    expect(settingsModelTarget({ history: [...state.history, { kind: "home" }, { kind: "settings" }], cursor: 4 }).route.kind).toBe("home");
});

test("a setup response survives navigation back to the chat", () => {
    markSetupConfigured("setup-one");
    expect(takeSetupConfigured("other")).toBe(false);
    expect(takeSetupConfigured("setup-one")).toBe(true);
    expect(takeSetupConfigured("setup-one")).toBe(false);
});

test("a browser without an origin targets New Chat", () => {
    const origin = settingsModelTarget({ history: [{ kind: "home" }, { kind: "settings" }], cursor: 1 });
    expect(origin.route).toEqual({ kind: "home" });
    const choice = { provider: "provider", model: "model" };
    queueModelPick(origin.route, choice);
    expect(takeModelPick({ kind: "home", folder: "/other" })).toBeUndefined();
    expect(takeModelPick({ kind: "home" })).toEqual(choice);
});

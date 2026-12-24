import { afterEach, expect, test } from "bun:test";
import { act } from "react";

import type { McpLoginResult } from "../../clients/ui/src/protocol/bridge.ts";
import { bridgeFor, button, clearToasts, click, fake, menuItem, openRow, openTab, record, render, settle, Shell, text, toasts, type Fake } from "./plugin-harness.tsx";

// A folder plugin: installed, with a record that names its OAuth servers, and no listing.
const folderPlugin = (servers: string[] = ["gull"], extra: Partial<Fake> = {}, enabled = true): Fake => fake({
    states: { "tern-pack": record({ name: "tern-pack", from_catalog: false, enabled, sign_in_servers: servers }) },
    installed: ["tern-pack"],
    ...extra,
});

const openSheet = async (body: HTMLElement) => openRow(body, "tern-pack");
const sheet = (body: HTMLElement) => body.querySelector('[data-sheet="plugin-detail"], .plugins-sheet');
const panels = (body: HTMLElement) => [...body.querySelectorAll(".plugin-login")];
const closeSheet = async (body: HTMLElement) => click(body.querySelector('.plugins-sheet [aria-label="Close"]'));
const pending = () => {
    let answer!: (result: McpLoginResult) => void;
    const login = new Promise<McpLoginResult>((resolve) => { answer = resolve; });
    const finish = async (result: McpLoginResult) => {
        await act(async () => { answer(result); });
        await settle();
    };
    return { login, finish };
};
const removeFromSheet = async (body: HTMLElement) => {
    await click(body.querySelector("[data-plugin-remove]"));
    await click(body.querySelector("[data-plugin-remove-confirm]"));
};
const made = (host: Fake, call: string) => host.calls.some((entry) => entry[0] === call);
const latestToast = () => toasts().at(-1);
afterEach(clearToasts);

test("@core a folder plugin's sheet signs in to its server, reconnects and signs out", async () => {
    const host = folderPlugin();
    await render(<Shell />, host, async (body) => {
        await openSheet(body);
        expect(text(sheet(body))).toContain("Gull is not signed in.");
        await click(button(body, "Sign in to Gull"));
        expect(host.calls).toContainEqual(["mcpLogin", "gull"]);
        expect(host.calls).toContainEqual(["reconnectWhenIdle"]);
        expect(text(sheet(body))).toContain("Signed in to Gull. Vera reconnected.");
        await click(button(body, "Sign out"));
        expect(host.calls).toContainEqual(["mcpSignOut", "gull"]);
        expect(text(sheet(body))).toContain("Signed out of Gull.");
        expect(button(body, "Sign in to Gull")).toBeTruthy();
    });
});

test("@core a waiting sign-in can be cancelled, and a failure says why in the sheet", async () => {
    const wait = pending();
    const host = folderPlugin(["gull"], { login: wait.login });
    await render(<Shell />, host, async (body) => {
        await openSheet(body);
        await click(button(body, "Sign in to Gull"));
        expect(text(panels(body)[0] ?? null)).toBe("Finish signing in to Gull in your browser.Cancel");
        await click(button(body, "Cancel"));
        expect(host.calls).toContainEqual(["mcpLoginCancel"]);
        await wait.finish({ ok: false, reason: "login cancelled" });
        expect(text(sheet(body))).toContain("Sign-in cancelled.");
        host.login = Promise.resolve({ ok: false, reason: "The provider said no." });
        await click(button(body, "Sign in to Gull"));
        expect(text(sheet(body))).toContain("The provider said no.");
        expect(button(body, "Cancel")).toBeUndefined();
    });
});

test("@core a sheet closed mid sign-in still shows the wait when reopened, then the result", async () => {
    const wait = pending();
    const host = folderPlugin(["gull"], { login: wait.login });
    await render(<Shell />, host, async (body) => {
        await openSheet(body);
        await click(button(body, "Sign in to Gull"));
        await closeSheet(body);
        expect(sheet(body)).toBeNull();
        await click(body.querySelector('.plugin-row[data-name="tern-pack"] .plugin-row-main'));
        expect(text(panels(body)[0] ?? null)).toBe("Finish signing in to Gull in your browser.Cancel");
        await closeSheet(body);
        await wait.finish({ ok: true });
        expect(host.calls).toContainEqual(["reconnectWhenIdle"]);
        expect(latestToast()).toBe("Signed in to Gull. Vera reconnected.");
        await click(body.querySelector('.plugin-row[data-name="tern-pack"] .plugin-row-main'));
        expect(button(body, "Sign out")).toBeTruthy();
    });
});

test("@core a sign-in that ends while another kind is shown is a toast", async () => {
    const wait = pending();
    await render(<Shell />, folderPlugin(["gull"], { login: wait.login }), async (body) => {
        await openSheet(body);
        await click(button(body, "Sign in to Gull"));
        await closeSheet(body);
        await openTab(body, "skills");
        await wait.finish({ ok: false, reason: "The provider said no." });
        expect(toasts()).toContain("The provider said no.");
    });
});

test("@core a sign-in's result is not lost to a later change", async () => {
    const wait = pending();
    const host = folderPlugin(["gull"], { login: wait.login, installed: ["tern-pack", "other"] });
    host.states.other = record({ name: "other", from_catalog: false });
    await render(<Shell />, host, async (body) => {
        await openSheet(body);
        await click(button(body, "Sign in to Gull"));
        await closeSheet(body);
        await click(body.querySelector('.plugin-row[data-name="other"] .plugin-row-main'));
        await click(button(body, "Turn off"));
        expect(made(host, "mcpLoginCancel")).toBe(false);
        await wait.finish({ ok: true });
        expect(toasts()).toContain("Signed in to Gull. Vera reconnected.");
    });
});

for (const [change, act_, call, done] of [
    ["turning off", (body: HTMLElement) => click(button(body, "Turn off")), "setPluginEnabled", "Tern Pack is off. Vera reconnected."],
    ["removing", removeFromSheet, "removePlugin", "Tern Pack is removed. Vera reconnected."],
] as const) {
    test(`@core ${change} a plugin ends its own open sign-in before the change`, async () => {
        const wait = pending();
        const host = folderPlugin(["gull"], { login: wait.login });
        await render(<Shell />, host, async (body) => {
            await openSheet(body);
            await click(button(body, "Sign in to Gull"));
            await act_(body);
            expect(made(host, "mcpLoginCancel")).toBe(true);
            expect(made(host, call)).toBe(false);
            await wait.finish({ ok: false, reason: "login cancelled" });
            expect(made(host, call)).toBe(true);
            expect(latestToast()).toBe(done);
            expect(toasts().join()).not.toContain("Sign-in cancelled.");
        });
    });
}

test("@core a sign-in that was approved while being ended says nothing over the change", async () => {
    const wait = pending();
    const host = folderPlugin(["gull"], { login: wait.login });
    await render(<Shell />, host, async (body) => {
        await openSheet(body);
        await click(button(body, "Sign in to Gull"));
        await removeFromSheet(body);
        await wait.finish({ ok: true });
        expect(latestToast()).toBe("Tern Pack is removed. Vera reconnected.");
        expect(toasts().join()).not.toContain("Signed in");
    });
});

test("@core only a sign-in the check does not confirm adds a warning toast", async () => {
    for (const [status, said] of [
        ["ok", []],
        ["unreachable", ["Gull is signed in, but Gull could not be reached."]],
    ] as const) {
        clearToasts();
        await render(<Shell />, folderPlugin(["gull"], { status }), async (body) => {
            await openSheet(body);
            await click(button(body, "Sign in to Gull"));
            expect(toasts()).toEqual([
                "Signed in to Gull. Vera reconnects when its running turns end.",
                "Signed in to Gull. Vera reconnected.",
                ...said,
            ]);
        });
    }
});

test("@core only an enabled, connected sign-in is marked connected", async () => {
    for (const [status, enabled, connected] of [
        ["ok", true, "true"], ["ok", false, "false"], ["expired", true, "false"],
        ["renewing", true, "false"], ["unreachable", true, "false"],
    ] as const) {
        await render(<Shell />, folderPlugin(["gull"], { signedIn: ["gull"], status }, enabled), async (body) => {
            await openSheet(body);
            expect(panels(body)[0]?.getAttribute("data-connected")).toBe(connected);
            expect(button(body, "Sign out")?.className).toBe("ghost-btn");
        });
    }
});

test("@core two OAuth servers have a panel each", async () => {
    await render(<Shell />, folderPlugin(["gull", "tern"], { signedIn: ["tern"] }), async (body) => {
        await openSheet(body);
        expect(panels(body).map((panel) => panel.getAttribute("data-signed-in"))).toEqual(["false", "true"]);
        expect(button(body, "Sign in to Gull")).toBeTruthy();
    });
});

test("@core a turned-off plugin offers no sign-in, and a plugin without OAuth has no panel", async () => {
    await render(<Shell />, folderPlugin(["gull"], {}, false), async (body) => {
        await openSheet(body);
        expect(text(panels(body)[0] ?? null)).toBe("Gull is turned off.");
    });
    await render(<Shell />, folderPlugin([]), async (body) => {
        await openSheet(body);
        expect(sheet(body)).toBeTruthy();
        expect(panels(body)).toEqual([]);
    });
});

test("@core turning on a plugin with no stored sign-in says where to sign in", async () => {
    for (const [signedIn, hint] of [[[], " Open Tern Pack to sign in."], [["gull"], ""]] as const) {
        const host = folderPlugin(["gull"], { signedIn: [...signedIn], off: ["tern-pack"] }, false);
        await render(<Shell />, host, async (body) => {
            await openSheet(body);
            await click(button(body, "Turn on"));
            expect(latestToast()).toBe(`Tern Pack is on.${hint} Vera reconnected.`);
        });
    }
});

test("@core installing a folder plugin with an OAuth server says where to sign in", async () => {
    const host = fake();
    const preview = await bridgeFor(host).previewPluginInstall();
    host.choice = { kind: "plugin", ...preview } as Fake["choice"];
    await render(<Shell />, host, async (body) => {
        await click(body.querySelector("[data-plugins-add]"));
        await click(menuItem(body, "Install a plugin…"));
        await click(button(body, "Install"));
        expect(latestToast()).toBe("Installed Tern Pack. Open Tern Pack to sign in. Vera reconnected.");
    });
});

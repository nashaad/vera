import { afterEach, expect, test } from "bun:test";
import { act } from "react";

import { currentToasts, dismissToast } from "../../clients/ui/src/overlays/toasts.ts";
import type { McpLoginResult } from "../../clients/ui/src/protocol/bridge.ts";
import { button, click, fake, openPlugins, record, render, settle, Shell, text, type Fake } from "./plugin-harness.tsx";

// A folder plugin: installed, with a record that names its OAuth servers, and no listing.
const folderPlugin = (servers: string[] = ["gull"], extra: Partial<Fake> = {}, enabled = true): Fake => fake({
    states: { "tern-pack": record({ name: "tern-pack", from_catalog: false, enabled, sign_in_servers: servers }) },
    installed: ["tern-pack"],
    ...extra,
});

const openSheet = async (body: HTMLElement) => {
    await openPlugins(body);
    await click(body.querySelector('.plugin-row[data-name="tern-pack"] .plugin-row-main'));
};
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
const reportLine = (body: HTMLElement) => text(body.querySelector("[data-plugin-install-report]"));
const toasts = () => currentToasts().map((toast) => toast.text);
const clearToasts = () => { for (const toast of [...currentToasts()]) dismissToast(toast.id); };
afterEach(clearToasts);

test("@core a folder plugin's sheet signs in to its server, reconnects and signs out", async () => {
    const host = folderPlugin();
    await render(<Shell />, host, async (body) => {
        await openSheet(body);
        expect(text(sheet(body))).toContain("gull is not signed in.");
        await click(button(body, "Sign in to gull"));
        expect(host.calls).toContainEqual(["mcpLogin", "gull"]);
        expect(host.calls).toContainEqual(["reconnectWhenIdle"]);
        expect(text(sheet(body))).toContain("Signed in to gull. Vera reconnected.");
        await click(button(body, "Sign out"));
        expect(host.calls).toContainEqual(["mcpSignOut", "gull"]);
        expect(text(sheet(body))).toContain("Signed out of gull.");
        expect(button(body, "Sign in to gull")).toBeTruthy();
    });
});

test("@core a waiting sign-in can be cancelled, and a failure says why in the sheet", async () => {
    const wait = pending();
    const host = folderPlugin(["gull"], { login: wait.login });
    await render(<Shell />, host, async (body) => {
        await openSheet(body);
        await click(button(body, "Sign in to gull"));
        expect(text(panels(body)[0] ?? null)).toBe("Finish signing in to gull in your browser.Cancel");
        await click(button(body, "Cancel"));
        expect(host.calls).toContainEqual(["mcpLoginCancel"]);
        await wait.finish({ ok: false, reason: "login cancelled" });
        expect(text(sheet(body))).toContain("Sign-in cancelled.");
        host.login = Promise.resolve({ ok: false, reason: "The provider said no." });
        await click(button(body, "Sign in to gull"));
        expect(text(sheet(body))).toContain("The provider said no.");
        expect(button(body, "Cancel")).toBeUndefined();
    });
});

test("@core a sheet closed mid sign-in still shows the wait when reopened, then the result", async () => {
    const wait = pending();
    const host = folderPlugin(["gull"], { login: wait.login });
    await render(<Shell />, host, async (body) => {
        await openSheet(body);
        await click(button(body, "Sign in to gull"));
        await closeSheet(body);
        expect(sheet(body)).toBeNull();
        await click(body.querySelector('.plugin-row[data-name="tern-pack"] .plugin-row-main'));
        expect(text(panels(body)[0] ?? null)).toBe("Finish signing in to gull in your browser.Cancel");
        await closeSheet(body);
        await wait.finish({ ok: true });
        expect(host.calls).toContainEqual(["reconnectWhenIdle"]);
        expect(text(body.querySelector("[data-plugin-install-report]"))).toBe("Signed in to gull. Vera reconnected.");
        await click(body.querySelector('.plugin-row[data-name="tern-pack"] .plugin-row-main'));
        expect(button(body, "Sign out")).toBeTruthy();
    });
});

test("@core a sign-in that ends while another kind is shown is a toast", async () => {
    const wait = pending();
    await render(<Shell />, folderPlugin(["gull"], { login: wait.login }), async (body) => {
        await openSheet(body);
        await click(button(body, "Sign in to gull"));
        await closeSheet(body);
        await click(body.querySelector('.plugins-kinds [data-kind="skills"]'));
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
        await click(button(body, "Sign in to gull"));
        await closeSheet(body);
        await click(body.querySelector('.plugin-row[data-name="other"] .plugin-row-main'));
        await click(button(body, "Turn off"));
        expect(made(host, "mcpLoginCancel")).toBe(false);
        await wait.finish({ ok: true });
        expect(toasts()).toContain("Signed in to gull. Vera reconnected.");
    });
});

for (const [change, act_, call, done] of [
    ["turning off", (body: HTMLElement) => click(button(body, "Turn off")), "setPluginEnabled", "tern-pack is off. Vera reconnected."],
    ["removing", removeFromSheet, "removePlugin", "tern-pack is removed. Vera reconnected."],
] as const) {
    test(`@core ${change} a plugin ends its own open sign-in before the change`, async () => {
        const wait = pending();
        const host = folderPlugin(["gull"], { login: wait.login });
        await render(<Shell />, host, async (body) => {
            await openSheet(body);
            await click(button(body, "Sign in to gull"));
            await act_(body);
            expect(made(host, "mcpLoginCancel")).toBe(true);
            expect(made(host, call)).toBe(false);
            await wait.finish({ ok: false, reason: "login cancelled" });
            expect(made(host, call)).toBe(true);
            expect(reportLine(body)).toBe(done);
            expect(toasts().join()).not.toContain("Sign-in cancelled.");
        });
    });
}

test("@core a sign-in that was approved while being ended says nothing over the change", async () => {
    const wait = pending();
    const host = folderPlugin(["gull"], { login: wait.login });
    await render(<Shell />, host, async (body) => {
        await openSheet(body);
        await click(button(body, "Sign in to gull"));
        await removeFromSheet(body);
        await wait.finish({ ok: true });
        expect(reportLine(body)).toBe("tern-pack is removed. Vera reconnected.");
        expect(toasts().join()).not.toContain("Signed in");
    });
});

test("@core only a sign-in the check does not confirm is also a toast", async () => {
    for (const [status, said] of [
        ["ok", []],
        ["unreachable", ["gull is signed in, but gull could not be reached."]],
    ] as const) {
        clearToasts();
        await render(<Shell />, folderPlugin(["gull"], { status }), async (body) => {
            await openSheet(body);
            await click(button(body, "Sign in to gull"));
            expect(toasts()).toEqual([...said]);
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
        expect(button(body, "Sign in to gull")).toBeTruthy();
    });
});

test("@core a turned-off plugin offers no sign-in, and a plugin without OAuth has no panel", async () => {
    await render(<Shell />, folderPlugin(["gull"], {}, false), async (body) => {
        await openSheet(body);
        expect(text(panels(body)[0] ?? null)).toBe("gull is turned off.");
    });
    await render(<Shell />, folderPlugin([]), async (body) => {
        await openSheet(body);
        expect(sheet(body)).toBeTruthy();
        expect(panels(body)).toEqual([]);
    });
});

test("@core turning on a plugin with no stored sign-in says where to sign in", async () => {
    for (const [signedIn, hint] of [[[], " Open tern-pack in Yours to sign in."], [["gull"], ""]] as const) {
        const host = folderPlugin(["gull"], { signedIn: [...signedIn], off: ["tern-pack"] }, false);
        await render(<Shell />, host, async (body) => {
            await openSheet(body);
            await click(button(body, "Turn on"));
            expect(text(body.querySelector("[data-plugin-install-report]"))).toBe(`tern-pack is on.${hint} Vera reconnected.`);
        });
    }
});

test("@core installing a folder plugin with an OAuth server says where to sign in", async () => {
    const host = fake();
    await render(<Shell />, host, async (body) => {
        await openPlugins(body);
        await click(button(body, "Add"));
        await click(body.querySelector("[data-plugin-install]"));
        await click(button(body, "Install"));
        expect(text(body.querySelector("[data-plugin-install-report]")))
            .toBe("Installed tern-pack. Open tern-pack in Yours to sign in. Vera reconnected.");
    });
});

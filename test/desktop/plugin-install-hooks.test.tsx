import { expect, test } from "bun:test";
import { act } from "react";

import { announcePluginsChanged } from "../../clients/ui/src/plugins/changes.ts";
import { useInstallChooser, type InstallChooserTargets } from "../../clients/ui/src/plugins/useInstallChooser.ts";
import { usePluginsNeedingSignIn } from "../../clients/ui/src/plugins/usePluginsNeedingSignIn.ts";
import type { DesktopBridge, InstallChooserSource, PluginInstallChoice } from "../../clients/ui/src/protocol/bridge.ts";
import { render, settle } from "./plugin-harness.tsx";

const PLUGIN_UNREAD = "Vera could not read that plugin folder.";

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
    return { promise, resolve, reject };
}

function signInBridge(answers: Array<Promise<readonly string[]>>) {
    const calls: number[] = [];
    const bridge = {
        pluginsNeedingSignIn: () => {
            calls.push(calls.length + 1);
            return answers.shift() ?? Promise.resolve([]);
        },
    } as unknown as DesktopBridge;
    return { bridge, calls };
}

function SignInProbe({ bridge, visible, seen }: { bridge: DesktopBridge | undefined; visible: boolean; seen: { names: readonly string[] } }) {
    seen.names = usePluginsNeedingSignIn(bridge, visible);
    return null;
}

test("the sign-in list is read while the page is visible and shows the names", async () => {
    const { bridge, calls } = signInBridge([Promise.resolve(["gull"])]);
    const seen = { names: [] as readonly string[] };

    await render(<SignInProbe bridge={bridge} visible seen={seen} />, undefined, async () => {
        await settle();
        expect(seen.names).toEqual(["gull"]);
    });
    expect(calls.length).toBe(1);
});

test("the sign-in list is not read while the page is hidden", async () => {
    const { bridge, calls } = signInBridge([]);
    const seen = { names: [] as readonly string[] };

    await render(<SignInProbe bridge={bridge} visible={false} seen={seen} />, undefined, async () => {
        await settle();
    });
    expect(calls.length).toBe(0);
});

test("the sign-in list is read again after a plugin change", async () => {
    const { bridge, calls } = signInBridge([Promise.resolve([]), Promise.resolve(["gull"])]);
    const seen = { names: [] as readonly string[] };

    await render(<SignInProbe bridge={bridge} visible seen={seen} />, undefined, async () => {
        await settle();
        await act(async () => { announcePluginsChanged(); });
        await settle();
        expect(seen.names).toEqual(["gull"]);
    });
    expect(calls.length).toBe(2);
});

test("the sign-in list is read again when the window gets focus", async () => {
    const { bridge, calls } = signInBridge([Promise.resolve([]), Promise.resolve(["gull"])]);
    const seen = { names: [] as readonly string[] };

    await render(<SignInProbe bridge={bridge} visible seen={seen} />, undefined, async () => {
        await settle();
        await act(async () => { window.dispatchEvent(new Event("focus")); });
        await settle();
        expect(seen.names).toEqual(["gull"]);
    });
    expect(calls.length).toBe(2);
});

test("a late answer to an earlier read is ignored", async () => {
    const first = deferred<readonly string[]>();
    const second = deferred<readonly string[]>();
    const { bridge } = signInBridge([first.promise, second.promise]);
    const seen = { names: [] as readonly string[] };

    await render(<SignInProbe bridge={bridge} visible seen={seen} />, undefined, async () => {
        await act(async () => { window.dispatchEvent(new Event("focus")); });
        await act(async () => { second.resolve(["newer"]); });
        await act(async () => { first.resolve(["older"]); });
        await settle();
        expect(seen.names).toEqual(["newer"]);
    });
});

test("a failed read shows no names", async () => {
    const { bridge } = signInBridge([Promise.reject(new Error("task died"))]);
    const seen = { names: ["stale"] as readonly string[] };

    await render(<SignInProbe bridge={bridge} visible seen={seen} />, undefined, async () => {
        await settle();
        expect(seen.names).toEqual([]);
    });
});

interface ChooserProbeProps {
    bridge: DesktopBridge | undefined;
    targets: InstallChooserTargets;
    out: { choose?: (from: InstallChooserSource) => void };
}

function ChooserProbe({ bridge, targets, out }: ChooserProbeProps) {
    out.choose = useInstallChooser(bridge, targets).choose;
    return null;
}

function chooserBridge(answer: () => Promise<PluginInstallChoice>) {
    const asked: InstallChooserSource[] = [];
    const bridge = {
        choosePluginToInstall: (from: InstallChooserSource) => {
            asked.push(from);
            return answer();
        },
    } as unknown as DesktopBridge;
    return { bridge, asked };
}

function targetsRecorder() {
    const plugin: unknown[] = [];
    const extension: unknown[] = [];
    const targets: InstallChooserTargets = {
        plugin: { show: (result) => { plugin.push(result); } },
        extension: { show: (result) => { extension.push(result); } },
    };
    return { targets, plugin, extension };
}

async function choose(bridge: DesktopBridge | undefined, targets: InstallChooserTargets, from: InstallChooserSource) {
    const out: ChooserProbeProps["out"] = {};
    await render(<ChooserProbe bridge={bridge} targets={targets} out={out} />, undefined, async () => {
        out.choose?.(from);
        await settle();
    });
}

test("a folder answer goes to the plugin sheet", async () => {
    const answer: PluginInstallChoice = { kind: "plugin", ok: true, token: "t", preview: {} as never } as PluginInstallChoice;
    const { bridge, asked } = chooserBridge(async () => answer);
    const { targets, plugin, extension } = targetsRecorder();

    await choose(bridge, targets, "folder");

    expect(asked).toEqual(["folder"]);
    expect(plugin).toEqual([answer]);
    expect(extension).toEqual([]);
});

test("a package answer goes to the extension preview", async () => {
    const answer = { kind: "extension", ok: true, token: "e", preview: {} } as unknown as PluginInstallChoice;
    const { bridge } = chooserBridge(async () => answer);
    const { targets, plugin, extension } = targetsRecorder();

    await choose(bridge, targets, "file");

    expect(extension).toEqual([answer]);
    expect(plugin).toEqual([]);
});

test("a cancelled picker shows nothing", async () => {
    const { bridge } = chooserBridge(async () => ({ kind: "cancelled" }));
    const { targets, plugin, extension } = targetsRecorder();

    await choose(bridge, targets, "any");

    expect(plugin).toEqual([]);
    expect(extension).toEqual([]);
});

test("a failed picker shows the plain unreadable message on the plugin sheet", async () => {
    const { bridge } = chooserBridge(async () => { throw new Error("ipc gone"); });
    const { targets, plugin, extension } = targetsRecorder();

    await choose(bridge, targets, "folder");

    expect(plugin).toEqual([{ ok: false, reason: PLUGIN_UNREAD }]);
    expect(extension).toEqual([]);
});

test("with no bridge the chooser does nothing", async () => {
    const { targets, plugin, extension } = targetsRecorder();

    await choose(undefined, targets, "folder");

    expect(plugin).toEqual([]);
    expect(extension).toEqual([]);
});

import { expect, mock, test } from "bun:test";

import { ELECTRON_EXPORTS } from "../support/electron-exports.ts";

const handlers = new Map<string, (...args: unknown[]) => unknown>();
const dialogCalls: unknown[] = [];

mock.module("electron", () => ({
    ...ELECTRON_EXPORTS,
    ipcMain: {
        handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
            handlers.set(channel, handler);
        },
        on: () => {},
    },
    dialog: {
        showOpenDialog: async (...args: unknown[]) => {
            dialogCalls.push(args);
            return { canceled: true, filePaths: [] };
        },
    },
}));

const { CHANNELS } = await import("../../clients/desktop/src/channels.ts");
const { registerPluginInstallHandlers } = await import("../../clients/desktop/src/plugins/install-ipc.ts");

const trusted = { sender: { id: 1 } };
const stranger = { sender: { id: 2 } };
const fromWindow = (event: { readonly sender: { readonly id: number } }) => event.sender.id === 1;
const parent = { id: "main-window" };
const sources = { add: () => "token" } as never;
const extensions = { preview: async () => ({ ok: false, reason: "unused" }) } as never;

function register(run: (task: unknown) => Promise<unknown>) {
    registerPluginInstallHandlers({
        window: () => parent as never,
        fromWindow: fromWindow as never,
        run: run as never,
        sources,
        extensions,
    });
}

function handler(channel: string) {
    const found = handlers.get(channel);
    if (found === undefined) throw new Error(`no handler for ${channel}`);
    return found;
}

test("the chooser refuses a sender that is not the main window and opens no picker", async () => {
    dialogCalls.length = 0;
    register(async () => ({ ok: true }));

    const answer = await handler(CHANNELS.choosePluginToInstall)(stranger, "folder");

    expect(answer).toEqual({ kind: "plugin", ok: false, reason: "That window cannot install plugins." });
    expect(dialogCalls).toEqual([]);
});

test("the chooser opens its picker on the main window for a trusted sender", async () => {
    dialogCalls.length = 0;
    register(async () => ({ ok: true }));

    const answer = await handler(CHANNELS.choosePluginToInstall)(trusted, "folder");

    expect(answer).toEqual({ kind: "cancelled" });
    expect(dialogCalls.length).toBe(1);
    const [firstParent] = dialogCalls[0] as unknown[];
    expect(firstParent).toBe(parent);
});

test("the sign-in list answers nothing to a stranger and never runs a task", async () => {
    let runs = 0;
    register(async () => { runs += 1; return { ok: true, names: ["gull"] }; });

    expect(await handler(CHANNELS.pluginsNeedingSignIn)(stranger)).toEqual([]);
    expect(runs).toBe(0);
});

test("the sign-in list returns the names the task reports", async () => {
    register(async (task) => {
        expect(task).toEqual({ kind: "needs-sign-in" });
        return { ok: true, names: ["gull"] };
    });

    expect(await handler(CHANNELS.pluginsNeedingSignIn)(trusted)).toEqual(["gull"]);
});

test("a failed sign-in task answers an empty list", async () => {
    register(async () => { throw new Error("task died"); });

    expect(await handler(CHANNELS.pluginsNeedingSignIn)(trusted)).toEqual([]);
});

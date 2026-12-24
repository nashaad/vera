import { afterEach, beforeEach, expect, test } from "bun:test";
import { act, useState } from "react";

import { setPluginListings } from "../../clients/ui/src/plugins/catalog.ts";
import type { IdleReconnectResult } from "../../clients/ui/src/protocol/bridge.ts";
import { clearToasts, click, fake, menuItem, render, row, settle, Shell, text } from "./plugin-harness.tsx";

beforeEach(() => setPluginListings([]));
afterEach(() => {
    setPluginListings();
    clearToasts();
});

let setPhase!: (phase: string) => void;
function Connection() {
    const [phase, set] = useState("attached");
    setPhase = set;
    return <Shell phase={phase} />;
}

const phase = async (next: string) => {
    await act(async () => { setPhase(next); });
    await settle();
};

// A reconnect that answers when the test says so.
function heldReconnect() {
    let answer!: (result: IdleReconnectResult) => void;
    const reconnect = new Promise<IdleReconnectResult>((resolve) => { answer = resolve; });
    const finish = async (result: IdleReconnectResult) => {
        await act(async () => { answer(result); });
        await settle();
    };
    return { reconnect, finish };
}

const turnOff = async (body: HTMLElement) => {
    const more = row(body, "tern-pack")!.querySelector<HTMLElement>(".plugin-row-more")!;
    more.focus();
    await click(more);
    await click(menuItem(body, "Turn off"));
    return more;
};

test("@core the list stays up, with the focus, while a change reconnects the host", async () => {
    const { reconnect, finish } = heldReconnect();
    await render(<Connection />, fake({ installed: ["tern-pack"], reconnect }), async (body) => {
        const more = await turnOff(body);
        const shown = row(body, "tern-pack");
        for (const next of ["disconnected", "starting", "waiting"]) {
            await phase(next);
            expect(row(body, "tern-pack")).toBe(shown);
            expect(text(body)).not.toContain("Vera is not connected");
        }
        // The request can answer before the window has attached.
        await phase("starting");
        await finish({ ok: true } as IdleReconnectResult);
        expect(row(body, "tern-pack")).toBe(shown);
        await phase("attached");
        expect(row(body, "tern-pack")).toBe(shown);
        expect(body.ownerDocument.activeElement).toBe(more);

        await phase("disconnected");
        expect(text(body)).toContain("Vera is not connected");
    });
});

test("@core a read the reconnect cuts off leaves the list up", async () => {
    const { reconnect, finish } = heldReconnect();
    const host = fake({ installed: ["tern-pack"], reconnect });
    const read = host.readFolderCustomizations;
    let hostGone = false;
    host.readFolderCustomizations = (folder) => hostGone ? Promise.reject(new Error("socket closed")) : read(folder);
    await render(<Connection />, host, async (body) => {
        hostGone = true;
        await turnOff(body);
        expect(row(body, "tern-pack")).not.toBeNull();
        await phase("starting");
        hostGone = false;
        await phase("attached");
        await finish({ ok: true } as IdleReconnectResult);
        expect(row(body, "tern-pack")).not.toBeNull();
    });
});

test("@core a disconnection nothing asked for says so", async () => {
    await render(<Connection />, fake({ installed: ["tern-pack"] }), async (body) => {
        await phase("disconnected");
        expect(row(body, "tern-pack")).toBeNull();
        expect(text(body)).toContain("Vera is not connected");
    });
});

test("@core a reconnect that leaves the host down says so", async () => {
    const { reconnect, finish } = heldReconnect();
    await render(<Connection />, fake({ installed: ["tern-pack"], reconnect }), async (body) => {
        await turnOff(body);
        await phase("failed");
        expect(text(body)).toContain("Vera is not connected");
        await phase("disconnected");
        await finish({ ok: false, restarted: true, reason: "Vera did not start again in time." });
        expect(text(body)).toContain("Vera is not connected");
    });
});

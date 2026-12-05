import { expect } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { requestExtensionThroughHost } from "../../../src/host/extension-request-client.ts";
import { startResidentHost } from "../../../src/host/runtime.ts";
import type { JsonValue } from "../../../src/sdk/json.ts";
import { socketAndLoopbackTest } from "../../support/socket-probe.ts";

socketAndLoopbackTest("@core direct host socket requests create and save Notes", async () => {
    mkdirSync(join(tmpdir(), "vera-dev"), { recursive: true });
    const home = mkdtempSync(join(tmpdir(), "vera-dev", "notes-host-"));
    const webRoot = join(home, "web");
    mkdirSync(webRoot);
    writeFileSync(join(webRoot, "index.html"), "<!doctype html><title>Vera</title>");
    writeFileSync(join(webRoot, "main.js"), "");
    writeFileSync(join(webRoot, "styles.css"), "");
    let host: Awaited<ReturnType<typeof startResidentHost>> | undefined;
    try {
        host = await startResidentHost({
            home, webRoot, inProcessWorker: true, skipStartupDiscovery: true,
            config: {
                schema_version: 1, provider: "stub", model: "stub-model", approval_mode: "ask", curated_models_url: "",
                providers: { stub: { protocol: "openai-chat", base_url: "http://127.0.0.1:1/v1", credential: "none" } },
            },
        });
        const socket = host.server.socketPath;
        const request = (name: string, payload: JsonValue) =>
            requestExtensionThroughHost(socket, "vera.notes", name, payload, AbortSignal.timeout(10_000));
        const note = await request("create", { title: "Crow chart", text: "first", author: "person" }) as { id: string };
        expect(note.id).toMatch(/^note_[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
        expect(await request("read", { id: note.id })).toEqual({ rev: 1, title: "Crow chart", text: "first" });
        expect(await request("save", { id: note.id, base_rev: 1, text: "shore" }))
            .toMatchObject({ rev: 2, merged: false, conflicts: [] });
        expect(await request("save", { id: note.id, base_rev: 1, text: "sail" }))
            .toMatchObject({ rev: 2, merged: true, conflicts: [{ author: "host", keptAuthor: "host" }] });
        expect(await request("read", { id: note.id })).toEqual({ rev: 2, title: "Crow chart", text: "shore" });
        const history = await request("history", { id: note.id }) as unknown as {
            revisions: readonly { author: string }[];
        };
        expect(history.revisions.map((revision) => revision.author)).toEqual(["host", "host"]);
        await expect(request("save", { id: note.id, base_rev: 0, text: "invalid" })).rejects.toThrow("invalid base revision");
        expect(await request("read", { id: note.id })).toEqual({ rev: 2, title: "Crow chart", text: "shore" });
    } finally {
        try {
            await host?.close();
        } finally {
            rmSync(home, { recursive: true, force: true });
        }
    }
}, 30_000);

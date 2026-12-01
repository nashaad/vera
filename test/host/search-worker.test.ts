import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { AgentRegistry } from "../../src/host/agent-registry.ts";
import type { AgentAttachment } from "../../src/host/resident-agent.ts";
import { emptyUsage, type AssistantMessage, type ToolResultMessage } from "../../src/model/types.ts";
import { SessionStore } from "../../src/store/session-store.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";

const adapterModule = fileURLToPath(new URL("./fixtures/worker-scripted-adapter.ts", import.meta.url));

function response(id: string, path?: string): AssistantMessage {
    return {
        role: "assistant",
        content: path === undefined
            ? [{ type: "text", text: id }]
            : [{ type: "tool_call", id, name: "grep", input: { pattern: "pirate crow", path } }],
        source: { provider: "faux", api: "scripted", model: "crow" },
        usage: emptyUsage(),
        stopReason: path === undefined ? "stop" : "tool_use",
    };
}

async function finishTurn(attachment: AgentAttachment): Promise<void> {
    const deadline = AbortSignal.timeout(20_000);
    while (true) {
        const update = await attachment.receive(deadline);
        if (update.type === "turn_finished") return;
    }
}

test("@core a session worker reloads search settings without reopening", async () => {
    const root = await mkdtemp(join(tmpdir(), "crow-worker-search-"));
    const home = join(root, "vera-home");
    const workspace = join(root, "deck");
    const hold = join(workspace, "crow hold");
    const configPath = join(home, "config.json");
    const sessionPath = join(root, "crow-session.jsonl");
    const pidPath = join(root, "crow-worker.pid");
    await mkdir(home, { recursive: true });
    await mkdir(hold, { recursive: true });
    await writeFile(join(hold, "treasure.log"), "pirate crow\n");
    await writeFile(join(workspace, "deck.log"), "pirate crow\n");
    const writeConfig = (folders: readonly string[]) => writeFile(configPath, JSON.stringify({
        schema_version: 1,
        provider: "openrouter",
        model: "crow",
        approval_mode: "readonly",
        search: { skip_folders: folders },
    }));
    await writeConfig([hold]);
    const registry = new AgentRegistry({
        home,
        createAdapter: () => new FauxAdapter([]),
        workerAdapterSpec: () => ({
            module: adapterModule,
            options: {
                pidPath,
                script: [response("first", workspace), response("First search done."), response("second", workspace), response("Second search done.")],
            },
        }),
        provider: "faux",
        model: "crow",
        approvalMode: "readonly",
    });
    let pid: number | undefined;
    try {
        const agent = await registry.create({ id: "crow", workspace, sessionPath });
        const attachment = agent.attach();
        expect((await attachment.receive()).type).toBe("history");
        attachment.send({ type: "prompt", content: "Search the crow deck." });
        await finishTurn(attachment);
        pid = Number(await readFile(pidPath, "utf8"));
        expect(pid).toBeGreaterThan(0);
        expect(pid).not.toBe(process.pid);
        await writeConfig([]);
        attachment.send({ type: "prompt", content: "Search the crow deck again." });
        await finishTurn(attachment);
        const messages = (await SessionStore.open(sessionPath)).messages();
        const results = messages.filter((message): message is ToolResultMessage => message.role === "tool_result" && message.toolName === "grep");
        expect(results).toHaveLength(2);
        const first = results.find((message) => message.toolCallId === "first");
        const second = results.find((message) => message.toolCallId === "second");
        expect(first?.isError).toBe(false);
        expect(second?.isError).toBe(false);
        const firstText = first?.content.map((part) => part.text).join("") ?? "";
        const secondText = second?.content.map((part) => part.text).join("") ?? "";
        expect(firstText).toContain("deck.log");
        expect(firstText).not.toContain("treasure.log");
        expect(firstText).toContain("Some folders were skipped");
        expect(secondText).toContain("treasure.log");
        expect(secondText).not.toContain("Some folders were skipped");
        attachment.detach();
    } finally {
        if (pid === undefined) {
            try { pid = Number(await readFile(pidPath, "utf8")); } catch {}
        }
        await registry.close();
        try {
            if (pid !== undefined && pid > 0) expect(() => process.kill(pid!, 0)).toThrow();
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    }
}, 40_000);

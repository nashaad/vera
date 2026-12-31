import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Vera } from "../../src/sdk/agent.ts";
import { emptyUsage, type AssistantMessage, type ModelAdapter, type ModelInputToolResultMessage, type ModelRequest } from "../../src/model/types.ts";
import { FauxAdapter } from "../support/faux-adapter.ts";

function response(name: string, input?: Readonly<Record<string, unknown>>, id = name): AssistantMessage {
    return {
        role: "assistant",
        content: input === undefined
            ? [{ type: "text", text: name }]
            : [{ type: "tool_call", id: `call-${id}`, name, input }],
        source: { provider: "faux", api: "test", model: "crow" },
        usage: emptyUsage(),
        stopReason: input === undefined ? "stop" : "tool_use",
    };
}

test("configured skips reach parent and delegated grep through the session loop", async () => {
    const root = mkdtempSync(join(tmpdir(), "crow-skip-session-"));
    const home = join(root, "home");
    const veraHome = join(root, "vera-home");
    const hidden = join(home, "crow secret hold");
    const visible = join(home, "crow deck");
    const oldHome = process.env.HOME;
    const oldVeraHome = process.env.VERA_HOME;
    mkdirSync(hidden, { recursive: true });
    mkdirSync(visible, { recursive: true });
    mkdirSync(join(home, ".vera"), { recursive: true });
    writeFileSync(join(home, ".vera", "config.json"), JSON.stringify({ search: { skip_folders: [] } }));
    mkdirSync(veraHome, { recursive: true });
    writeFileSync(join(hidden, "secret.txt"), "caw hidden treasure\n");
    writeFileSync(join(visible, "deck.txt"), "caw visible treasure\n");
    writeFileSync(join(veraHome, "config.json"), JSON.stringify({
        schema_version: 1,
        provider: "openrouter",
        model: "crow",
        approval_mode: "readonly",
        search: { skip_folders: [hidden] },
    }));
    process.env.HOME = home;
    process.env.VERA_HOME = veraHome;
    const requests: ModelRequest[] = [];
    const faux = new FauxAdapter([
        response("grep", { pattern: "caw", path: home }, "parent"),
        response("subagent", { description: "Search the crow's hold" }),
        response("grep", { pattern: "caw", path: home }, "child"),
        response("The crow inspected the deck."),
        response("The crow returned."),
    ]);
    const adapter: ModelAdapter = {
        stream(request) {
            requests.push(request);
            return faux.stream(request);
        },
    };
    try {
        const result = await Vera.run({
            prompt: "Search the crow's deck and delegate a search.",
            workspace: home,
            createAdapter: () => adapter,
        });
        expect(result.outcome).toBe("completed");
        const grepResults = requests.flatMap((request) => request.messages)
            .filter((message): message is ModelInputToolResultMessage => message.role === "tool_result" && message.toolName === "grep");
        expect(new Set(grepResults.map((result) => result.toolCallId)))
            .toEqual(new Set(["call-parent", "call-child"]));
        for (const result of grepResults) {
            const text = result.content.map((part) => part.type === "text" ? part.text : "").join("");
            expect(result.isError).toBe(false);
            expect(text).toContain("deck.txt");
            expect(text).not.toContain("secret.txt");
            expect(text).toContain("search.skip_folders");
        }
    } finally {
        if (oldHome === undefined) delete process.env.HOME;
        else process.env.HOME = oldHome;
        if (oldVeraHome === undefined) delete process.env.VERA_HOME;
        else process.env.VERA_HOME = oldVeraHome;
        rmSync(root, { recursive: true, force: true });
    }
});

test("@core invalid search config reports defaults only when folders are skipped", async () => {
    const root = mkdtempSync(join(tmpdir(), "crow-invalid-session-"));
    const home = join(root, "home");
    const veraHome = join(root, "vera-home");
    const skippedByDefault = { darwin: "Library", win32: "AppData" } as Partial<Record<string, string>>;
    const privateFolder = join(home, skippedByDefault[process.platform] ?? ".mozilla");
    const configPath = join(veraHome, "config.json");
    const oldHome = process.env.HOME;
    const oldVeraHome = process.env.VERA_HOME;
    mkdirSync(privateFolder, { recursive: true });
    mkdirSync(veraHome, { recursive: true });
    writeFileSync(join(privateFolder, "treasure.txt"), "pirate crow\n");
    writeFileSync(join(home, "deck.txt"), "pirate crow\n");
    const writeConfig = (search: unknown): void => writeFileSync(configPath, JSON.stringify({
        schema_version: 1, model: "crow", approval_mode: "readonly", search,
    }));
    writeConfig({ skip_folders: ["relative/crow"] });
    process.env.HOME = home;
    process.env.VERA_HOME = veraHome;
    try {
        const vera = await Vera.create({ workspace: home });
        const first = await vera.tool("grep", { pattern: "pirate crow", path: home, hidden: true });
        expect(first.output).not.toContain("treasure.txt");
        expect(first.output).toContain("search.skip_folders in config.json is invalid");
        expect(first.output).toContain("default list applies");
        const list = await vera.tool("list", { path: home, hidden: true, recursive: true });
        expect(list.output).not.toContain("treasure.txt");
        expect(list.output).toContain("search.skip_folders in config.json is invalid");
        const direct = await vera.tool("grep", { pattern: "pirate crow", path: privateFolder });
        expect(direct.output).toContain("treasure.txt");
        expect(direct.output).not.toContain("is invalid");
        writeConfig(undefined);
        const absent = await vera.tool("grep", { pattern: "pirate crow", path: home, hidden: true });
        expect(absent.output).toContain("Some folders were skipped");
        expect(absent.output).not.toContain("is invalid");
    } finally {
        if (oldHome === undefined) delete process.env.HOME;
        else process.env.HOME = oldHome;
        if (oldVeraHome === undefined) delete process.env.VERA_HOME;
        else process.env.VERA_HOME = oldVeraHome;
        rmSync(root, { recursive: true, force: true });
    }
});

test("@core config changes apply to the next grep in the same session", async () => {
    const root = mkdtempSync(join(tmpdir(), "crow-live-session-"));
    const home = join(root, "home");
    const veraHome = join(root, "vera-home");
    const hidden = join(home, "crow hold");
    const configPath = join(veraHome, "config.json");
    const oldHome = process.env.HOME;
    const oldVeraHome = process.env.VERA_HOME;
    mkdirSync(hidden, { recursive: true });
    mkdirSync(veraHome, { recursive: true });
    writeFileSync(join(hidden, "treasure.txt"), "pirate crow\n");
    const writeConfig = (folders: readonly string[]): void => writeFileSync(configPath, JSON.stringify({
        schema_version: 1,
        provider: "openrouter",
        model: "crow",
        approval_mode: "readonly",
        search: { skip_folders: folders },
    }));
    writeConfig(["~/crow hold"]);
    process.env.HOME = home;
    process.env.VERA_HOME = veraHome;
    const faux = new FauxAdapter([
        response("grep", { pattern: "pirate crow", path: home }, "first"),
        response("grep", { pattern: "pirate crow", path: home }, "second"),
        response("The crow returned."),
    ]);
    const requests: ModelRequest[] = [];
    let changed = false;
    const adapter: ModelAdapter = {
        stream(request) {
            requests.push(request);
            if (!changed && request.messages.some((message) => message.role === "tool_result" && message.toolCallId === "call-first")) {
                writeConfig([]);
                changed = true;
            }
            return faux.stream(request);
        },
    };
    try {
        const result = await Vera.run({
            prompt: "Search the crow's hold twice.",
            workspace: home,
            createAdapter: () => adapter,
        });
        expect(result.outcome).toBe("completed");
        const results = requests.flatMap((request) => request.messages)
            .filter((message): message is ModelInputToolResultMessage => message.role === "tool_result" && message.toolName === "grep");
        const first = results.find((message) => message.toolCallId === "call-first");
        const second = results.find((message) => message.toolCallId === "call-second");
        expect(first).toBeDefined();
        expect(second).toBeDefined();
        const firstOutput = first!.content.map((part) => part.type === "text" ? part.text : "").join("");
        const secondOutput = second!.content.map((part) => part.type === "text" ? part.text : "").join("");
        expect(firstOutput).not.toContain("treasure.txt");
        expect(firstOutput).toContain("Some folders were skipped");
        expect(secondOutput).toContain("treasure.txt");
        expect(secondOutput).not.toContain("Some folders were skipped");
    } finally {
        if (oldHome === undefined) delete process.env.HOME;
        else process.env.HOME = oldHome;
        if (oldVeraHome === undefined) delete process.env.VERA_HOME;
        else process.env.VERA_HOME = oldVeraHome;
        rmSync(root, { recursive: true, force: true });
    }
});

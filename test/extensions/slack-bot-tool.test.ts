import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { activate } from "../../examples/plugins/slack/dev.vera/host/extension.ts";

const roots: string[] = [];
const originalFetch = globalThis.fetch;

afterEach(() => {
    globalThis.fetch = originalFetch;
    while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

function setup(withTokens: boolean): string {
    const root = mkdtempSync(join(tmpdir(), "vera-slack-bot-tool-"));
    roots.push(root);
    const machine = join(root, "machine");
    mkdirSync(machine, { recursive: true });
    if (withTokens) {
        writeFileSync(
            join(machine, "tokens.json"),
            JSON.stringify({ botToken: "xoxb-test-token", appToken: "xapp-test-token" }),
            "utf8",
        );
    }
    return machine;
}

function registeredTool(machine: string) {
    let spec: Record<string, unknown> | undefined;
    activate({
        storage: { machine },
        tools: {
            register(value: Record<string, unknown>) {
                spec = value;
            },
        },
    });
    if (spec === undefined) throw new Error("tool was not registered");
    return spec as {
        readonly name: string;
        readonly run: (request: {
            readonly input: Readonly<Record<string, unknown>>;
            readonly signal: AbortSignal;
        }) => Promise<{ readonly output: string; readonly isError?: boolean }>;
    };
}

test("the Slack bot tool posts with the saved bot token and reports success", async () => {
    const machine = setup(true);
    const tool = registeredTool(machine);
    expect(tool.name).toBe("slack_bot_post_message");

    let seen: { url: string; init: RequestInit | undefined } | undefined;
    globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
        seen = { url: String(url), init };
        return new Response(JSON.stringify({ ok: true, ts: "123.456" }), {
            status: 200,
            headers: { "content-type": "application/json" },
        });
    }) as unknown as typeof fetch;

    const result = await tool.run({
        input: { channel: "C123", text: "Hello from Vera", thread_ts: "111.222" },
        signal: new AbortController().signal,
    });
    expect(result).toEqual({ output: "Posted to C123 as Vera bot in the thread." });
    expect(seen?.url).toBe("https://slack.com/api/chat.postMessage");
    expect(seen?.init?.method).toBe("POST");
    expect((seen?.init?.headers as Record<string, string>).authorization)
        .toBe("Bearer xoxb-test-token");
    expect(JSON.parse(String(seen?.init?.body))).toEqual({
        channel: "C123",
        text: "Hello from Vera",
        thread_ts: "111.222",
    });
});

test("the Slack bot tool explains missing tokens and Slack refusals", async () => {
    const without = registeredTool(setup(false));
    const missing = await without.run({
        input: { channel: "C123", text: "hello" },
        signal: new AbortController().signal,
    });
    expect(missing.isError).toBe(true);
    expect(missing.output).toContain("Vera bot");

    const tool = registeredTool(setup(true));
    globalThis.fetch = (async () =>
        new Response(JSON.stringify({ ok: false, error: "not_in_channel" }), {
            status: 200,
            headers: { "content-type": "application/json" },
        })) as unknown as typeof fetch;
    const refused = await tool.run({
        input: { channel: "C123", text: "hello" },
        signal: new AbortController().signal,
    });
    expect(refused.isError).toBe(true);
    expect(refused.output).toContain("not in that channel");
});

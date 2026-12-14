import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { expect } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { socketAndLoopbackTest } from "../support/socket-probe.ts";
import { startResidentHost } from "../../src/host/runtime.ts";

type Frame = Record<string, unknown>;

for (const processWorker of [true, false]) {
    socketAndLoopbackTest(
        `--answer-timeout passes a client's answer to the model (process worker ${processWorker})`,
        async () => {
            const run = await runQuestionSession({ processWorker, answerTimeoutSeconds: 30, answerWith: "b" });
            expect(run.questions).toHaveLength(1);
            expect(run.questions[0]).toMatchObject({ timeoutMs: 30_000 });
            expect(run.closedIds).toContain(run.questions[0]!.requestId);
            expect(run.toolResult).toContain("Beta");
            expect(run.requests).toBe(2);
            expect(run.turnFinished).toBe(true);
        },
        60_000,
    );

    socketAndLoopbackTest(
        `--answer-timeout closes an unanswered question and ends the turn (process worker ${processWorker})`,
        async () => {
            const run = await runQuestionSession({ processWorker, answerTimeoutSeconds: 1, answerWith: undefined });
            expect(run.questions).toHaveLength(1);
            expect(run.questions[0]).toMatchObject({ timeoutMs: 1_000 });
            expect(run.closedIds).toContain(run.questions[0]!.requestId);
            expect(run.closedBeforeFinish).toBe(true);
            expect(run.toolResult).toBeDefined();
            expect(run.toolResult).not.toContain("Beta");
            expect(run.requests).toBe(2);
            expect(run.turnFinished).toBe(true);
        },
        60_000,
    );
}

interface QuestionRun {
    readonly questions: Frame[];
    readonly closedIds: unknown[];
    readonly closedBeforeFinish: boolean;
    // The content of the tool message the model received on its second request.
    readonly toolResult: string | undefined;
    readonly requests: number;
    readonly turnFinished: boolean;
}

async function runQuestionSession(options: {
    readonly processWorker: boolean;
    readonly answerTimeoutSeconds: number;
    readonly answerWith: "a" | "b" | undefined;
}): Promise<QuestionRun> {
    mkdirSync(join(tmpdir(), "vera-dev"), { recursive: true });
    const home = await mkdtemp(join(tmpdir(), "vera-dev", "stdio-answer-timeout-"));
    const scratch = await mkdtemp(join(tmpdir(), "vera-dev", "stdio-answer-timeout-work-"));
    const workspace = join(scratch, "workspace");
    await mkdir(workspace);
    await writeFile(join(home, "pool.json"), JSON.stringify({
        models: { "stub/stub-model": { tools: true, name: "stub-model" } },
    }));
    // The second request's body carries the tool result, which holds the answer the model received.
    const bodies: string[] = [];
    const stub = Bun.serve({
        hostname: "127.0.0.1", port: 0,
        async fetch(request) {
            if (!new URL(request.url).pathname.endsWith("/chat/completions")) return new Response("not found", { status: 404 });
            bodies.push(await request.text());
            const chunks = bodies.length === 1
                ? [chunk({
                    role: "assistant",
                    tool_calls: [{ index: 0, id: "call_question_1", type: "function", function: { name: "ask_user", arguments: JSON.stringify({ question: "Which map?", choices: [{ id: "a", label: "Alpha" }, { id: "b", label: "Beta" }] }) } }],
                }, "tool_calls")]
                : [chunk({ role: "assistant", content: "Done." }, "stop")];
            return new Response([...chunks, "data: [DONE]", ""].join("\n\n"), {
                headers: { "content-type": "text/event-stream" },
            });
        },
    });
    const host = await startResidentHost({
        home, processWorker: options.processWorker, ...(options.processWorker ? { processWorkerCount: 1 } : {}), skipStartupDiscovery: true,
        config: {
            schema_version: 1, provider: "stub", model: "stub-model", approval_mode: "auto", curated_models_url: "",
            providers: { stub: { protocol: "openai-chat", base_url: `http://127.0.0.1:${stub.port}/v1`, credential: "none" } },
        },
    });
    try {
        const child = Bun.spawn([
            process.execPath, "clients/cli/main.ts", "stdio",
            "--workspace", workspace,
            "--startup-profile", "bare",
            "--unattended",
            "--answer-timeout", String(options.answerTimeoutSeconds),
        ], { cwd: process.cwd(), env: { ...process.env, VERA_HOME: home }, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
        const input = child.stdin as { write(value: string): unknown; end(): unknown };
        const frames: Frame[] = [];
        const finished = readFrames(child.stdout as ReadableStream<Uint8Array>, (frame) => {
            frames.push(frame);
            // The client answers the question as soon as it appears, so the wait is cut short by an answer.
            if (frame.type === "ui_request" && requestOf(frame)?.type === "user_question" && options.answerWith !== undefined) {
                input.write(`${JSON.stringify({
                    type: "ui_response",
                    requestId: frame.requestId,
                    response: { type: "user_question", outcome: "selected", choiceId: options.answerWith },
                })}\n`);
            }
            if (frame.type === "turn_finished") input.end();
        });
        input.write(`${JSON.stringify({ type: "prompt", content: "Pick a map." })}\n`);
        await Promise.race([
            finished,
            Bun.sleep(30_000).then((): never => { throw new Error("Stdio turn did not end"); }),
        ]);
        expect(await child.exited).toBe(0);

        const questions = frames.filter((frame) => frame.type === "ui_request" && requestOf(frame)?.type === "user_question");
        const closedIds = frames.filter((frame) => frame.type === "ui_request_closed").map((frame) => frame.requestId);
        const finishIndex = frames.findIndex((frame) => frame.type === "turn_finished");
        const closedIndex = frames.findIndex((frame) => frame.type === "ui_request_closed");
        return {
            questions,
            closedIds,
            closedBeforeFinish: closedIndex >= 0 && finishIndex >= 0 && closedIndex < finishIndex,
            toolResult: toolResultOf(bodies[1]),
            requests: bodies.length,
            turnFinished: finishIndex >= 0,
        };
    } finally {
        await host.close();
        stub.stop(true);
        await rm(home, { recursive: true, force: true });
        await rm(scratch, { recursive: true, force: true });
    }
}

// The assistant's own tool arguments also list the choices, so only tool messages are read.
function toolResultOf(body: string | undefined): string | undefined {
    if (body === undefined) return undefined;
    const messages = (JSON.parse(body) as { messages: { role: string; content: unknown }[] }).messages;
    return messages
        .filter((message) => message.role === "tool")
        .map((message) => typeof message.content === "string" ? message.content : JSON.stringify(message.content))
        .join("\n");
}

function requestOf(frame: Frame): { type?: unknown } | undefined {
    return typeof frame.request === "object" && frame.request !== null ? frame.request as { type?: unknown } : undefined;
}

function chunk(delta: Record<string, unknown>, finishReason: string): string {
    return `data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", model: "stub-model", choices: [{ index: 0, delta, finish_reason: finishReason }] })}`;
}

async function readFrames(stream: ReadableStream<Uint8Array>, onFrame: (frame: Frame) => void): Promise<void> {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
        const next = await reader.read();
        if (next.done) break;
        buffer += decoder.decode(next.value, { stream: true });
        let newline: number;
        while ((newline = buffer.indexOf("\n")) >= 0) {
            const line = buffer.slice(0, newline);
            buffer = buffer.slice(newline + 1);
            onFrame(JSON.parse(line) as Frame);
        }
    }
}

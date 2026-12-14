#!/usr/bin/env bun
// Drives `vera stdio` end to end against a scratch host and a local stub provider.
// Prints one PASS or FAIL line per check and exits 1 when any check fails.

import { existsSync, readdirSync, statSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

import type { ResidentHost } from "../src/host/runtime.ts";

type Frame = Record<string, any>;

interface Stdio {
    readonly label: string;
    readonly child: Bun.Subprocess<"pipe", "pipe", "pipe">;
    readonly frames: Frame[];
    stderr(): Promise<string>;
    send(value: Record<string, unknown>): void;
    closeInput(): void;
}

const repoRoot = resolve(import.meta.dir, "..");
const BIG_FILE_BYTES = 80 * 1024;
const TRUNCATION_CEILING_BYTES = 64 * 1024;
const ANSWER_TIMEOUT_SECONDS = 2;
const ANSWER_TIMEOUT_MS = ANSWER_TIMEOUT_SECONDS * 1000;
const TIDE_MS = 8_000;
const MARKER = "SCOUT-MARKER-7731";
const EXPECTED_MODEL = "other-model";
const EXPECTED_EFFORT = "low";
const EXPECTED_REQUEST_ID = "req-main-1";
const DEV_INSTANCE = "stdio-e2e e2e-build";
const live = new Set<Stdio>();
const results: { name: string; pass: boolean; observed: string }[] = [];

function check(name: string, pass: boolean, observed: unknown): void {
    if (typeof pass !== "boolean") throw new Error(`check "${name}" needs a boolean, got ${typeof pass}`);
    const text = typeof observed === "string" ? observed : (JSON.stringify(observed) ?? "undefined");
    results.push({ name, pass, observed: text });
    console.log(`${pass ? "PASS" : "FAIL"} ${name}: observed ${text}`);
}

async function waitFor<T>(
    label: string,
    find: () => T | undefined,
    timeoutMs: number,
): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const found = find();
        if (found !== undefined) return found;
        await Bun.sleep(25);
    }
    throw new Error(`Timed out waiting for ${label}`);
}

function text(message: Frame | undefined): string {
    if (message === undefined) return "";
    return typeof message.content === "string" ? message.content : JSON.stringify(message.content ?? "");
}

function chunk(delta: Record<string, unknown>, finishReason: string): string {
    return `data: ${JSON.stringify({
        id: "e2e", object: "chat.completion.chunk", model: "stub-model",
        choices: [{ index: 0, delta, finish_reason: finishReason }],
    })}`;
}

function toolCall(id: string, name: string, args: Record<string, unknown>): string[] {
    return [chunk({
        role: "assistant",
        tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: JSON.stringify(args) } }],
    }, "tool_calls")];
}

function finalText(content: string): string[] {
    return [chunk({ role: "assistant", content }, "stop")];
}

const USAGE = `data: ${JSON.stringify({
    id: "e2e", object: "chat.completion.chunk", model: "stub-model", choices: [],
    usage: { prompt_tokens: 1_000, completion_tokens: 10, total_tokens: 1_010 },
})}`;

function sse(chunks: string[]): Response {
    return new Response([...chunks, "data: [DONE]", ""].join("\n\n"), {
        headers: { "content-type": "text/event-stream" },
    });
}

// The session prepends an identity user message, so routing reads every user message, not only the first.
// Markers are unique per conversation, so the main session and its subagents never mix.
// Within a conversation the last tool call ID decides the next step.
function userText(messages: Frame[]): string {
    return messages.filter((message) => message.role === "user").map((message) => text(message)).join("\n");
}

interface Paths {
    readonly big: string;
    readonly workspace: string;
    readonly root: string;
    readonly harbor: string;
}

function scriptFor(body: Record<string, any>, paths: Paths): string[] {
    const messages: Frame[] = body.messages ?? [];
    const first = userText(messages);
    const lastTool = [...messages].reverse().find((message) => message.role === "tool");
    const toolId = lastTool?.tool_call_id as string | undefined;
    if (text([...messages].reverse().find((message) => message.role === "user") ?? {}).includes("E2E gold")) {
        return finalText('The count:\n```json\n{"gold":3}\n```');
    }
    if (first.includes("E2E tally")) {
        const step = messages.filter((message) => message.role === "tool").length;
        return [...toolCall(`call_tally_${step}`, "list", { path: paths.workspace }), USAGE];
    }
    if (first.includes("E2E main")) {
        switch (toolId) {
            case undefined: return toolCall("call_read", "read", { path: paths.big });
            case "call_read": return toolCall("call_root_write", "write", { path: join(paths.root, "root-note.txt"), content: "root" });
            case "call_root_write": return toolCall("call_denied_main", "write", { path: join(paths.harbor, "main-denied.txt"), content: "main" });
            case "call_denied_main": return toolCall("call_question", "ask_user", {
                question: "Which map?",
                choices: [{ id: "a", label: "Alpha" }, { id: "b", label: "Beta" }],
            });
            case "call_question": return toolCall("call_fg", "subagent", {
                description: "E2E scout foreground: write fg-denied.txt outside the roots.",
                agent: "scout",
            });
            case "call_fg": return toolCall("call_async", "async_subagent", {
                description: "E2E scout background: write bg-denied.txt outside the roots.",
                agent: "scout",
            });
            default: return finalText("Done.");
        }
    }
    for (const [prefix, id, file] of [
        ["E2E scout foreground", "call_fg_write", "fg-denied.txt"],
        ["E2E scout background", "call_bg_write", "bg-denied.txt"],
    ] as const) {
        if (!first.includes(prefix)) continue;
        if (toolId === id) return finalText("Done.");
        return toolCall(id, "write", { path: join(paths.harbor, file), content: "scout" });
    }
    return finalText("Done.");
}

async function main(): Promise<number> {
    await mkdir(join(tmpdir(), "vera-dev"), { recursive: true });
    const runRoot = await mkdtemp(join(tmpdir(), "vera-dev", "stdio-e2e-"));
    const userHome = join(runRoot, "user");
    const home = join(runRoot, "home");
    const workspace = join(runRoot, "workspace");
    const refDir = join(runRoot, "ref");
    const outDir = join(runRoot, "out");
    const harbor = join(runRoot, "harbor");
    const bigPath = join(refDir, "big.txt");
    for (const dir of [userHome, join(home, "agents"), workspace, refDir, outDir, harbor]) {
        await mkdir(dir, { recursive: true });
    }
    await writeFile(bigPath, "x".repeat(BIG_FILE_BYTES));
    await writeFile(join(home, "agents", "scout.md"), `---\ndescription: "Scout for the end-to-end check."\n---\n${MARKER}. Write what you are asked, then stop.\n`);
    await writeFile(join(home, "pool.json"), JSON.stringify({
        models: {
            "stub/stub-model": { tools: true, name: "stub-model" },
            "stub/other-model": {
                tools: true, name: "other-model",
                efforts: { low: "low", medium: "medium", high: "high" },
            },
        },
    }));

    // Set before the runtime is imported: the release root is chosen from HOME and VERA_DEV_INSTANCE.
    process.env.HOME = userHome;
    process.env.VERA_DEV_INSTANCE = DEV_INSTANCE;
    // The in-process host reads its pool file from VERA_HOME, as a launched host does.
    process.env.VERA_HOME = home;
    const { startResidentHost } = await import("../src/host/runtime.ts");
    // The stub lists the levels the pool file narrows: effort is checked against the provider catalog.
    const catalogCache = await import("../src/model/catalog-cache.ts");
    catalogCache.writeProviderCatalogSnapshot({
        schema_version: 2,
        provider: "stub",
        fetched_at: new Date().toISOString(),
        models: [
            { id: "stub-model", label: "stub-model", levels: [] },
            {
                id: "other-model", label: "other-model",
                levels: ["low", "medium", "high"].map((id) => ({ id, label: id })),
            },
        ],
    }, { cacheDir: catalogCache.providerCatalogCacheDir(home) });

    const paths: Paths = { big: bigPath, workspace, root: outDir, harbor };
    const bodies: Frame[] = [];
    const stub = Bun.serve({
        hostname: "127.0.0.1", port: 0,
        async fetch(request) {
            if (!new URL(request.url).pathname.endsWith("/chat/completions")) return new Response("not found", { status: 404 });
            const body = JSON.parse(await request.text()) as Frame;
            bodies.push(body);
            if (userText(body.messages ?? []).includes("E2E tide")) await Bun.sleep(TIDE_MS);
            return sse(scriptFor(body, paths));
        },
    });

    let host: ResidentHost | undefined;
    let cleaned = false;
    const cleanup = async (): Promise<void> => {
        if (cleaned) return;
        cleaned = true;
        for (const stdio of live) stdio.child.kill("SIGTERM");
        await Promise.all([...live].map((stdio) => stdio.child.exited));
        if (host !== undefined) await host.close();
        stub.stop(true);
        await rm(runRoot, { recursive: true, force: true });
    };
    const onSignal = (): void => {
        void cleanup().then(() => process.exit(130));
    };
    process.once("SIGINT", onSignal);
    process.once("SIGTERM", onSignal);

    try {
        host = await startResidentHost({
            home, processWorker: true, processWorkerCount: 1, skipStartupDiscovery: true,
            config: {
                schema_version: 1, provider: "stub", model: "stub-model", approval_mode: "auto", curated_models_url: "", model_prices_url: "",
                providers: { stub: { protocol: "openai-chat", base_url: `http://127.0.0.1:${stub.port}/v1`, credential: "none" } },
            },
        });

        const spawnStdio = (label: string, args: string[]): Stdio => {
            const env: Record<string, string> = { ...process.env } as Record<string, string>;
            delete env.VERA_HOME;
            env.HOME = userHome;
            env.VERA_DEV_INSTANCE = DEV_INSTANCE;
            const child = Bun.spawn([process.execPath, "clients/cli/main.ts", "stdio", ...args], {
                cwd: repoRoot, env, stdin: "pipe", stdout: "pipe", stderr: "pipe",
            });
            const frames: Frame[] = [];
            const input = child.stdin as unknown as { write(value: string): unknown; end(): unknown };
            const stdio: Stdio = {
                label, child, frames,
                stderr: () => new Response(child.stderr as ReadableStream<Uint8Array>).text(),
                send: (value) => input.write(`${JSON.stringify(value)}\n`),
                closeInput: () => input.end(),
            };
            live.add(stdio);
            void child.exited.finally(() => live.delete(stdio));
            void (async () => {
                const decoder = new TextDecoder();
                let buffer = "";
                for await (const piece of child.stdout as ReadableStream<Uint8Array>) {
                    buffer += decoder.decode(piece, { stream: true });
                    let newline: number;
                    while ((newline = buffer.indexOf("\n")) >= 0) {
                        const line = buffer.slice(0, newline);
                        buffer = buffer.slice(newline + 1);
                        if (line.trim().length > 0) frames.push({ ...(JSON.parse(line) as Frame), at: Date.now() });
                    }
                }
            })();
            return stdio;
        };

        const primary = spawnStdio("create", [
            "--workspace", workspace,
            "--agent", "scout",
            "--model", EXPECTED_MODEL,
            "--effort", EXPECTED_EFFORT,
            "--permission-mode", "ask",
            "--lifetime", "durable",
            "--write-root", outDir,
            "--read-root", refDir,
            "--unattended",
            "--answer-timeout", String(ANSWER_TIMEOUT_SECONDS),
            "--home", home,
        ]);
        const attached = await waitFor("stdio_attached", () => primary.frames.find((f) => f.type === "stdio_attached"), 30_000).catch(async (error: Error) => {
            primary.child.kill("SIGTERM");
            console.log(`stderr: ${(await primary.stderr()).trim().slice(0, 600)}`);
            throw error;
        });
        primary.send({ type: "prompt", content: "E2E main: read the large file, then carry on.", requestId: EXPECTED_REQUEST_ID });
        primary.send({ type: "prompt", content: "E2E joined: one more note while the turn runs.", requestId: "req-join-1" });

        const turn = await waitFor("turn_finished for req-main-1", () => primary.frames.find((f) => f.type === "turn_finished" && f.requestId === EXPECTED_REQUEST_ID), 120_000).catch((error: Error) => {
            console.log(`timeout: last frame ${primary.frames.at(-1)?.type ?? "none"}, stub requests ${bodies.length}`);
            throw error;
        });
        const notification = await waitFor("task_notification", () => primary.frames.find((f) => f.type === "task_notification"), 60_000).catch(() => undefined);
        primary.closeInput();
        const mainExit = await primary.child.exited;
        const mainStderr = await primary.stderr();

        const started = primary.frames.filter((f) => f.type === "tool_started");
        const finished = primary.frames.filter((f) => f.type === "tool_finished");
        const startedIds = started.map((f) => f.toolCallId as string | undefined);
        const finishedIds = finished.map((f) => f.toolCallId as string | undefined);
        const approvals = primary.frames.filter((f) => f.type === "ui_request" && f.request?.type === "tool_approval");
        const questions = primary.frames.filter((f) => f.type === "ui_request" && f.request?.type === "user_question");
        const approvalFor = (id: string): Frame | undefined => approvals.find((f) => f.request?.toolCall?.id === id);
        const finishedFor = (id: string): Frame | undefined => finished.find((f) => f.toolCallId === id);
        const mainBodies = bodies.filter((body) => userText(body.messages ?? []).includes("E2E main"));
        const readFinished = finishedFor("call_read");
        const truncation = readFinished?.truncation as { originalBytes: number; retainedBytes: number; spillPath?: string } | undefined;

        console.log("-- create session");
        check("stdio_attached.session_id", typeof attached.session_id === "string" && attached.session_id.length > 0, attached.session_id ?? "absent");
        const sessionPath = attached.session_path as string | undefined;
        check("stdio_attached.session_path", sessionPath !== undefined && isAbsolute(sessionPath) && existsSync(sessionPath), sessionPath ?? "absent");
        check("create_agent.agent (--agent scout)", mainBodies.length > 0 && JSON.stringify(mainBodies[0]).includes(MARKER), mainBodies.length > 0 ? "scout instructions in the first request" : "no main request");
        check("create_agent.model (--model other-model)", mainBodies[0]?.model === EXPECTED_MODEL, mainBodies[0]?.model ?? "absent");
        check("create_agent.effort (--effort low)", mainBodies[0]?.reasoning_effort === EXPECTED_EFFORT, mainBodies[0]?.reasoning_effort ?? "absent");
        check("turn_finished.requestId (req-main-1)", turn.requestId === EXPECTED_REQUEST_ID, turn.requestId ?? "absent");
        check("turn_finished.finalText", turn.finalText === "Done.", turn.finalText ?? "absent");
        check("turn_finished.joinedRequestIds (req-join-1)", Array.isArray(turn.joinedRequestIds) && turn.joinedRequestIds.includes("req-join-1"), turn.joinedRequestIds ?? "absent");

        console.log("-- tools");
        const expectedIds = ["call_read", "call_root_write", "call_question", "call_fg", "call_async"];
        const unpaired = [
            ...startedIds.filter((id) => id === undefined || !finishedIds.includes(id)),
            ...finishedIds.filter((id) => id === undefined || !startedIds.includes(id)),
        ];
        const notStarted = expectedIds.filter((id) => !startedIds.includes(id));
        check("tool_started and tool_finished ids pair", unpaired.length === 0 && notStarted.length === 0,
            { unpaired, notStarted });
        const deniedStream = [...startedIds, ...finishedIds].filter((id) => id === "call_denied_main");
        check("a denied call has neither tool_started nor tool_finished", deniedStream.length === 0, deniedStream.length === 0 ? "neither" : deniedStream);
        check("read under --read-root: no error, no approval", readFinished !== undefined && readFinished.isError !== true && approvalFor("call_read") === undefined, readFinished?.isError ?? "absent");
        const originalBytes = truncation?.originalBytes ?? 0;
        check("tool_finished.truncation.originalBytes", originalBytes > TRUNCATION_CEILING_BYTES, originalBytes || "absent");
        check("tool_finished.truncation.retainedBytes", truncation !== undefined && truncation.retainedBytes < originalBytes, truncation?.retainedBytes ?? "absent");
        const spill = truncation?.spillPath;
        check("tool_finished.truncation.spillPath", spill !== undefined && isAbsolute(spill) && existsSync(spill) && statSync(spill).size === originalBytes, spill ?? "absent");
        check("write under --write-root: no approval, file written", approvalFor("call_root_write") === undefined && existsSync(join(outDir, "root-note.txt")), existsSync(join(outDir, "root-note.txt")) ? "written" : "absent");

        console.log("-- approvals and denials");
        for (const [label, id, file] of [
            ["main session", "call_denied_main", "main-denied.txt"],
            ["foreground child", "call_fg_write", "fg-denied.txt"],
            ["background child", "call_bg_write", "bg-denied.txt"],
        ] as const) {
            const approval = approvalFor(id);
            check(`${label}: approval ui_request timeoutMs (${id})`, approval?.timeoutMs === ANSWER_TIMEOUT_MS, approval?.timeoutMs ?? "no approval ui_request");
            check(`${label}: write denied (${file} absent)`, !existsSync(join(harbor, file)), existsSync(join(harbor, file)) ? "file written" : "absent");
        }
        const fgFinished = finishedFor("call_fg");
        check("tool_finished.agentName (subagent agent scout)", fgFinished?.agentName === "scout", fgFinished?.agentName ?? "absent");
        check("task_notification arrives (background async_subagent)", notification !== undefined, notification === undefined ? "no task_notification" : "arrived");
        check("task_notification.agentName (async_subagent agent scout)", notification?.agentName === "scout", notification?.agentName ?? "absent");

        console.log("-- questions and timeouts");
        const question = questions[0];
        const questionDone = finishedFor("call_question");
        const waitedMs = question !== undefined && questionDone !== undefined ? questionDone.at - question.at : -1;
        check("ui_request.timeoutMs (user_question)", questions.length > 0 && questions.every((f) => f.timeoutMs === ANSWER_TIMEOUT_MS), questions.map((f) => f.timeoutMs ?? "absent"));
        check("ask_user tool_finished arrives after the answer timeout", waitedMs >= ANSWER_TIMEOUT_MS - 250 && waitedMs <= ANSWER_TIMEOUT_MS + 3000, `${waitedMs}ms`);
        check("create process exit", mainExit === 0, mainExit === 0 ? "0" : `${mainExit}: ${mainStderr.trim()}`);

        console.log("-- resume the saved session");
        if (sessionPath === undefined) {
            check("resume.session_id", false, "no session_path to resume");
        } else {
            const resumed = spawnStdio("resume", ["--resume", sessionPath, "--home", home]);
            const again = await waitFor("resumed stdio_attached", () => resumed.frames.find((f) => f.type === "stdio_attached"), 30_000);
            check("resume.session_id", again.session_id === attached.session_id, again.session_id ?? "absent");
            const schema = { type: "object", properties: { gold: { type: "integer" } }, required: ["gold"] };
            const turnFor = (id: string) => waitFor(`turn ${id}`, () => resumed.frames.find((f) => f.type === "turn_finished" && f.requestId === id), 30_000);
            resumed.send({ type: "prompt", content: "E2E gold: count it.", requestId: "req-gold-1", outputSchema: schema });
            const counted = await turnFor("req-gold-1");
            check("turn_finished.output", JSON.stringify(counted.output) === '{"gold":3}', counted.output ?? counted.outputError ?? "absent");
            resumed.send({
                type: "prompt", content: "E2E gold: count the silver.", requestId: "req-gold-2",
                outputSchema: { ...schema, required: ["silver"] },
            });
            const missing = await turnFor("req-gold-2");
            check("turn_finished.outputError", missing.outputError === "output.silver is missing" && missing.output === undefined, missing.outputError ?? "absent");
            resumed.send({ type: "prompt", content: "E2E gold: never runs.", requestId: "req-gold-3", outputSchema: { pattern: "x" } });
            const refused = await waitFor("prompt_rejected", () => resumed.frames.find((f) => f.type === "prompt_rejected"), 30_000);
            check("prompt_rejected for an unsupported schema keyword", refused.requestId === "req-gold-3", refused.reason ?? "absent");
            resumed.closeInput();
            const resumeExit = await resumed.child.exited;
            check("resume process exit", resumeExit === 0, resumeExit === 0 ? "0" : `${resumeExit}: ${(await resumed.stderr()).trim()}`);
        }

        console.log("-- session limits");
        const tally = spawnStdio("tally", [
            "--workspace", workspace, "--lifetime", "durable", "--home", home,
            "--max-tool-calls", "2", "--max-spend", "5", "--turn-deadline", "60",
        ]);
        const tallied = await waitFor("tally stdio_attached", () => tally.frames.find((f) => f.type === "stdio_attached"), 30_000);
        tally.send({ type: "prompt", content: "E2E tally: keep listing.", requestId: "req-tally-1" });
        const capped = await waitFor("tally turn", () => tally.frames.find((f) => f.type === "turn_finished"), 30_000);
        const ran = tally.frames.filter((f) => f.type === "tool_finished").length;
        check("--max-tool-calls 2 runs two calls and withholds the third", ran === 2, ran);
        check("turn_finished.limits (an unknown price does not stop the session)",
            JSON.stringify(capped.limits) === '{"toolCalls":2,"spendUsd":0,"unpricedCalls":3,"reached":"max_tool_calls"}', capped.limits ?? "absent");
        tally.closeInput();
        await tally.child.exited;
        const tallyAgain = spawnStdio("tally resume", ["--resume", tallied.session_path as string, "--home", home]);
        await waitFor("resumed tally", () => tallyAgain.frames.find((f) => f.type === "stdio_attached"), 30_000);
        tallyAgain.send({ type: "prompt", content: "E2E tally: once more.", requestId: "req-tally-2" });
        const spent = await waitFor("tally prompt_rejected", () => tallyAgain.frames.find((f) => f.type === "prompt_rejected"), 30_000);
        check("a resumed session past its limit refuses a prompt", spent.requestId === "req-tally-2" && String(spent.reason).includes("limit of 2 tool calls"), spent.reason ?? "absent");
        tallyAgain.closeInput();
        await tallyAgain.child.exited;

        const tide = spawnStdio("tide", ["--workspace", workspace, "--home", home, "--turn-deadline", "1"]);
        await waitFor("tide stdio_attached", () => tide.frames.find((f) => f.type === "stdio_attached"), 30_000);
        tide.send({ type: "prompt", content: "E2E tide: wait for it.", requestId: "req-tide-1" });
        const sentAt = Date.now();
        const late = await waitFor("tide turn", () => tide.frames.find((f) => f.type === "turn_finished"), 30_000);
        check("--turn-deadline 1 aborts the turn", late.outcome === "aborted" && late.limits?.reached === "turn_deadline" && late.at - sentAt < TIDE_MS,
            { outcome: late.outcome, reached: late.limits?.reached, ms: late.at - sentAt });
        tide.closeInput();
        await tide.child.exited;

        console.log("-- home fallback");
        const fallbackDir = join(userHome, ".vera");
        const fallbackFiles = existsSync(fallbackDir) ? readdirSync(fallbackDir, { recursive: true }) : [];
        check("--home does not fall back to HOME/.vera", fallbackFiles.length === 0, fallbackFiles.length === 0 ? "no files" : fallbackFiles.slice(0, 5));
    } finally {
        await cleanup();
    }

    console.log("-- processes");
    const leftover = await remainingProcesses(runRoot);
    check("no process left from this run", leftover.length === 0, leftover.length === 0 ? "none" : leftover.join(" | "));
    check("scratch folder removed", !existsSync(runRoot), existsSync(runRoot) ? "still present" : "removed");

    const failed = results.filter((result) => !result.pass).length;
    console.log(`${results.length - failed} passed, ${failed} failed`);
    return failed === 0 ? 0 : 1;
}

async function remainingProcesses(marker: string): Promise<string[]> {
    const deadline = Date.now() + 5_000;
    while (true) {
        const ps = Bun.spawn(["ps", "-axo", "pid=,command="], { stdout: "pipe", stderr: "ignore" });
        const listing = await new Response(ps.stdout as ReadableStream<Uint8Array>).text();
        await ps.exited;
        const matches = listing.split("\n").filter((line) => line.includes(marker) && Number.parseInt(line, 10) !== process.pid);
        if (matches.length === 0 || Date.now() >= deadline) return matches.map((line) => line.trim());
        await Bun.sleep(200);
    }
}

process.exitCode = await main();

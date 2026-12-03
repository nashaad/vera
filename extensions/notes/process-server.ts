import { isNotesRequestName } from "./request-names.ts";
import { NOTES_PROCESS_MAX_BODY_BYTES, errorReply, verifyCaller } from "./process-wire.ts";
import type { NotesRuntime } from "./runtime.ts";
import type { JsonValue } from "../../src/sdk/hooks.ts";

const ROUTE = /^\/r\/([a-z-]{1,64})$/;

export async function runNotesServer(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
    const profile = profileArgument(argv);
    const secret = await readSecret();
    let runtime: NotesRuntime;
    try {
        runtime = (await import("./runtime.ts")).openNotes(profile);
    } catch (error) {
        process.stdout.write(`${JSON.stringify({ error: error instanceof Error ? error.message : String(error) })}\n`);
        process.exit(1);
    }
    const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        maxRequestBodySize: NOTES_PROCESS_MAX_BODY_BYTES,
        idleTimeout: 0,
        fetch: (request) => answerNotesRequest(request, secret, runtime),
        error: (error) => reply({ error: error.message || "Notes request failed." }, 500),
    });
    let stopping = false;
    const stop = (): void => {
        if (stopping) return;
        stopping = true;
        void server.stop(true);
        try { runtime.dispose(); } catch (error) { console.error("Notes shutdown failed:", error); }
        process.exit(0);
    };
    process.stdin.on("end", stop);
    process.stdin.on("close", stop);
    process.on("SIGTERM", stop);
    process.on("SIGINT", stop);
    process.stdin.resume();
    process.stdout.write(`${JSON.stringify({ url: `http://127.0.0.1:${server.port}` })}\n`);
}

type FailureReport = (name: string, error: unknown) => void;

const logFailure: FailureReport = (name, error) => console.error(`Notes request ${name} failed:`, error);

export async function answerNotesRequest(
    request: Request,
    secret: string,
    runtime: Pick<NotesRuntime, "handle">,
    report: FailureReport = logFailure,
): Promise<Response> {
    const match = ROUTE.exec(new URL(request.url).pathname);
    const name = match?.[1];
    if (request.method !== "POST" || name === undefined || !isNotesRequestName(name)) {
        return reply({ error: "Unknown Notes request." }, 404);
    }
    const header = request.headers.get("authorization") ?? "";
    const caller = header.startsWith("Bearer ") ? verifyCaller(secret, header.slice(7)) : undefined;
    if (caller === undefined) return reply({ error: "The Notes token is not valid." }, 401);
    let payload: JsonValue;
    try {
        payload = await request.json() as JsonValue;
    } catch {
        return reply({ error: "The Notes request body is not JSON." }, 400);
    }
    try {
        const value = await runtime.handle(name, payload, { signal: request.signal, ...caller });
        return reply({ value });
    } catch (error) {
        const failure = errorReply(error);
        if (failure.status === 500) report(name, error);
        return reply(failure.body, failure.status);
    }
}

function reply(body: object, status = 200): Response {
    return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

function profileArgument(argv: readonly string[]): string {
    const index = argv.indexOf("--profile");
    const profile = index < 0 ? undefined : argv[index + 1];
    if (profile === undefined || profile.length === 0) {
        process.stderr.write("vera-notes needs --profile <directory>\n");
        process.exit(2);
    }
    return profile;
}

// The owner writes one secret line, then keeps stdin open for the life of the process.
function readSecret(): Promise<string> {
    return new Promise((resolve) => {
        let buffered = "";
        const onData = (chunk: Buffer | string): void => {
            buffered += chunk.toString();
            const newline = buffered.indexOf("\n");
            if (newline < 0) {
                if (buffered.length > 256) fail();
                return;
            }
            process.stdin.off("data", onData);
            process.stdin.off("end", fail);
            process.stdin.pause();
            const secret = buffered.slice(0, newline).trim();
            if (!/^[0-9a-f]{64}$/.test(secret)) fail();
            resolve(secret);
        };
        const fail = (): void => {
            process.stderr.write("vera-notes did not receive its secret\n");
            process.exit(2);
        };
        process.stdin.on("data", onData);
        process.stdin.once("end", fail);
    });
}

if (import.meta.main) await runNotesServer();

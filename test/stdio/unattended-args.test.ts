import { expect, test } from "bun:test";

import { parseStdioCommand } from "../../clients/stdio/args.ts";
import { MAX_UNATTENDED_ANSWER_TIMEOUT_MS } from "../../src/store/session-unattended.ts";

const CWD = "/work/project";
const MAX_SECONDS = MAX_UNATTENDED_ANSWER_TIMEOUT_MS / 1000;

function errorOf(args: string[]): string {
    const result = parseStdioCommand(args, CWD);
    if (result.ok) throw new Error(`expected an error for ${args.join(" ")}`);
    return result.error;
}

test("@core --unattended alone makes a create target with no answer wait", () => {
    expect(parseStdioCommand(["stdio", "--unattended"], CWD)).toEqual({
        ok: true,
        parsed: { target: { type: "create", unattended: {} } },
    });
});

test("@core --answer-timeout takes whole seconds and stores milliseconds", () => {
    expect(parseStdioCommand(["stdio", "--unattended", "--answer-timeout", "15"], CWD)).toEqual({
        ok: true,
        parsed: { target: { type: "create", unattended: { answerTimeoutMs: 15_000 } } },
    });
    expect(parseStdioCommand(["stdio", "--unattended", "--answer-timeout", String(MAX_SECONDS)], CWD))
        .toMatchObject({ ok: true, parsed: { target: { unattended: { answerTimeoutMs: MAX_UNATTENDED_ANSWER_TIMEOUT_MS } } } });
});

test("@core --answer-timeout without --unattended is refused, naming both flags", () => {
    expect(errorOf(["stdio", "--answer-timeout", "15"])).toBe("--answer-timeout needs --unattended.");
});

test("@core --answer-timeout refuses zero, fractions, text and values above the bound", () => {
    for (const value of ["0", "1.5", "-3", "soon", String(MAX_SECONDS + 1), "1e3"]) {
        expect(errorOf(["stdio", "--unattended", "--answer-timeout", value]))
            .toContain("--answer-timeout must be a whole number of seconds");
    }
});

test("@core --unattended cannot be given twice and cannot join --resume or --attach", () => {
    expect(errorOf(["stdio", "--unattended", "--unattended"])).toBe("--unattended can be given only once.");
    expect(errorOf(["stdio", "--resume", "latest", "--unattended"]))
        .toBe("--unattended only applies to a new session and cannot be used with --resume.");
    expect(errorOf(["stdio", "--attach", "agent-1", "--unattended"]))
        .toBe("--unattended only applies to a new session and cannot be used with --attach.");
});

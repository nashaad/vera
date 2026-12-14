import { expect, test } from "bun:test";

import { parseStdioCommand } from "../../clients/stdio/args.ts";
import { MAX_TURN_DEADLINE_MS } from "../../src/store/session-limits.ts";

const CWD = "/work/project";

function errorOf(args: string[]): string {
    const result = parseStdioCommand(args, CWD);
    if (result.ok) throw new Error(`expected an error for ${args.join(" ")}`);
    return result.error;
}

test("@core limit flags set a create target's limits in model units", () => {
    expect(parseStdioCommand(["stdio", "--turn-deadline", "90", "--max-tool-calls", "40", "--max-spend", "0.50"], CWD)).toEqual({
        ok: true,
        parsed: {
            target: {
                type: "create",
                limits: { turnDeadlineMs: 90_000, maxToolCalls: 40, maxSpendUsd: 0.5 },
            },
        },
    });
});

test("@core each limit flag works alone and without --unattended", () => {
    expect(parseStdioCommand(["stdio", "--max-spend", "2"], CWD)).toEqual({
        ok: true,
        parsed: { target: { type: "create", limits: { maxSpendUsd: 2 } } },
    });
    expect(parseStdioCommand(["stdio", "--max-tool-calls", "1"], CWD)).toEqual({
        ok: true,
        parsed: { target: { type: "create", limits: { maxToolCalls: 1 } } },
    });
});

test("@core no limit flag leaves the create target without limits", () => {
    const result = parseStdioCommand(["stdio", "--unattended"], CWD);
    expect(result).toEqual({ ok: true, parsed: { target: { type: "create", unattended: {} } } });
});

test("@core --turn-deadline takes whole seconds from 1 to the maximum", () => {
    expect(parseStdioCommand(["stdio", "--turn-deadline", "1"], CWD))
        .toMatchObject({ ok: true, parsed: { target: { limits: { turnDeadlineMs: 1_000 } } } });
    expect(parseStdioCommand(["stdio", "--turn-deadline", String(MAX_TURN_DEADLINE_MS / 1000)], CWD))
        .toMatchObject({ ok: true, parsed: { target: { limits: { turnDeadlineMs: MAX_TURN_DEADLINE_MS } } } });
    for (const value of ["0", "1.5", "-3", "soon", "1e3", String(MAX_TURN_DEADLINE_MS / 1000 + 1)]) {
        expect(errorOf(["stdio", "--turn-deadline", value]))
            .toBe(`--turn-deadline must be a whole number of seconds from 1 to 86400, not ${value}.`);
    }
});

test("@core --max-tool-calls takes a whole number above zero", () => {
    for (const value of ["0", "2.5", "-1", "many", "1e2", "+3"]) {
        expect(errorOf(["stdio", "--max-tool-calls", value]))
            .toBe(`--max-tool-calls must be a whole number above zero, not ${value}.`);
    }
});

test("@core --max-spend takes a plain decimal above zero and nothing else", () => {
    expect(parseStdioCommand(["stdio", "--max-spend", "0.50"], CWD))
        .toMatchObject({ ok: true, parsed: { target: { limits: { maxSpendUsd: 0.5 } } } });
    for (const value of ["0", "0.00", "-2", "1e2", "+2", "$2", "2 USD", "2.", ".5", "1,5"]) {
        expect(errorOf(["stdio", "--max-spend", value]))
            .toBe(`--max-spend must be a decimal amount above zero in US dollars, such as 2 or 0.50, not ${value}.`);
    }
});

test("@core each limit flag can be given only once", () => {
    expect(errorOf(["stdio", "--turn-deadline", "5", "--turn-deadline", "6"]))
        .toBe("--turn-deadline can be given only once.");
    expect(errorOf(["stdio", "--max-tool-calls", "5", "--max-tool-calls", "6"]))
        .toBe("--max-tool-calls can be given only once.");
    expect(errorOf(["stdio", "--max-spend", "5", "--max-spend", "6"]))
        .toBe("--max-spend can be given only once.");
});

test("@core limit flags need a value", () => {
    expect(errorOf(["stdio", "--max-spend", "--unattended"])).toBe("--max-spend needs a value.");
    expect(errorOf(["stdio", "--max-tool-calls"])).toBe("--max-tool-calls needs a value.");
});

test("@core limit flags cannot join --resume or --attach", () => {
    expect(errorOf(["stdio", "--resume", "latest", "--max-spend", "2"]))
        .toBe("--max-spend only applies to a new session and cannot be used with --resume.");
    expect(errorOf(["stdio", "--attach", "agent-1", "--turn-deadline", "30"]))
        .toBe("--turn-deadline only applies to a new session and cannot be used with --attach.");
    expect(errorOf(["stdio", "--resume", "latest", "--max-tool-calls", "3"]))
        .toBe("--max-tool-calls only applies to a new session and cannot be used with --resume.");
});

import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parseStdioCommand } from "../../clients/stdio/args.ts";

const CWD = "/work/project";

function errorOf(args: string[]): string {
    const result = parseStdioCommand(args, CWD);
    if (result.ok) throw new Error(`expected an error for ${args.join(" ")}`);
    return result.error;
}

test("@core bare stdio is a create target with no options set", () => {
    expect(parseStdioCommand(["stdio"], CWD)).toEqual({
        ok: true,
        parsed: { target: { type: "create" } },
    });
});

test("@core stdio create flags reach the target, with roots resolved against cwd", () => {
    const dir = mkdtempSync(join(tmpdir(), "stdio-args-"));
    try {
        const result = parseStdioCommand([
            "stdio",
            "--workspace", dir,
            "--permission-mode", "readonly",
            "--lifetime", "ephemeral",
            "--startup-profile", "bare",
            "--write-root", "out",
            "--write-root", "/abs/out",
            "--read-root", "../shared",
            "--agent", "crow",
            "--model", "chosen",
            "--effort", "high",
        ], CWD);
        expect(result).toEqual({
            ok: true,
            parsed: {
                target: {
                    type: "create",
                    workspace: dir,
                    approvalMode: "readonly",
                    lifetime: "ephemeral",
                    startupProfile: "bare",
                    writeRoots: ["/work/project/out", "/abs/out"],
                    readRoots: ["/work/shared"],
                    agent: "crow",
                    model: "chosen",
                    effort: "high",
                },
            },
        });
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test("@core --home resolves to an absolute path and works with attach and resume", () => {
    expect(parseStdioCommand(["stdio", "--home", "h"], CWD)).toEqual({
        ok: true,
        parsed: { target: { type: "create" }, home: "/work/project/h" },
    });
    expect(parseStdioCommand(["stdio", "--attach", "agent-1", "--home", "/abs"], CWD)).toEqual({
        ok: true,
        parsed: { target: { type: "attach", agentId: "agent-1" }, home: "/abs" },
    });
    expect(parseStdioCommand(["stdio", "--resume", "s1", "--home", "/abs"], CWD)).toEqual({
        ok: true,
        parsed: { target: { type: "resume", selector: "s1" }, home: "/abs" },
    });
});

test("@core create-only flags are refused with attach or resume and name the flag", () => {
    expect(errorOf(["stdio", "--attach", "a", "--model", "m"])).toContain("--model");
    expect(errorOf(["stdio", "--resume", "s", "--write-root", "/x"])).toContain("--write-root");
});

test("repeated single-value flags, missing values, and empty values are errors", () => {
    expect(errorOf(["stdio", "--agent", "a", "--agent", "b"])).toContain("--agent");
    expect(errorOf(["stdio", "--model"])).toContain("--model needs a value");
    expect(errorOf(["stdio", "--model", "--effort", "high"])).toContain("--model needs a value");
    expect(errorOf(["stdio", "--model", ""])).toContain("--model needs a value");
    expect(errorOf(["stdio", "--home", ""])).toContain("--home");
});

test("unknown flags, extra positionals, and attach with resume are errors", () => {
    expect(errorOf(["stdio", "--nope"])).toContain("--nope");
    expect(errorOf(["stdio", "extra"])).toContain("extra");
    expect(errorOf(["stdio", "--attach", "a", "--resume", "b"])).toContain("--attach and --resume");
});

test("invalid enums and a missing workspace directory are errors", () => {
    expect(errorOf(["stdio", "--permission-mode", "Not Valid!"])).toContain("--permission-mode");
    expect(errorOf(["stdio", "--lifetime", "forever"])).toContain("--lifetime");
    expect(errorOf(["stdio", "--startup-profile", "loud"])).toContain("--startup-profile");
    expect(errorOf(["stdio", "--workspace", "/definitely/not/a/dir"])).toContain("--workspace");
});

import { expect, test } from "bun:test";

import { PROJECT_CONTEXT_DELTA_MESSAGES } from "../../src/host/agent-registry/project-context-text.ts";
import { serveSessionEndpoint } from "../../src/host/pool/remote-endpoint.ts";
import type { SessionEndpoint } from "../../src/host/pool/session-endpoint.ts";

test("@core project context wire requests carry only a validated project block", async () => {
    const calls: unknown[] = [];
    const endpoint = {
        branchSyncDelta: async (id: string, cursor: string | null, request: unknown) => {
            calls.push([id, cursor, request]);
            return { status: "unchanged" };
        },
        applyBranchSync: async (id: string, delta: unknown, request: unknown) => {
            calls.push([id, delta, request]);
            return { status: "unchanged", turns: 0 };
        },
    } as unknown as SessionEndpoint;
    const signal = AbortSignal.timeout(1_000);
    const request = {
        project: { title: "Thread", firstSight: true, afterTimestamp: "2026-01-01T00:00:00.000Z" },
    };
    await serveSessionEndpoint(endpoint, "branchSyncDelta", ["thread", null, request], signal);
    expect(calls[0]).toEqual(["thread", null, request]);

    const delta = {
        status: "ready", cursor: null, nextCursor: "next", turns: 0, messages: [], attachments: [],
        project: { title: "Thread" },
    };
    await serveSessionEndpoint(endpoint, "applyBranchSync", ["coordinator", delta, { project: { title: "Thread" } }], signal);
    expect(calls[1]).toEqual(["coordinator", delta, { project: { title: "Thread" } }]);

    await expect(serveSessionEndpoint(
        endpoint, "branchSyncDelta", ["thread", null, { project: { title: "Thread", firstSight: false } }], signal,
    )).rejects.toThrow("Invalid project context request");
    await expect(serveSessionEndpoint(
        endpoint, "branchSyncDelta", ["thread", null, { project: { title: "Thread", afterTimestamp: 5 } }], signal,
    )).rejects.toThrow("Invalid project context request");
    await expect(serveSessionEndpoint(
        endpoint, "branchSyncDelta", ["thread", null, { project: "Thread" }], signal,
    )).rejects.toThrow("Invalid project context request");
});

test("@core project context deltas are validated before apply", async () => {
    let applied = 0;
    const endpoint = {
        applyBranchSync: async () => {
            applied += 1;
            return { status: "synced", turns: 1 };
        },
    } as unknown as SessionEndpoint;
    const signal = AbortSignal.timeout(1_000);
    const message = { role: "user", internal: true, content: [{ type: "text", text: "x" }] };
    const delta = (overrides: Record<string, unknown> = {}) => ({
        status: "ready",
        cursor: null,
        nextCursor: "next",
        turns: 1,
        messages: [message],
        attachments: [],
        project: { title: "Thread" },
        ...overrides,
    });
    const request = { project: { title: "Thread" } };

    await serveSessionEndpoint(endpoint, "applyBranchSync", ["coordinator", delta(), request], signal);
    expect(applied).toBe(1);

    await serveSessionEndpoint(endpoint, "applyBranchSync", [
        "coordinator",
        delta({ turns: 300, messages: Array.from({ length: 300 }, () => message) }),
        request,
    ], signal);
    expect(applied).toBe(2);

    for (const invalid of [
        delta({ messages: [{ ...message, role: "assistant" }] }),
        delta({ messages: [{ ...message, internal: false }] }),
        delta({ messages: [{ role: "user", internal: true, content: [{ type: "image_attachment", attachmentId: "a" }] }] }),
        delta({ messages: [{ role: "user", internal: true, content: [{ type: "text", text: "x".repeat(9_000) }] }] }),
        delta({ messages: [{
            role: "user",
            internal: true,
            content: [{ type: "text", text: `Person in thread "Thread":\n${"p".repeat(9_000)}` }],
        }] }),
        delta({ messages: [{
            role: "user",
            internal: true,
            content: [{
                type: "text",
                text: `Person in thread "Thread":\n${"p".repeat(8_000)}\n\nThread "Thread" replied:\n${"r".repeat(9_000)}`,
            }],
        }] }),
        delta({ messages: [{ role: "user", internal: true, content: [{ type: "text", text: `${"x".repeat(9_000)} [Cut nope` }] }] }),
        delta({ messages: Array.from({ length: PROJECT_CONTEXT_DELTA_MESSAGES + 1 }, () => message) }),
        delta({ attachments: [{ metadata: {}, data: "x" }] }),
        delta({ project: { } }),
    ]) {
        await expect(serveSessionEndpoint(
            endpoint, "applyBranchSync", ["coordinator", invalid, request], signal,
        )).rejects.toThrow("Invalid project context delta");
    }
    expect(applied).toBe(2);

    for (const length of [8_180, 8_192]) {
        for (const text of [
            `Thread "Thread" replied:\n${"r".repeat(length)}`,
            `Person in thread "Thread":\n${"p".repeat(length)}`,
            `Person in thread "Thread":\n${"p".repeat(length)}\n\nThread "Thread" replied:\n${"r".repeat(length)}`,
        ]) {
            await serveSessionEndpoint(endpoint, "applyBranchSync", [
                "coordinator",
                delta({ messages: [{ role: "user", internal: true, content: [{ type: "text", text }] }] }),
                request,
            ], signal);
        }
    }
    expect(applied).toBe(8);

    const marker = `\n\nThread "Thread" replied:\n`;
    const markedPerson = `person before${marker}person after`;
    await serveSessionEndpoint(endpoint, "applyBranchSync", [
        "coordinator",
        delta({ messages: [{
            role: "user",
            internal: true,
            content: [{
                type: "text",
                text: `Person in thread "Thread":\n${markedPerson}\n\nThread "Thread" replied:\n${"r".repeat(8_190)}`,
            }],
        }] }),
        request,
    ], signal);
    expect(applied).toBe(9);

    const cut = `${"x".repeat(4_000)}[Cut 1 byte from the middle. The full message is in thread "Thread".]${"x".repeat(4_000)}`;
    await serveSessionEndpoint(endpoint, "applyBranchSync", [
        "coordinator",
        delta({ messages: [{ role: "user", internal: true, content: [{ type: "text", text: cut }] }] }),
        request,
    ], signal);
    expect(applied).toBe(10);
});

test("@core an extension request cannot reach project context apply", async () => {
    const endpoint = {
        applyProjectContext: async () => {
            throw new Error("reached");
        },
    } as unknown as SessionEndpoint;
    await expect(serveSessionEndpoint(
        endpoint, "applyProjectContext", ["coordinator", {}, {}], AbortSignal.timeout(1_000),
    )).rejects.toThrow("Unknown session control request");
});

test("@core folder grant wire requests carry only exact folder paths", async () => {
    const calls: string[] = [];
    const endpoint = {
        appendFolderGrants: async (id: string, folders: readonly string[]) => {
            calls.push(`append:${id}:${folders.join(",")}`);
        },
        revokeFolderGrant: async (id: string, folder: string) => {
            calls.push(`revoke:${id}:${folder}`);
            return 1;
        },
    } as unknown as SessionEndpoint;
    const signal = AbortSignal.timeout(1_000);
    await serveSessionEndpoint(endpoint, "appendFolderGrants", ["coordinator", ["/work", "/work/two"]], signal);
    expect(calls).toEqual(["append:coordinator:/work,/work/two"]);
    expect(await serveSessionEndpoint(endpoint, "revokeFolderGrant", ["coordinator", "/work"], signal)).toBe(1);
    expect(calls[1]).toBe("revoke:coordinator:/work");
    for (const invalid of [
        [],
        [""],
        ["relative/work"],
        ["/work/*"],
        ["/work\0"],
        ["/work", 5],
        [[{
            kind: "action", when: { tool: "start_thread", verb: "write", path: "/work" },
            scope: "session", lifetime: "session",
        }]],
        Array.from({ length: 33 }, (_, index) => `/work/${index}`),
        [`/${"a".repeat(4_096)}`],
    ]) {
        await expect(serveSessionEndpoint(endpoint, "appendFolderGrants", ["coordinator", invalid], signal))
            .rejects.toThrow("Invalid folder grants request");
    }
    const capped = `/${"a".repeat(4_095)}`;
    await serveSessionEndpoint(endpoint, "appendFolderGrants", ["coordinator", [capped]], signal);
    expect(calls[2]).toBe(`append:coordinator:${capped}`);
    await expect(serveSessionEndpoint(endpoint, "revokeFolderGrant", ["coordinator", "relative/work"], signal))
        .rejects.toThrow("Invalid folder grant revoke request");
    await expect(serveSessionEndpoint(endpoint, "revokeFolderGrant", ["coordinator", "/work*"], signal))
        .rejects.toThrow("Invalid folder grant revoke request");
    expect(calls).toHaveLength(3);
});


import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { NotesProcess } from "../../../extensions/notes/notes-process.ts";
import { NotesProcessError, callNotesProcess } from "../../../extensions/notes/process-wire.ts";
import type { VeraExtensionRequestContext } from "../../../src/sdk/extensions.ts";

const SERVER = fileURLToPath(new URL("../../../extensions/notes/process-server.ts", import.meta.url));
const OWNER = fileURLToPath(new URL("../../../extensions/notes/notes-process.ts", import.meta.url));

const page: VeraExtensionRequestContext = {
    signal: new AbortController().signal,
    origin: { kind: "extension-page", extensionId: "vera.notes", pageId: "notes" },
};

function alive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
}

async function waitForExit(pid: number, ms: number): Promise<boolean> {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
        if (!alive(pid)) return true;
        await Bun.sleep(20);
    }
    return !alive(pid);
}

test("@core concurrent first requests share one Notes process", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-process-share-"));
    const starts = join(root, "starts.log");
    const wrapper = join(root, "counted-server.ts");
    writeFileSync(wrapper, [
        `import { appendFileSync } from "node:fs";`,
        `appendFileSync(${JSON.stringify(starts)}, "start\\n");`,
        `await (await import(${JSON.stringify(SERVER)})).runNotesServer();`,
    ].join("\n"));
    const notes = new NotesProcess({ profile: root, command: [process.execPath, wrapper, "--profile", root] });
    try {
        const [first, created, last] = await Promise.all([
            notes.request("list", {}, page),
            notes.request("create", { title: "Crow", text: "treasure" }, page),
            notes.request("list", {}, page),
        ]);
        expect(first).toMatchObject({ next_cursor: null });
        expect(created).toEqual({ id: expect.stringMatching(/^note_/) });
        expect(last).toMatchObject({ next_cursor: null });
        expect(await notes.request("list", {}, page)).toMatchObject({ notes: [{ title: "Crow" }] });
        expect(readFileSync(starts, "utf8")).toBe("start\n");
    } finally {
        await notes.dispose();
        rmSync(root, { recursive: true, force: true });
    }
});

test("@core the Notes process exits when its owner dies", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-process-owner-"));
    const owner = join(root, "owner.ts");
    writeFileSync(owner, [
        `const { NotesProcess } = await import(${JSON.stringify(OWNER)});`,
        `const notes = new NotesProcess({ profile: process.argv[2] });`,
        `await notes.request("list", {}, undefined);`,
        `console.log(notes.pid);`,
        `setInterval(() => {}, 1000);`,
    ].join("\n"));
    const parent = Bun.spawn([process.execPath, owner, root], { stdout: "pipe", stderr: "inherit" });
    try {
        const reader = parent.stdout.getReader();
        let output = "";
        while (!output.includes("\n")) {
            const chunk = await reader.read();
            if (chunk.done) break;
            output += new TextDecoder().decode(chunk.value);
        }
        const child = Number(output.trim());
        expect(Number.isSafeInteger(child) && child > 0).toBe(true);
        expect(alive(child)).toBe(true);
        parent.kill("SIGKILL");
        await parent.exited;
        expect(await waitForExit(child, 3_000)).toBe(true);
    } finally {
        parent.kill("SIGKILL");
        rmSync(root, { recursive: true, force: true });
    }
});

test("@core disposing closes stdin and the Notes process exits without a kill", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-process-dispose-"));
    const notes = new NotesProcess({ profile: root });
    try {
        await notes.request("list", {}, page);
        const pid = notes.pid!;
        const started = performance.now();
        await notes.dispose();
        expect(performance.now() - started).toBeLessThan(2_000);
        expect(alive(pid)).toBe(false);
        await expect(notes.request("list", {}, page)).rejects.toThrow("Notes extension is closed");
    } finally {
        await notes.dispose();
        rmSync(root, { recursive: true, force: true });
    }
});

test("@core a killed Notes process restarts on the next request", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-process-restart-"));
    const notes = new NotesProcess({ profile: root });
    try {
        const created = await notes.request("create", { title: "Kept", text: "on disk" }, page) as { id: string };
        const first = notes.pid!;
        process.kill(first, "SIGKILL");
        expect(await waitForExit(first, 2_000)).toBe(true);
        expect(await notes.request("read", { id: created.id }, page)).toEqual({ rev: 1, title: "Kept", text: "on disk" });
        expect(notes.pid).not.toBe(first);
        const second = notes.pid!;
        process.kill(second, "SIGKILL");
        const racing = await notes.request("list", {}, page).catch((error: unknown) => error);
        if (racing instanceof Error) expect(racing).toMatchObject({ message: "The Notes process stopped before it answered", status: 502 });
        else expect(racing).toMatchObject({ notes: [{ title: "Kept" }] });
        expect(await waitForExit(second, 2_000)).toBe(true);
        expect(await notes.request("list", {}, page)).toMatchObject({ notes: [{ title: "Kept" }] });
        expect(notes.pid).not.toBe(second);
    } finally {
        await notes.dispose();
        rmSync(root, { recursive: true, force: true });
    }
});

test("@core a token from another run or with changed claims gets 401", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-process-token-"));
    const notes = new NotesProcess({ profile: root });
    try {
        const endpoint = await notes.endpoint(page);
        const [claims, mac] = endpoint.token.split(".");
        const host = Buffer.from(JSON.stringify({ origin: { kind: "host-extension" }, caller: "acme.editor" })).toString("base64url");
        // The final character of a 32-byte signature carries two unused bits, so the next letter decodes the same.
        const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
        const respelled = `${claims}.${mac!.slice(0, -1)}${alphabet[alphabet.indexOf(mac!.at(-1)!) + 1]}`;
        expect(Buffer.from(respelled.split(".")[1]!, "base64url")).toEqual(Buffer.from(mac!, "base64url"));
        for (const token of ["", "x.y", `${host}.${mac}`, `${claims}.${"A".repeat(mac!.length)}`, respelled]) {
            const failure = await callNotesProcess({ url: endpoint.url, token }, "list", {}, page.signal).catch((error: unknown) => error);
            expect(failure).toBeInstanceOf(NotesProcessError);
            expect(failure).toMatchObject({ status: 401 });
        }
        expect(await callNotesProcess(endpoint, "list", {}, page.signal)).toEqual({ notes: [], next_cursor: null });
        const unknown = await fetch(`${endpoint.url}/r/compact`, { method: "POST", headers: { authorization: `Bearer ${endpoint.token}` }, body: "{}" });
        expect(unknown.status).toBe(404);
    } finally {
        await notes.dispose();
        rmSync(root, { recursive: true, force: true });
    }
});

test("a Notes store that cannot open reports why", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-notes-process-open-"));
    const profile = join(root, "profile");
    writeFileSync(profile, "not a directory");
    const notes = new NotesProcess({ profile });
    try {
        await expect(notes.request("list", {}, page)).rejects.toThrow("Notes could not open: EEXIST");
    } finally {
        await notes.dispose();
        rmSync(root, { recursive: true, force: true });
    }
});

test("@core a Notes process that keeps exiting is refused after five exits in a minute", async () => {
    const notes = new NotesProcess({ profile: "/unused", command: [process.execPath, "-e", "process.exit(3)"] });
    try {
        for (let attempt = 0; attempt < 5; attempt++) {
            await expect(notes.request("list", {}, page)).rejects.toThrow("exited before it was ready (exit 3)");
        }
        await expect(notes.request("list", {}, page)).rejects.toThrow("The Notes process keeps exiting");
    } finally {
        await notes.dispose();
    }
});

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { activate } from "../extension/extension";
import { activatePage } from "../extension/page-server";
import { boardOptions, fillHeight, heightChain } from "../extension/page";
import { conflictLine } from "../extension/tools";
import type { ToolRequest, ToolResult, ToolSpec } from "../extension/tools";

type Route = (request: Request, url: URL) => Response | Promise<Response>;

let profile = "";
let tools: Map<string, ToolSpec>;
let disposers: Array<() => void | Promise<void>>;
let routes: Map<string, Route>;

function fakeHost(pageUrl: string | undefined) {
    return {
        storage: { profile },
        tools: {
            register(spec: ToolSpec) {
                tools.set(spec.name, spec);
            },
        },
        pageUrl: (pageId: string) => (pageId === "whiteboard" ? pageUrl : undefined),
        onDispose(dispose: () => void | Promise<void>) {
            disposers.push(dispose);
        },
    };
}

function fakePage() {
    return {
        storage: { profile },
        route(path: string, handler: Route) {
            routes.set(path, handler);
        },
    };
}

async function call(name: string, input: Record<string, unknown>): Promise<ToolResult> {
    const spec = tools.get(name);
    if (!spec) throw new Error(`no tool ${name}`);
    return spec.run({ input } as ToolRequest);
}

function jsonRequest(method: string, body?: unknown): Request {
    return new Request("http://127.0.0.1/api", {
        method,
        headers: { "content-type": "application/json", "x-board-author": "anyone" },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
}

beforeEach(() => {
    profile = mkdtempSync(join(tmpdir(), "wb-test-"));
    tools = new Map();
    disposers = [];
    routes = new Map();
});

afterEach(async () => {
    for (const dispose of disposers) await dispose();
    rmSync(profile, { recursive: true, force: true });
});

describe("whiteboard tools", () => {
    test("registers three tools with storage permissions", () => {
        activate(fakeHost("http://127.0.0.1:1/x/excalidraw-whiteboard/whiteboard"));
        expect([...tools.keys()].sort()).toEqual(["whiteboard_create", "whiteboard_edit", "whiteboard_read"]);
        expect(tools.get("whiteboard_read")?.permissionOperation).toBe("extension.storage.read");
        expect(tools.get("whiteboard_create")?.permissionOperation).toBe("extension.storage.write");
        expect(tools.get("whiteboard_edit")?.permissionOperation).toBe("extension.storage.write");
    });

    test("create returns an id and a link to the page", async () => {
        activate(fakeHost("http://127.0.0.1:1/x/excalidraw-whiteboard/whiteboard"));
        const created = await call("whiteboard_create", { title: "Plan" });
        const id = createdId(created.output);
        expect(created.output).toContain("\nrev 1");
        expect(id).toMatch(/^[0-9a-f-]{36}$/);
        expect(created.presentation?.link).toEqual({ title: "Plan", page: "whiteboard", query: { board: id } });
    });

    test("create leaves the link out when the page is down", async () => {
        activate(fakeHost(undefined));
        const created = await call("whiteboard_create", { title: "Plan" });
        expect(created.presentation).toBeUndefined();
        expect(created.isError).toBeUndefined();
    });

    test("list is newest first and read describes shapes, labels and arrows", async () => {
        activate(fakeHost(undefined));
        const first = await call("whiteboard_create", { title: "First" });
        const second = await call("whiteboard_create", { title: "Second" });
        const firstId = createdId(first.output);
        const secondId = createdId(second.output);
        const listing = await call("whiteboard_read", {});
        expect(listing.output.split("\n")[0]).toContain(secondId);
        expect(listing.output.split("\n")[1]).toContain(firstId);

        const edit = await call("whiteboard_edit", {
            board: secondId,
            base_rev: 1,
            ops: [
                { op: "add", element: { id: "a", type: "box", x: 0, y: 0, width: 200, height: 100, text: "Start" } },
                { op: "add", element: { id: "b", type: "box", x: 300, y: 0, width: 200, height: 100, text: "End" } },
                { op: "add", element: { id: "ab", type: "arrow", from: "a", to: "b" } },
            ],
        });
        expect(edit.isError).toBeUndefined();
        expect(edit.output.split("\n")[0]).toBe("rev 2");

        const described = await call("whiteboard_read", { board: secondId });
        const lines = described.output.split("\n");
        expect(lines[0]).toBe("Second (rev 2)");
        expect(lines.some((line) => line.startsWith("a rectangle \"Start\""))).toBe(true);
        expect(lines.some((line) => line.startsWith("b rectangle \"End\""))).toBe(true);
        expect(lines.some((line) => line.includes("arrow a -> b"))).toBe(true);
    });

    test("a refused edit is a tool error with the refusal message", async () => {
        activate(fakeHost(undefined));
        const created = await call("whiteboard_create", { title: "Refused" });
        const id = createdId(created.output);
        const result = await call("whiteboard_edit", {
            board: id,
            base_rev: 1,
            ops: [{ op: "add", element: { type: "triangle" } }],
        });
        expect(result.isError).toBe(true);
        expect(result.output.length).toBeGreaterThan(0);
    });
});

describe("page sizing", () => {
    test("the chain from the root up to the document root is returned top down", () => {
        type Node = { name: string; parentElement: Node | null };
        const html: Node = { name: "html", parentElement: null };
        const body: Node = { name: "body", parentElement: html };
        const shell: Node = { name: "shell", parentElement: body };
        const root: Node = { name: "root", parentElement: shell };
        expect(heightChain(root).map((element) => element.name)).toEqual(["html", "body", "shell", "root"]);
    });

    test("every element in the chain gets a full height", () => {
        const elements = [{ style: { height: "" } }, { style: { height: "" } }];
        fillHeight(elements);
        expect(elements.map((element) => element.style.height)).toEqual(["100%", "100%"]);
    });
});

describe("board page options", () => {
    test("the mounted board exposes its handle as window.board, as the standalone page does", () => {
        const scope = globalThis as unknown as { window?: object };
        const saved = scope.window;
        scope.window = {};
        try {
            const options = boardOptions("/x/excalidraw-whiteboard/whiteboard/api", "b1");
            expect(options).toMatchObject({ api: "/x/excalidraw-whiteboard/whiteboard/api", boardId: "b1", author: "person" });
            const handle = { elements: () => [] };
            options.onReady(handle);
            expect((scope.window as { board?: unknown }).board).toBe(handle);
        } finally {
            scope.window = saved;
        }
    });
});

describe("conflict lines", () => {
    test("a text conflict shows the kept value and the value not applied", () => {
        const line = conflictLine({ id: 3, elementId: "b", field: "text", base: "Old", mine: "Billing", kept: "Orders", author: "agent" });
        expect(line).toBe('conflict 3 on b, text: kept "Orders", not applied "Billing"');
    });

    test("a delete conflict says one side deleted it and it was kept", () => {
        const line = conflictLine({ id: 3, elementId: "b", field: "deleted", base: "x", mine: "deleted", kept: "x", author: "agent" });
        expect(line).toBe("conflict 3 on b: one side deleted it, the other changed it, it was kept");
    });

    test("each value is cut at 80 characters", () => {
        const long = "x".repeat(120);
        const line = conflictLine({ id: 4, elementId: "c", field: "text", base: "", mine: long, kept: "k", author: "agent" });
        expect(line).toBe(`conflict 4 on c, text: kept "k", not applied "${"x".repeat(80)}"`);
    });
});

describe("whiteboard page server", () => {
    test("serves list and create under the same route names as the prototype", async () => {
        disposers.push(activatePage(fakePage()));
        expect([...routes.keys()].sort()).toEqual(["board", "boards", "bundle", "changes", "events", "resolve", "save"]);
        const created = await routes.get("boards")!(jsonRequest("POST", { title: "Untitled drawing" }), new URL("http://127.0.0.1/api/boards"));
        expect(created.status).toBe(201);
        const { id } = (await created.json()) as { id: string };
        const listed = await routes.get("boards")!(jsonRequest("GET"), new URL("http://127.0.0.1/api/boards"));
        const rows = (await listed.json()) as Array<{ id: string; title: string }>;
        expect(rows.map((row) => row.id)).toContain(id);
    });

    test("the bundle route answers with the built script", async () => {
        disposers.push(activatePage(fakePage()));
        const response = await routes.get("bundle")!(jsonRequest("GET"), new URL("http://127.0.0.1/api/bundle"));
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toContain("text/javascript");
    });
});

function createdId(output: string): string {
    return output.match(/^Created drawing (\S+)\.$/m)![1]!;
}

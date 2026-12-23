import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { activate } from "../extension/extension";
import { activatePage } from "../extension/page-server";
import { boardOptions, describeDrawing, fillHeight, heightChain, mount } from "../extension/page";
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
        Bun.sleepSync(3);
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
            const options = boardOptions("/x/excalidraw-whiteboard/whiteboard/api", "b1", () => {});
            expect(options).toMatchObject({ api: "/x/excalidraw-whiteboard/whiteboard/api", boardId: "b1", author: "person" });
            const handle = { elements: () => [], appState: () => ({ selectedElementIds: {} }) };
            options.onReady(handle);
            expect((scope.window as { board?: unknown }).board).toBe(handle);
        } finally {
            scope.window = saved;
        }
    });
});

describe("drawing context text", () => {
    const line = (id: string, x: number, text?: string) => ({ id, type: "rectangle", x, y: 2, width: 10, height: 20, ...(text === undefined ? {} : { type: "text", text }) });

    test("an empty drawing names the drawing and counts no elements", () => {
        const item = describeDrawing({ id: "b1", title: "Plan", elements: [], selected: {} });
        expect(item.label).toBe("Whiteboard: Plan");
        expect(item.text).toBe('Whiteboard drawing "Plan" (id b1), 0 elements, 0 selected.');
    });

    test("selected elements come first, with integer geometry and text", () => {
        const item = describeDrawing({
            id: "b1",
            title: "Plan",
            elements: [line("a", 1.4), line("b", 5.6, "Billing"), line("c", 9)],
            selected: { c: true },
        });
        const lines = item.text.split("\n");
        expect(lines[1]).toBe("- selected rectangle at (9, 2), size 10 x 20");
        expect(lines[2]).toBe("- rectangle at (1, 2), size 10 x 20");
        expect(lines[3]).toBe("- text at (6, 2), size 10 x 20: \"Billing\"");
    });

    test("deleted elements are left out", () => {
        const item = describeDrawing({
            id: "b1",
            title: "Plan",
            elements: [{ ...line("a", 1), isDeleted: true }, line("b", 2)],
            selected: {},
        });
        expect(item.text).toBe('Whiteboard drawing "Plan" (id b1), 1 elements, 0 selected.\n- rectangle at (2, 2), size 10 x 20');
    });

    test("the size cap stops early and says how many elements were left out", () => {
        const many = Array.from({ length: 4000 }, (_, index) => line(`e${index}`, index, "x".repeat(40)));
        const item = describeDrawing({ id: "b1", title: "Plan", elements: many, selected: {} });
        expect(new TextEncoder().encode(item.text).length).toBeLessThanOrEqual(60 * 1024 + 200);
        const last = item.text.split("\n").at(-1) ?? "";
        expect(last).toMatch(/^\d+ elements left out to keep this under 60 KiB\.$/);
        const left = Number(last.split(" ")[0]);
        expect(item.text.split("\n").length - 2 + left).toBe(4000);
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
        expect([...routes.keys()].sort()).toEqual(["board", "boards", "bundle", "changes", "delete", "events", "library-items", "preview", "resolve", "save", "star"]);
        const created = await routes.get("boards")!(jsonRequest("POST", { title: "Untitled drawing" }), new URL("http://127.0.0.1/api/boards"));
        expect(created.status).toBe(201);
        const { id } = (await created.json()) as { id: string };
        const listed = await routes.get("boards")!(jsonRequest("GET"), new URL("http://127.0.0.1/api/boards"));
        const { boards } = (await listed.json()) as { boards: Array<{ id: string; title: string }> };
        expect(boards.map((row) => row.id)).toContain(id);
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

describe("drawing address reported to the desktop", () => {
  const scope = globalThis as unknown as Record<string, unknown>;
  const names = ["location", "history", "fetch"];

  function run(search: string, fetcher?: () => Promise<unknown>) {
    const saved = names.map((name) => scope[name]);
    const visits: unknown[] = [];
    scope.location = { href: `http://x/page${search}` };
    scope.history = { state: null, replaceState: () => {} };
    scope.fetch = fetcher ?? (() => Promise.resolve({ ok: true, json: () => Promise.resolve({ id: "b9" }) }));
    const root = { style: {}, parentElement: null, replaceChildren: () => {} } as unknown as HTMLElement;
    const desktop = { setContextProvider: () => {}, recordVisit: (query: unknown) => visits.push(query) };
    const stop = mount(root, { api: "/api/", page: "/page", desktop } as never);
    const restore = () => names.forEach((name, i) => { scope[name] = saved[i]; });
    return { visits, stop, restore };
  }

  test("a drawing created from ?new=1 reports its board address", async () => {
    const run1 = run("?new=1");
    try {
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(run1.visits).toEqual([{ board: "b9" }]);
    } finally {
      run1.stop();
      run1.restore();
    }
  });

  test("a drawing opened by board id reports its board address", () => {
    const run2 = run("?board=b3");
    try {
      expect(run2.visits).toEqual([{ board: "b3" }]);
    } finally {
      run2.stop();
      run2.restore();
    }
  });
});

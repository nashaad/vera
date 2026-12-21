import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { startStoreServer } from "../share/store-server";
import type { StoreServer, People } from "../share/store-server";

const OUT_DIR = join(import.meta.dir, "../out/share-access");
const DATA_PATH = join(OUT_DIR, `access-${crypto.randomUUID()}.sqlite`);
const PEOPLE: People = {
  "key-ana": { name: "Ana", canEdit: true },
  "key-vic": { name: "Vic", canEdit: false },
};
const ADD_BOX = { op: "add", element: { type: "box", x: 0, y: 0, text: "Hello" } };

let server: StoreServer;
let boardId: string;

beforeAll(async () => {
  mkdirSync(OUT_DIR, { recursive: true });
  server = startStoreServer({ dataPath: DATA_PATH, people: PEOPLE, port: 0 });
  const created = await call("POST", "/v1/boards", "key-ana", { as: "person", title: "Access" });
  boardId = ((await created.json()) as { id: string }).id;
});

afterAll(() => {
  server.stop();
  for (const suffix of ["", "-wal", "-shm"]) {
    rmSync(DATA_PATH + suffix, { force: true });
  }
});

function call(method: string, path: string, key: string | undefined, body?: unknown): Promise<Response> {
  const headers: Record<string, string> = {};
  if (key !== undefined) {
    headers.authorization = `Bearer ${key}`;
  }
  if (body !== undefined) {
    headers["content-type"] = "application/json";
  }
  return fetch(`${server.url}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function patchBody(extra: Record<string, unknown>): Record<string, unknown> {
  return { as: "person", baseRev: 1, ops: [ADD_BOX], key: crypto.randomUUID(), ...extra };
}

function storedAuthors(): string[] {
  const db = new Database(DATA_PATH, { readonly: true });
  const rows = db.query<{ author: string }, []>("SELECT DISTINCT author FROM revisions").all();
  db.close();
  return rows.map((row) => row.author).sort();
}

describe("access keys", () => {
  test("a request with no key gets 401", async () => {
    const response = await call("GET", "/v1/boards", undefined);
    expect(response.status).toBe(401);
  });

  test("a request with an unknown key gets 401, on reads and writes alike", async () => {
    expect((await call("GET", "/v1/boards", "key-nobody")).status).toBe(401);
    expect((await call("POST", `/v1/boards/${boardId}/patch`, "key-nobody", patchBody({}))).status).toBe(401);
  });

  test("a key with no Bearer prefix gets 401", async () => {
    const response = await fetch(`${server.url}/v1/boards`, { headers: { authorization: "key-ana" } });
    expect(response.status).toBe(401);
  });
});

describe("view-only keys", () => {
  test("a view-only key can list and read the board", async () => {
    expect((await call("GET", "/v1/boards", "key-vic")).status).toBe(200);
    const read = await call("GET", `/v1/boards/${boardId}`, "key-vic");
    expect(read.status).toBe(200);
    expect(((await read.json()) as { id: string }).id).toBe(boardId);
  });

  test("a view-only key can watch: the current revision arrives on connect", async () => {
    const response = await call("GET", `/v1/boards/${boardId}/events`, "key-vic");
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    const { value } = await reader.read();
    await reader.cancel();
    expect(new TextDecoder().decode(value)).toContain('data: {"rev":1}\n\n');
  });

  test("the event stream sends a heartbeat about every 4 seconds", async () => {
    const response = await call("GET", `/v1/boards/${boardId}/events`, "key-vic");
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    const started = performance.now();
    let seen = "";
    while (!seen.includes(": heartbeat")) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      seen += decoder.decode(value);
    }
    const elapsed = performance.now() - started;
    await reader.cancel();
    expect(seen).toContain(": heartbeat");
    expect(elapsed).toBeGreaterThan(3500);
    expect(elapsed).toBeLessThan(5500);
  }, 10_000);

  test("a view-only key gets 403 on create, patch, save, and resolve", async () => {
    const save = { as: "person", baseRev: 1, changed: [{ id: "x", type: "box" }], key: "k1" };
    expect((await call("POST", "/v1/boards", "key-vic", { as: "person", title: "Nope" })).status).toBe(403);
    expect((await call("POST", `/v1/boards/${boardId}/patch`, "key-vic", patchBody({}))).status).toBe(403);
    expect((await call("POST", `/v1/boards/${boardId}/save`, "key-vic", save)).status).toBe(403);
    expect((await call("POST", "/v1/conflicts/1/resolve", "key-vic", { as: "person", choice: "mine" })).status).toBe(403);
  });

  test("a view-only key that sends an invalid write still gets 403, not a body error", async () => {
    const response = await call("POST", `/v1/boards/${boardId}/patch`, "key-vic", { ops: "nope" });
    expect(response.status).toBe(403);
  });

  test("a view-only key leaves the board untouched", async () => {
    const read = await call("GET", `/v1/boards/${boardId}`, "key-ana");
    expect(((await read.json()) as { rev: number }).rev).toBe(1);
  });
});

describe("authors come from the key", () => {
  test("a name sent in the body is ignored; the key's name is stored", async () => {
    const response = await call(
      "POST",
      `/v1/boards/${boardId}/patch`,
      "key-ana",
      patchBody({ author: "Mallory", name: "Mallory", baseRev: 1 }),
    );
    expect(response.status).toBe(200);
    expect(storedAuthors()).toEqual(["Ana"]);
  });

  test("an agent flag stores the agent name for the same key", async () => {
    const response = await call(
      "POST",
      `/v1/boards/${boardId}/patch`,
      "key-ana",
      patchBody({ as: "agent", baseRev: 2 }),
    );
    expect(response.status).toBe(200);
    expect(storedAuthors()).toEqual(["Ana", "Ana's agent"]);
  });

  test("a body that does not say person or agent is refused", async () => {
    const response = await call("POST", `/v1/boards/${boardId}/patch`, "key-ana", patchBody({ as: "Mallory" }));
    expect(response.status).toBe(400);
  });
});

describe("request validation", () => {
  test("a body over 8 MB is refused with 413", async () => {
    const padding = "x".repeat(8 * 1024 * 1024 + 16);
    const response = await call("POST", `/v1/boards/${boardId}/patch`, "key-ana", { as: "person", padding });
    expect(response.status).toBe(413);
  });

  test("a body that is not an object is refused", async () => {
    const response = await fetch(`${server.url}/v1/boards/${boardId}/patch`, {
      method: "POST",
      headers: { authorization: "Bearer key-ana", "content-type": "application/json" },
      body: "[1,2]",
    });
    expect(response.status).toBe(400);
  });

  test("a save whose changed items lack an id is refused", async () => {
    const response = await call("POST", `/v1/boards/${boardId}/save`, "key-ana", {
      as: "person",
      baseRev: 1,
      changed: [{ type: "box" }],
      key: "bad-save",
    });
    expect(response.status).toBe(400);
  });

  test("an unknown route gets 404 after the key check", async () => {
    const response = await call("GET", "/v1/nothing-here", "key-ana");
    expect(response.status).toBe(404);
  });

  test("a board refusal passes through with its code", async () => {
    const response = await call("POST", `/v1/boards/${boardId}/patch`, "key-ana", patchBody({ baseRev: 99 }));
    expect(response.status).toBe(409);
    expect(((await response.json()) as { code: string }).code).toBe("invalid_base_revision");
  });
});

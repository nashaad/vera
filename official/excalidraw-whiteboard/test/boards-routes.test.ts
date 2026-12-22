import { afterAll, describe, expect, test } from "bun:test";
import { boardRoutes } from "../routes";
import { localBoardService } from "../service";
import type { BoardService } from "../service";
import { openBoardStore } from "../store";
import { removeScratchFiles, scratchPath } from "./scratch";

afterAll(removeScratchFiles);

const BASE = "http://127.0.0.1/api";

function openService(name: string): { service: BoardService; close(): void } {
  const path = scratchPath(name);
  const store = openBoardStore(path);
  const service = localBoardService(store, path);
  return {
    service,
    close() {
      service.close();
      store.close();
    },
  };
}

function jsonRequest(method: string, body?: unknown): Request {
  return new Request(`${BASE}/x`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function errorOf(response: Response): Promise<{ status: number; code?: string }> {
  const body = (await response.json()) as { code?: string };
  return { status: response.status, code: body.code };
}

describe("board list, star and delete routes", () => {
  test("the list carries created_by, updated_at and starred, and starred=1 narrows it", async () => {
    const { service, close } = openService("routes-list");
    const routes = boardRoutes(service, { authorFor: () => "person" });
    const created = await routes.boards!(jsonRequest("POST", { title: "Plan" }), new URL(`${BASE}/boards`));
    const { id } = (await created.json()) as { id: string };
    await routes.boards!(jsonRequest("POST", { title: "Sketch" }), new URL(`${BASE}/boards`));
    await routes.star!(jsonRequest("POST", { id, starred: true }), new URL(`${BASE}/star`));

    const all = ((await (await routes.boards!(jsonRequest("GET"), new URL(`${BASE}/boards`))).json()) as { boards: Array<Record<string, unknown>> }).boards;
    expect(all).toHaveLength(2);
    expect(Object.keys(all[0]).sort()).toEqual(["created_by", "id", "rev", "starred", "title", "updated_at"]);
    const starred = ((await (await routes.boards!(jsonRequest("GET"), new URL(`${BASE}/boards?starred=1`))).json()) as { boards: Array<{ id: string; starred: number }> }).boards;
    expect(starred.map((row) => [row.id, row.starred])).toEqual([[id, 1]]);
    close();
  });

  test("the list is capped: limit defaults to 200 and is clamped to it, bad limits are refused, total counts every board", async () => {
    const { service, close } = openService("routes-limit");
    const routes = boardRoutes(service, { authorFor: () => "person" });
    for (const title of ["A", "B", "C"]) {
      await routes.boards!(jsonRequest("POST", { title }), new URL(`${BASE}/boards`));
    }
    const page = async (query: string) => (await (await routes.boards!(jsonRequest("GET"), new URL(`${BASE}/boards${query}`))).json()) as { boards: unknown[]; total: number };

    const two = await page("?limit=2");
    expect([two.boards.length, two.total]).toEqual([2, 3]);
    const clamped = await page("?limit=500");
    expect([clamped.boards.length, clamped.total]).toEqual([3, 3]);
    const defaults = await page("");
    expect([defaults.boards.length, defaults.total]).toEqual([3, 3]);
    for (const bad of ["0", "-1", "1.5", "abc", ""]) {
      const response = await routes.boards!(jsonRequest("GET"), new URL(`${BASE}/boards?limit=${bad}`));
      expect(response.status, `limit=${bad}`).toBe(400);
    }
    close();
  });

  test("star sets and clears the flag, and rejects a body without a true or false value", async () => {
    const { service, close } = openService("routes-star");
    const routes = boardRoutes(service, { authorFor: () => "person" });
    const created = await routes.boards!(jsonRequest("POST", { title: "Star me" }), new URL(`${BASE}/boards`));
    const { id } = (await created.json()) as { id: string };

    const starred = await routes.star!(jsonRequest("POST", { id, starred: true }), new URL(`${BASE}/star`));
    expect(starred.status).toBe(200);
    expect((await service.listStarred(200)).boards).toHaveLength(1);
    await routes.star!(jsonRequest("POST", { id, starred: false }), new URL(`${BASE}/star`));
    expect((await service.listStarred(200)).boards).toHaveLength(0);

    const bad = await routes.star!(jsonRequest("POST", { id, starred: "yes" }), new URL(`${BASE}/star`));
    expect(bad.status).toBe(400);
    close();
  });

  test("star and delete answer 405 to any method but POST, and change nothing", async () => {
    const { service, close } = openService("routes-method");
    const routes = boardRoutes(service, { authorFor: () => "person" });
    const created = await routes.boards!(jsonRequest("POST", { title: "Keep" }), new URL(`${BASE}/boards`));
    const { id } = (await created.json()) as { id: string };
    for (const name of ["star", "delete"]) {
      for (const method of ["GET", "PUT"]) {
        const response = await routes[name]!(jsonRequest(method), new URL(`${BASE}/${name}?id=${id}&starred=true`));
        expect(response.status, `${method} ${name}`).toBe(405);
      }
    }
    expect((await service.list(200)).boards.map((board) => [board.id, board.starred])).toEqual([[id, 0]]);
    close();
  });

  test("starring an unknown board answers 409 with unknown_board", async () => {
    const { service, close } = openService("routes-star-unknown");
    const routes = boardRoutes(service, { authorFor: () => "person" });
    const response = await routes.star!(jsonRequest("POST", { id: "missing", starred: true }), new URL(`${BASE}/star`));
    expect(await errorOf(response)).toEqual({ status: 409, code: "unknown_board" });
    close();
  });

  test("delete removes the board, and reading it afterwards answers unknown_board", async () => {
    const { service, close } = openService("routes-delete");
    const routes = boardRoutes(service, { authorFor: () => "person" });
    const created = await routes.boards!(jsonRequest("POST", { title: "Bin" }), new URL(`${BASE}/boards`));
    const { id } = (await created.json()) as { id: string };

    const deleted = await routes.delete!(jsonRequest("POST", { id }), new URL(`${BASE}/delete`));
    expect(deleted.status).toBe(200);
    expect((await service.list(200)).boards).toEqual([]);
    const read = await routes.board!(jsonRequest("GET"), new URL(`${BASE}/board?id=${id}`));
    expect(await errorOf(read)).toEqual({ status: 409, code: "unknown_board" });
    const again = await routes.delete!(jsonRequest("POST", { id }), new URL(`${BASE}/delete`));
    expect(await errorOf(again)).toEqual({ status: 409, code: "unknown_board" });
    close();
  });

  test("star and delete need an author, as the other writes do", async () => {
    const { service, close } = openService("routes-anonymous");
    const routes = boardRoutes(service, { authorFor: () => undefined });
    const star = await routes.star!(jsonRequest("POST", { id: "x", starred: true }), new URL(`${BASE}/star`));
    const remove = await routes.delete!(jsonRequest("POST", { id: "x" }), new URL(`${BASE}/delete`));
    expect(star.status).toBe(401);
    expect(remove.status).toBe(401);
    close();
  });
});

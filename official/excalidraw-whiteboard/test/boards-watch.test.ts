import { afterAll, describe, expect, test } from "bun:test";
import { boardRoutes } from "../routes";
import { localBoardService } from "../service";
import type { BoardService, WatchListener } from "../service";
import { openBoardStore } from "../store";
import { removeScratchFiles, scratchPath } from "./scratch";

afterAll(removeScratchFiles);

const BASE = "http://127.0.0.1/api";
// The watcher polls every 100 ms, so this is long enough for one poll.
const SETTLE_MS = 300;

function openService(name: string): { service: BoardService; store: ReturnType<typeof openBoardStore>; close(): void } {
  const path = scratchPath(name);
  const store = openBoardStore(path);
  const service = localBoardService(store, path);
  return {
    service,
    store,
    close() {
      service.close();
      store.close();
    },
  };
}

function recorder(): { listener: WatchListener; revisions: number[]; goneCount(): number } {
  const revisions: number[] = [];
  let gone = 0;
  return {
    listener: {
      onRevision: (rev) => revisions.push(rev),
      onGone: () => {
        gone += 1;
      },
    },
    revisions,
    goneCount: () => gone,
  };
}

describe("watching a board that gets deleted", () => {
  test("the watcher tells its listener once that the board is gone, then stops", async () => {
    const { service, store, close } = openService("watch-gone");
    const id = store.create("Watched", "person");
    const seen = recorder();
    const stop = service.watch(id, seen.listener);
    await Bun.sleep(SETTLE_MS);

    await service.deleteBoard(id);
    await Bun.sleep(SETTLE_MS);
    await Bun.sleep(SETTLE_MS);

    expect(seen.goneCount()).toBe(1);
    stop();
    close();
  });

  test("the event stream sends a gone event as its last data line, then ends", async () => {
    const { service, store, close } = openService("watch-sse");
    const id = store.create("Streamed", "person");
    const routes = boardRoutes(service, { authorFor: () => "person" });
    const response = await routes.events!(new Request(`${BASE}/events`), new URL(`${BASE}/events?id=${id}`));

    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let text = "";
    const readToEnd = async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          return;
        }
        text += decoder.decode(value);
      }
    };
    const finished = readToEnd();
    await Bun.sleep(SETTLE_MS);
    await service.deleteBoard(id);
    await Promise.race([finished, Bun.sleep(5000).then(() => Promise.reject(new Error("stream did not end")))]);

    const dataLines = text.split("\n").filter((line) => line.startsWith("data:"));
    expect(dataLines.at(-1)).toBe('data: {"gone":true}');
    expect(dataLines.filter((line) => line === 'data: {"gone":true}')).toHaveLength(1);
    close();
  });
});

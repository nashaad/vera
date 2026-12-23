import { chromium, type Browser, type Page } from "playwright-core";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { openBoardStore } from "../../store";
import type { BoardStore } from "../../store";
import { localBoardService } from "../../service";
import type { BoardService } from "../../service";
import type { Op } from "../../core/types";

export const ROOT = join(import.meta.dir, "../..");
export const LIVE_DIR = join(ROOT, "out/live");
const EXPECTED_CONSOLE = [/Permissions policy violation: unload/, /status of 404/];
const TOOL_KEYS: Record<string, string> = { selection: "v", rectangle: "r", ellipse: "o", arrow: "a", line: "l", freedraw: "p" };

export type Server = { origin: string; dbPath: string; boardId: string; store: BoardStore; agent: BoardService; stop(): Promise<void> };

export type PageHandle = { page: Page; errors: string[]; notFound: string[]; hosts: Set<string>; close(): Promise<void> };

function freePort(): number {
  const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("") });
  const port = Number(probe.port);
  probe.stop(true);
  return port;
}

export async function waitUntil(check: () => boolean | Promise<boolean>, timeoutMs: number, label: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) {
      return;
    }
    await Bun.sleep(25);
  }
  throw new Error(`timed out: ${label}`);
}

export async function startServer(runId: string): Promise<Server> {
  mkdirSync(LIVE_DIR, { recursive: true });
  const port = freePort();
  const dbPath = join(LIVE_DIR, `${runId}.sqlite`);
  const proc = Bun.spawn([process.execPath, "standalone.ts", "--port", String(port), "--data", dbPath], {
    cwd: ROOT,
    stdout: "ignore",
    stderr: "pipe",
  });
  const origin = `http://127.0.0.1:${port}`;
  await waitUntil(async () => (await fetch(`${origin}/api/boards`).then((r) => r.ok).catch(() => false)), 30000, "server up");
  await fetch(`${origin}/`);
  const boardId = ((await (await fetch(`${origin}/api/boards`)).json()) as { boards: Array<{ id: string }> }).boards[0]?.id ?? "";
  const store = openBoardStore(dbPath);
  const agent = localBoardService(store, dbPath);
  return {
    origin,
    dbPath,
    boardId,
    store,
    agent,
    async stop() {
      store.close();
      proc.kill();
      await proc.exited;
    },
  };
}

// Playwright finds the installed Chrome on macOS, Windows and Linux; CHROME_PATH overrides it.
export async function launchBrowser(): Promise<Browser> {
  const executablePath = process.env.CHROME_PATH;
  return executablePath === undefined
    ? chromium.launch({ channel: "chrome", headless: true })
    : chromium.launch({ executablePath, headless: true });
}

export async function openPage(browser: Browser, url: string): Promise<PageHandle> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const errors: string[] = [];
  const notFound: string[] = [];
  const hosts = new Set<string>();
  page.on("console", (message) => {
    if (message.type() === "error" && !EXPECTED_CONSOLE.some((pattern) => pattern.test(message.text()))) {
      errors.push(message.text());
    }
  });
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => hosts.add(new URL(request.url()).origin));
  page.on("response", (response) => {
    if (response.status() === 404) {
      notFound.push(response.url());
    }
  });
  await page.goto(url, { waitUntil: "load" });
  await page.waitForFunction(() => (window as unknown as { board?: unknown }).board !== undefined, undefined, { timeout: 20000 });
  return { page, errors, notFound, hosts, close: () => context.close() };
}

export async function elements(page: Page): Promise<Record<string, unknown>[]> {
  return page.evaluate(() => (window as unknown as { board: { elements(): Record<string, unknown>[] } }).board.elements());
}

export async function viewState(page: Page): Promise<{ zoom: number; scrollX: number; scrollY: number; selected: string[] }> {
  return page.evaluate(() => {
    const state = (window as unknown as { board: { appState(): Record<string, unknown> } }).board.appState();
    return {
      zoom: (state.zoom as { value: number }).value,
      scrollX: state.scrollX as number,
      scrollY: state.scrollY as number,
      selected: Object.keys((state.selectedElementIds as Record<string, boolean>) ?? {}).sort(),
    };
  });
}

export async function screenPoints(page: Page, points: [number, number][]): Promise<[number, number][]> {
  return page.evaluate((scene) => {
    const canvas = document.querySelector("canvas.interactive") as HTMLCanvasElement;
    const rect = canvas.getBoundingClientRect();
    const state = (window as unknown as { board: { appState(): Record<string, unknown> } }).board.appState();
    const zoom = (state.zoom as { value: number }).value;
    return scene.map(([x, y]) => [rect.left + (x + (state.scrollX as number)) * zoom, rect.top + (y + (state.scrollY as number)) * zoom]);
  }, points);
}

const EMPTY_SCENE_POINT: [number, number] = [1200, 700];

export async function focusCanvas(page: Page): Promise<void> {
  await page.keyboard.press("Escape");
  await page.keyboard.press("v");
  const [[x, y]] = await screenPoints(page, [EMPTY_SCENE_POINT]);
  await page.mouse.click(x, y);
}

export async function dragOnCanvas(page: Page, tool: keyof typeof TOOL_KEYS | null, points: [number, number][]): Promise<void> {
  if (tool) {
    await focusCanvas(page);
    await page.keyboard.press(TOOL_KEYS[tool]);
  }
  const [[startX, startY], ...rest] = await screenPoints(page, points);
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  for (const [x, y] of rest) {
    await page.mouse.move(x, y, { steps: 8 });
  }
  await page.mouse.up();
}

export async function clickScene(page: Page, point: [number, number]): Promise<void> {
  const [[x, y]] = await screenPoints(page, [point]);
  await page.mouse.click(x, y);
}

export async function agentPatch(server: Server, ops: Op[]): Promise<{ committedAt: number; createdIds: string[] }> {
  const current = await server.agent.read(server.boardId);
  const result = await server.agent.patch(server.boardId, { baseRev: current.rev, author: "agent", ops });
  return { committedAt: Date.now(), createdIds: result.createdIds };
}

export async function storedElements(server: Server): Promise<Record<string, unknown>[]> {
  return (await server.agent.read(server.boardId)).elements as unknown as Record<string, unknown>[];
}

export function row(status: "✅" | "⚠️" | "❌", name: string, value: string) {
  return { status, name, value };
}

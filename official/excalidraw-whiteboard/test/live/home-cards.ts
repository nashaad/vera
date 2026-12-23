import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Locator, Page } from "playwright-core";
import { boardRoutes } from "../../routes";
import type { BoardRoutes } from "../../routes";
import { localBoardService } from "../../service";
import { openBoardStore } from "../../store";
import type { Op } from "../../core/types";
import type { BoardStore } from "../../store";
import { LIVE_DIR, ROOT, dragOnCanvas, row } from "./harness";

type Row = ReturnType<typeof row>;

const HOME_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><title>Whiteboard</title>
<style>:root { --vera-text: #e6e6e6; --vera-text-muted: #b4b4b4; --vera-surface-panel: #1b1b1b; --vera-border: #262626; --vera-link: #7f9ff0; --vera-danger: #d16b5e; --vera-font-ui: system-ui; } body { margin: 0; background: #131313; }</style>
</head><body><div id="root" style="height: 100vh;"></div>
<script type="module">
import { mount } from "/home.js";
const desktop = { recordVisit() {}, setContextProvider() {} };
mount(document.getElementById("root"), { api: "/api/", page: "/", desktop });
</script>
</body></html>`;

// The Vera page server serves these routes in production. This stands in for it with the same route table.
async function homeBundle(): Promise<string> {
  const result = await Bun.build({ entrypoints: [join(ROOT, "extension/page.ts")], target: "browser", format: "esm" });
  return result.outputs[0].text();
}

function serveHome(routes: BoardRoutes) {
  return Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/") {
        return new Response(HOME_HTML, { headers: { "content-type": "text/html; charset=utf-8" } });
      }
      if (url.pathname === "/home.js") {
        return new Response(await homeBundle(), { headers: { "content-type": "text/javascript; charset=utf-8" } });
      }
      const name = url.pathname.slice("/api/".length);
      if (url.pathname.startsWith("/api/") && Object.hasOwn(routes, name)) {
        return routes[name](request, url);
      }
      return new Response("not found", { status: 404 });
    },
  });
}

function section(page: Page, title: string): Locator {
  return page.locator("section").filter({ has: page.getByRole("heading", { name: title, exact: true }) });
}

// Sketch and Plan get different shapes so their previews can be told apart. Notes stays empty for the empty state.
const SKETCH_OPS: Op[] = [
  { op: "add", element: { type: "ellipse", x: 60, y: 60, text: "Idea" } },
  { op: "add", element: { type: "diamond", x: 200, y: 120, text: "Choose" } },
  { op: "add", element: { type: "box", x: 80, y: 200, text: "Ship" } },
];

function planOps(): Op[] {
  return Array.from({ length: 12 }, (_, index) => ({
    op: "add" as const,
    element: { type: "box" as const, x: (index % 4) * 120, y: Math.floor(index / 4) * 90, text: `Step ${index + 1}` },
  }));
}

function drawSamples(store: BoardStore, ids: { plan: string; sketch: string }): void {
  store.patch(ids.sketch, { baseRev: 1, author: "person", ops: SKETCH_OPS });
  store.patch(ids.plan, { baseRev: 1, author: "agent", ops: planOps() });
}

// A card is the grandparent of its title link: link, then the text block, then the card.
function cardOf(scope: Locator, title: string): Locator {
  return scope.getByRole("link", { name: title, exact: true }).locator("xpath=../..");
}

async function checkCards(page: Page, store: BoardStore, ids: { plan: string; sketch: string; notes: string }): Promise<Row[]> {
  const rows: Row[] = [];
  const saved = section(page, "Saved");
  const recent = section(page, "Recent");
  await recent.getByRole("link", { name: "Plan", exact: true }).waitFor({ timeout: 15000 });

  const savedTitles = await saved.getByRole("link").allTextContents();
  const recentTitles = await recent.getByRole("link").allTextContents();
  const cardsOk = JSON.stringify(savedTitles) === JSON.stringify(["Sketch"]) && recentTitles.length === 3;
  rows.push(row(cardsOk ? "✅" : "❌", "home: Saved holds the starred drawing, Recent holds all three", `saved ${JSON.stringify(savedTitles)}, recent ${JSON.stringify(recentTitles)}`));

  const authorOk = (await recent.getByText(/^Made by the agent · /).count()) === 1 && (await recent.getByText(/^Made by you · /).count()) === 2;
  const timeOk = (await recent.getByText(/ · just now$/).count()) === 3;
  rows.push(row(authorOk && timeOk ? "✅" : "❌", "home: author and time on each card", `made-by labels ok ${authorOk}, time label ok ${timeOk}`));

  await cardOf(recent, "Notes").getByRole("button", { name: "Star", exact: true }).click();
  await cardOf(saved, "Notes").waitFor({ timeout: 15000 });
  const unstarShown = await cardOf(recent, "Notes").getByRole("button", { name: "Unstar", exact: true }).isVisible();
  rows.push(row(unstarShown ? "✅" : "❌", "home: star moves a drawing into Saved and the button reads Unstar", `unstar visible ${unstarShown}`));

  await cardOf(recent, "Plan").getByRole("button", { name: "Delete", exact: true }).click();
  const question = page.getByText('Delete "Plan"? Its history goes too.', { exact: true });
  await question.waitFor({ timeout: 5000 });
  await question.locator("xpath=../..").getByRole("button", { name: "Cancel", exact: true }).click();
  const cancelled = (await question.count()) === 0 && (await cardOf(recent, "Plan").count()) === 1;
  rows.push(row(cancelled ? "✅" : "❌", "home: delete asks inline, Cancel keeps the card", `card back ${cancelled}`));

  await cardOf(recent, "Plan").getByRole("button", { name: "Delete", exact: true }).click();
  await question.waitFor({ timeout: 5000 });
  await question.locator("xpath=../..").getByRole("button", { name: "Delete", exact: true }).click();
  await recent.getByRole("link", { name: "Plan", exact: true }).waitFor({ state: "detached", timeout: 15000 });
  const removed = (await store.list(200).boards).every((summary) => summary.id !== ids.plan);
  rows.push(row(removed ? "✅" : "❌", "home: confirmed delete removes the drawing from the store and the list", `gone from store ${removed}`));

  rows.push(await checkDeletedWhileOpen(page, store, ids.notes));
  await page.screenshot({ path: join(LIVE_DIR, "home-cards.png"), fullPage: true });
  return rows;
}

// The open page takes its drawing from the bundle route, so an edit after the delete reaches the store and gets unknown_board.
async function checkDeletedWhileOpen(page: Page, store: BoardStore, notesId: string): Promise<Row> {
  const context = page.context();
  const drawing = await context.newPage();
  await drawing.goto(`${new URL(page.url()).origin}/?board=${encodeURIComponent(notesId)}`);
  await drawing.waitForFunction(() => (window as unknown as { board?: unknown }).board !== undefined, undefined, { timeout: 20000 });
  store.deleteBoard(notesId);
  await dragOnCanvas(drawing, "rectangle", [[700, 300], [820, 380]]);
  try {
    await drawing.getByText("This drawing was deleted.", { exact: true }).waitFor({ timeout: 15000 });
    return row("✅", "open drawing deleted elsewhere shows \"This drawing was deleted.\"", "notice shown");
  } catch {
    return row("❌", "open drawing deleted elsewhere shows \"This drawing was deleted.\"", "notice not shown");
  } finally {
    await drawing.close();
  }
}

export async function caseHomeCards(browser: Browser, runId: string): Promise<Row[]> {
  mkdirSync(LIVE_DIR, { recursive: true });
  const dataPath = join(LIVE_DIR, `home-${runId}.sqlite`);
  const store = openBoardStore(dataPath);
  const service = localBoardService(store, dataPath);
  const server = serveHome(boardRoutes(service, { authorFor: () => "person" }));
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    const ids = {
      plan: store.create("Plan", "agent"),
      sketch: store.create("Sketch", "person"),
      notes: store.create("Notes", "person"),
    };
    store.setStarred(ids.sketch, true);
    drawSamples(store, ids);
    await page.goto(`http://127.0.0.1:${server.port}/`);
    const rows = await checkCards(page, store, ids);
    rows.push(row(errors.length === 0 ? "✅" : "❌", "home cards: no page errors", `${errors.length} errors`));
    return rows;
  } finally {
    await context.close();
    server.stop(true);
    service.close();
    store.close();
  }
}

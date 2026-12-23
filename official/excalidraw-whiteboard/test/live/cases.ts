import type { Page } from "playwright-core";
import type { Browser } from "playwright-core";
import {
  agentPatch,
  clickScene,
  focusCanvas,
  dragOnCanvas,
  elements,
  openPage,
  row,
  storedElements,
  viewState,
  waitUntil,
  type PageHandle,
  type Server,
} from "./harness";

type Row = ReturnType<typeof row>;
type Ctx = { browser: Browser; server: Server; person: PageHandle; shot(name: string): Promise<void> };

type Element = Record<string, unknown> & { id: string; type: string; x: number; y: number; isDeleted?: boolean };

function byId(list: Record<string, unknown>[], id: string): Element | undefined {
  return list.find((item) => item.id === id) as Element | undefined;
}

function texts(list: Record<string, unknown>[], text: string): Element[] {
  return list.filter((item) => item.text === text && !item.isDeleted) as Element[];
}

function newIds(list: Record<string, unknown>[], known: Set<string>, type: string): string[] {
  return list.filter((item) => !known.has(item.id as string) && item.type === type && !item.isDeleted).map((item) => item.id as string);
}

async function storeWaitFor(server: Server, check: (list: Record<string, unknown>[]) => boolean, label: string): Promise<void> {
  await waitUntil(async () => check(await storedElements(server)), 10000, label);
}

async function sceneWaitFor(page: Page, check: (list: Record<string, unknown>[]) => boolean, label: string): Promise<void> {
  await waitUntil(async () => check(await elements(page)), 10000, label);
}

export async function caseOpens(ctx: Ctx): Promise<Row[]> {
  const { errors, notFound } = ctx.person;
  const status = errors.length === 0 ? "✅" : "❌";
  return [row(status, "1 page opens with the board, no page errors", `${errors.length} errors; ${notFound.length} 404 (CJK font, not bundled)`)];
}

export async function caseDrawAndReload(ctx: Ctx): Promise<Row[]> {
  const { page } = ctx.person;
  const known = new Set((await storedElements(ctx.server)).map((item) => item.id as string));
  await dragOnCanvas(page, "rectangle", [[700, 300], [820, 380]]);
  await storeWaitFor(ctx.server, (list) => newIds(list, known, "rectangle").length === 1, "person box saved");
  await ctx.shot("02-person-box");
  const before = (await elements(page)).find((item) => item.type === "rectangle" && !known.has(item.id as string)) as Element;
  await page.reload({ waitUntil: "load" });
  await page.waitForFunction(() => (window as unknown as { board?: unknown }).board !== undefined, undefined, { timeout: 20000 });
  const after = (await elements(page)).find((item) => item.id === before.id) as Element | undefined;
  const moved = after ? Math.max(Math.abs(after.x - before.x), Math.abs(after.y - before.y)) : Number.NaN;
  return [row(moved <= 0.5 ? "✅" : "❌", "2 person draws a box; after save and reload it is in the same place", `box ${before.id.slice(0, 6)} moved ${Number.isNaN(moved) ? "missing" : moved.toFixed(2)} px`)];
}

export async function caseAgentAdds(ctx: Ctx): Promise<Row[]> {
  const { page } = ctx.person;
  await page.evaluate(() => ((window as unknown as { marker?: number }).marker = 7));
  const { committedAt } = await agentPatch(ctx.server, [{ op: "add", element: { type: "box", x: 900, y: 420, width: 160, height: 80, text: "Agent box" } }]);
  const detectedAt = await page.waitForFunction(
    () => (window as unknown as { board: { elements(): { text?: string }[] } }).board.elements().some((item) => item.text === "Agent box"),
    undefined,
    { timeout: 10000, polling: "raf" },
  ).then(() => Date.now());
  await ctx.shot("03-agent-box");
  const reloaded = await page.evaluate(() => (window as unknown as { marker?: number }).marker);
  return [row(reloaded === 7 ? "✅" : "❌", "3 agent adds a box; it appears on the open page with no reload", `${detectedAt - committedAt} ms, reload marker ${reloaded === 7 ? "kept" : "lost"}`)];
}

const ZOOM_IN_POINT: [number, number] = [129, 766];
const ZOOM_OUT_POINT: [number, number] = [33, 766];

export async function caseAgentEditKeepsView(ctx: Ctx): Promise<Row[]> {
  const { page } = ctx.person;
  await clickScene(page, [200, 150]);
  await page.mouse.click(ZOOM_IN_POINT[0], ZOOM_IN_POINT[1]);
  const before = await viewState(page);
  await agentPatch(ctx.server, [{ op: "change", id: "e2", set: { text: "Changed by agent" } }]);
  await sceneWaitFor(page, (list) => list.some((item) => item.text === "Changed by agent"), "agent text visible");
  const after = await viewState(page);
  const same = before.zoom === after.zoom && before.scrollX === after.scrollX && before.scrollY === after.scrollY && before.selected.join() === after.selected.join();
  await ctx.shot("04-agent-edit");
  const zoomed = before.zoom !== 1;
  await page.mouse.click(ZOOM_OUT_POINT[0], ZOOM_OUT_POINT[1]);
  return [row(same && zoomed ? "✅" : "❌", "4 agent edit shows without moving zoom, scroll or selection", `zoom ${before.zoom}→${after.zoom}, selected ${before.selected.length}→${after.selected.length}`)];
}

export async function caseUndo(ctx: Ctx): Promise<Row[]> {
  const { page } = ctx.person;
  const known = new Set((await storedElements(ctx.server)).map((item) => item.id as string));
  await dragOnCanvas(page, "rectangle", [[700, 520], [780, 580]]);
  await storeWaitFor(ctx.server, (list) => newIds(list, known, "rectangle").length === 1, "undo target saved");
  const personId = newIds(await storedElements(ctx.server), known, "rectangle")[0];
  await agentPatch(ctx.server, [{ op: "add", element: { type: "box", x: 1000, y: 560, width: 120, height: 60, text: "Kept box" } }]);
  await sceneWaitFor(page, (list) => list.some((item) => item.text === "Kept box"), "agent box visible before undo");
  await page.keyboard.press("ControlOrMeta+z");
  await storeWaitFor(ctx.server, (list) => byId(list, personId)?.isDeleted === true, "undo saved");
  const stored = await storedElements(ctx.server);
  const kept = texts(stored, "Kept box").length === 1;
  return [row(kept ? "✅" : "❌", "5 person undo removes own box, agent box stays", `own box deleted ${byId(stored, personId)?.isDeleted === true}, agent box present ${kept}`)];
}

export async function caseTypingHeld(ctx: Ctx): Promise<Row[]> {
  const { page } = ctx.person;
  await focusCanvas(page);
  await clickScene(page, [200, 120]);
  const { selected } = await viewState(page);
  if (selected.join() !== "e1") {
    throw new Error(`expected e1 selected, got ${selected.join() || "nothing"}`);
  }
  await page.keyboard.press("Enter");
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("Worker");
  await agentPatch(ctx.server, [{ op: "change", id: "e1", set: { text: "Assistant" } }]);
  await Bun.sleep(1200);
  const held = await page.evaluate(() => {
    const editor = document.querySelector(".excalidraw-wysiwyg") as HTMLTextAreaElement | null;
    return editor?.value ?? null;
  });
  await ctx.shot("06-typing-held");
  await page.keyboard.press("Escape");
  await waitUntil(async () => (await ctx.server.agent.openConflicts(ctx.server.boardId)).length > 0, 10000, "conflict recorded");
  await page.waitForSelector(".board-notice", { timeout: 10000 });
  const notice = await page.textContent(".board-notices");
  const conflicts = await ctx.server.agent.openConflicts(ctx.server.boardId);
  await ctx.shot("06-conflict-notice");
  const mine = conflicts[0]?.mine;
  const ok = held === "Worker" && mine === "Worker" && notice?.includes("changed twice") === true;
  return [row(ok ? "✅" : "❌", "6 typed text is held during agent edit; conflict shown, both texts kept", `editor "${held}", conflict mine ${JSON.stringify(mine)}, notice ${notice ? "shown" : "missing"}`)];
}

export async function caseUseMine(ctx: Ctx): Promise<Row[]> {
  const { page } = ctx.person;
  await page.click('.board-notices button:has-text("Use mine")');
  await waitUntil(async () => (await ctx.server.agent.openConflicts(ctx.server.boardId)).length === 0, 10000, "conflict resolved");
  const label = texts(await storedElements(ctx.server), "Worker").length;
  return [row(label >= 1 ? "✅" : "❌", "7 'Use mine' keeps the typed text", `stored label "Worker" count ${label}`)];
}

export async function caseSecondPage(ctx: Ctx): Promise<Row[]> {
  const other = await openPage(ctx.browser, `${ctx.server.origin}/?as=other`);
  try {
    const known = new Set((await elements(other.page)).map((item) => item.id as string));
    await dragOnCanvas(ctx.person.page, "ellipse", [[1100, 560], [1200, 640]]);
    await waitUntil(async () => (await elements(other.page)).some((item) => item.type === "ellipse" && !known.has(item.id as string)), 10000, "second page sees ellipse");
    const who = await fetch(`${ctx.server.origin}/api/board?id=${ctx.server.boardId}`, { headers: { "x-board-author": "other" } }).then((r) => r.json());
    return [row(who.you === "other" ? "✅" : "❌", "8 a second page sees the first page's edit; author comes from the server", `second page saw ellipse; board answer you=${who.you}`)];
  } finally {
    await other.close();
  }
}

export async function caseImageRefused(ctx: Ctx): Promise<Row[]> {
  const { page } = ctx.person;
  const before = (await elements(page)).length;
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array([137, 80, 78, 71])], "a.png", { type: "image/png" }));
    document.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true }));
    const drop = new DataTransfer();
    drop.items.add(new File([new Uint8Array([137, 80, 78, 71])], "b.png", { type: "image/png" }));
    document.dispatchEvent(new DragEvent("drop", { dataTransfer: drop, bubbles: true }));
  });
  await page.waitForSelector('.board-status:has-text("Images are not supported yet.")', { timeout: 5000 });
  await Bun.sleep(300);
  const after = await elements(page);
  const images = after.filter((item) => item.type === "image").length;
  await ctx.shot("09-image-refused");
  const ok = images === 0 && after.length === before;
  return [row(ok ? "✅" : "❌", "9 pasted or dropped image refused with a note", `images added ${images}, elements ${before}→${after.length}`)];
}

export async function caseHosts(ctx: Ctx): Promise<Row[]> {
  const foreign = [...ctx.person.hosts].filter((host) => host !== ctx.server.origin);
  return [row(foreign.length === 0 ? "✅" : "❌", "10 page loads nothing from other hosts", foreign.length === 0 ? `only ${ctx.server.origin}` : foreign.join(", "))];
}

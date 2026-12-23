import type { Page } from "playwright-core";
import type { Route } from "playwright-core";
import { agentPatch, clickScene, dragOnCanvas, elements, focusCanvas, row, storedElements, waitUntil, type Server } from "./harness";

import { ARROW_GAP } from "../../core/create";

type Ctx = { server: Server; person: { page: Page }; shot(name: string): Promise<void>; state: { arrowId?: string } };
type Row = ReturnType<typeof row>;
type Item = Record<string, unknown> & { id: string; type: string; x: number; y: number; width?: number; height?: number; isDeleted?: boolean; containerId?: string | null; text?: string; points?: [number, number][] };

function live(list: Record<string, unknown>[]): Item[] {
  return list.filter((item) => !item.isDeleted) as Item[];
}

export async function caseHandDrawn(ctx: Ctx): Promise<Row[]> {
  const { page } = ctx.person;
  await dragOnCanvas(page, "arrow", [[300, 600], [420, 640]]);
  await dragOnCanvas(page, "freedraw", [[500, 600], [520, 620], [540, 605], [560, 630], [580, 610], [600, 640]]);
  await dragOnCanvas(page, "line", [[300, 720], [450, 720]]);
  await dragOnCanvas(page, "arrow", [[600, 720], [760, 760]]);
  await clickScene(page, [680, 740]);
  await page.keyboard.press("Enter");
  await page.keyboard.type("note");
  await page.keyboard.press("Escape");
  await waitUntil(async () => live(await storedElements(ctx.server)).filter((item) => item.type === "arrow").length >= 2, 10000, "hand-drawn saved");
  await waitUntil(async () => live(await storedElements(ctx.server)).some((item) => item.type === "line"), 10000, "line saved");
  await waitUntil(async () => live(await storedElements(ctx.server)).some((item) => item.type === "freedraw"), 10000, "freedraw saved");
  await waitUntil(async () => live(await storedElements(ctx.server)).some((item) => item.type === "text" && item.text === "note"), 10000, "arrow label saved");
  await Bun.sleep(400);
  const before = live(await elements(page));
  await ctx.shot("11-hand-drawn");
  await page.reload({ waitUntil: "load" });
  await page.waitForFunction(() => (window as unknown as { board?: unknown }).board !== undefined, undefined, { timeout: 20000 });
  const after = live(await elements(page));
  const types = ["arrow", "freedraw", "line", "text"].every((type) => after.some((item) => item.type === type));
  const drift = before.filter((item) => item.type !== "text" || item.containerId == null).map((item) => {
    const match = after.find((other) => other.id === item.id);
    return match ? Math.max(Math.abs(match.x - item.x), Math.abs(match.y - item.y)) : Number.POSITIVE_INFINITY;
  });
  const worst = Math.max(...drift);
  return [row(types && worst <= 0.5 ? "✅" : "❌", "11 arrow, freehand, line, labelled arrow survive save and reload in place", `types ${types ? "all present" : "missing"}, worst drift ${Number.isFinite(worst) ? worst.toFixed(2) : "missing"} px`)];
}

export async function caseLabelRename(ctx: Ctx): Promise<Row[]> {
  const { page } = ctx.person;
  const known = new Set((await storedElements(ctx.server)).map((item) => item.id));
  await dragOnCanvas(page, "rectangle", [[400, 420], [560, 500]]);
  await waitUntil(async () => live(await storedElements(ctx.server)).some((item) => item.type === "rectangle" && !known.has(item.id)), 10000, "box saved");
  const box = live(await storedElements(ctx.server)).find((item) => item.type === "rectangle" && !known.has(item.id))!;
  await focusCanvas(page);
  await clickScene(page, [480, 420]);
  await page.keyboard.press("Enter");
  await page.keyboard.type("Box name");
  await page.keyboard.press("Escape");
  await waitUntil(async () => live(await storedElements(ctx.server)).some((item) => item.text === "Box name"), 10000, "label saved");
  await ctx.server.agent.patch(ctx.server.boardId, { baseRev: (await ctx.server.agent.read(ctx.server.boardId)).rev, author: "agent", ops: [{ op: "change", id: box.id, set: { text: "Renamed" } }] });
  await waitUntil(async () => live(await storedElements(ctx.server)).some((item) => item.text === "Renamed"), 10000, "rename saved");
  await Bun.sleep(400);
  await ctx.shot("12-rename");
  const labels = live(await storedElements(ctx.server)).filter((item) => item.type === "text" && item.containerId === box.id);
  const ok = labels.length === 1 && labels[0].text === "Renamed";
  return [row(ok ? "✅" : "❌", "12 person labels a box, agent renames it: one label, new name", `labels on box ${labels.length}, text ${JSON.stringify(labels.map((label) => label.text))}`)];
}

export async function caseArrowOffCentre(ctx: Ctx): Promise<Row[]> {
  const { page } = ctx.person;
  const known = new Set((await storedElements(ctx.server)).map((item) => item.id));
  await dragOnCanvas(page, "rectangle", [[800, 250], [900, 330]]);
  await dragOnCanvas(page, "rectangle", [[1000, 400], [1100, 480]]);
  await waitUntil(async () => live(await storedElements(ctx.server)).filter((item) => item.type === "rectangle" && !known.has(item.id)).length === 2, 10000, "two boxes saved");
  await dragOnCanvas(page, "arrow", [[890, 320], [1010, 440]]);
  await waitUntil(async () => live(await storedElements(ctx.server)).some((item) => item.type === "arrow" && !known.has(item.id)), 10000, "arrow saved");
  const firstBox = live(await elements(page)).find((item) => item.type === "rectangle" && item.x === 800 && !known.has(item.id))!;
  await dragOnCanvas(page, "selection", [[830, 250], [830, 220]]);
  await Bun.sleep(600);
  const dragged = live(await elements(page)).find((item) => item.id === firstBox.id)!.y - firstBox.y;
  await ctx.shot("13-arrow-drag");
  const pageArrow = live(await elements(page)).find((item) => item.type === "arrow" && !known.has(item.id))!;
  ctx.state.arrowId = pageArrow.id;
  const pageStart = [pageArrow.x, pageArrow.y];
  await waitUntil(async () => {
    const stored = live(await storedElements(ctx.server)).find((item) => item.id === pageArrow.id);
    return stored !== undefined && Math.abs(stored.x - pageArrow.x) < 0.5 && Math.abs(stored.y - pageArrow.y) < 0.5;
  }, 10000, "arrow stored");
  await page.reload({ waitUntil: "load" });
  await page.waitForFunction(() => (window as unknown as { board?: unknown }).board !== undefined, undefined, { timeout: 20000 });
  const reloaded = live(await elements(page)).find((item) => item.id === pageArrow.id)!;
  const jump = Math.max(Math.abs(reloaded.x - pageStart[0]), Math.abs(reloaded.y - pageStart[1]));
  const bound = Boolean(pageArrow.startBinding) && Boolean(pageArrow.endBinding);
  return [row(jump <= 0.5 && bound && dragged < -5 ? "✅" : "❌", "13 arrow between two boxes, attached off-centre; drag a box; no jump after save", `box dragged ${dragged.toFixed(0)} px, arrow bound ${bound}, arrow start moved ${jump.toFixed(2)} px on reload`)];
}

export async function caseAgentMovesBox(ctx: Ctx): Promise<Row[]> {
  const { page } = ctx.person;
  const arrow = live(await storedElements(ctx.server)).find((item) => item.id === ctx.state.arrowId)!;
  const box = live(await storedElements(ctx.server)).find((item) => item.id === (arrow.endBinding as { elementId: string }).elementId)!;
  await agentPatch(ctx.server, [{ op: "change", id: box.id, set: { x: 1080 } }]);
  await Bun.sleep(800);
  await ctx.shot("14-agent-moves");
  const stored = live(await storedElements(ctx.server)).find((item) => item.id === arrow.id)!;
  const end = [stored.x + stored.points![stored.points!.length - 1][0], stored.y + stored.points![stored.points!.length - 1][1]];
  const gap = Math.abs(end[0] - 1080);
  const pageArrow = live(await elements(page)).find((item) => item.id === arrow.id)!;
  const pageEnd = [pageArrow.x + pageArrow.points![pageArrow.points!.length - 1][0], pageArrow.y + pageArrow.points![pageArrow.points!.length - 1][1]];
  const pageGap = Math.abs(pageEnd[0] - 1080);
  return [row(gap <= ARROW_GAP && pageGap <= ARROW_GAP ? "✅" : "❌", "14 agent moves the second box; the arrow follows", `arrow end is ${gap.toFixed(1)} px from box edge in store, ${pageGap.toFixed(1)} px on page`)];
}

async function labelledBox(ctx: Ctx, corners: [[number, number], [number, number]], label: string): Promise<Item> {
  const { page } = ctx.person;
  const known = new Set((await storedElements(ctx.server)).map((item) => item.id));
  await dragOnCanvas(page, "rectangle", corners);
  await waitUntil(async () => live(await storedElements(ctx.server)).some((item) => item.type === "rectangle" && !known.has(item.id)), 10000, "box saved");
  const box = live(await storedElements(ctx.server)).find((item) => item.type === "rectangle" && !known.has(item.id))!;
  const [[x, y], [x2]] = corners;
  await clickScene(page, [(x + x2) / 2, y]);
  await page.keyboard.press("Enter");
  await page.keyboard.type(label);
  await page.keyboard.press("Escape");
  await waitUntil(async () => live(await storedElements(ctx.server)).some((item) => item.text === label), 10000, "label saved");
  return box;
}

export async function caseDeleteUndo(ctx: Ctx): Promise<Row[]> {
  const { page } = ctx.person;
  const box = await labelledBox(ctx, [[300, 300], [420, 380]], "Gone");
  await clickScene(page, [360, 300]);
  await page.keyboard.press("Delete");
  await waitUntil(async () => live(await storedElements(ctx.server)).every((item) => item.id !== box.id), 10000, "delete saved");
  await focusCanvas(page);
  await page.keyboard.press("ControlOrMeta+z");
  await waitUntil(async () => live(await storedElements(ctx.server)).some((item) => item.id === box.id), 10000, "undo saved");
  await Bun.sleep(600);
  await ctx.shot("15-delete-undo");
  const stored = await storedElements(ctx.server);
  const labelBack = stored.some((item) => item.type === "text" && item.text === "Gone" && !item.isDeleted);
  const conflicts = (await ctx.server.agent.openConflicts(ctx.server.boardId)).length;
  const onPage = (await elements(page)).some((item) => item.id === box.id && !item.isDeleted);
  const ok = labelBack && conflicts === 0 && onPage;
  return [row(ok ? "✅" : "❌", "15 delete then undo brings the box and its label back, no conflict", `label back ${labelBack}, conflicts ${conflicts}, on page ${onPage}`)];
}

export async function caseDeleteAgainstRename(ctx: Ctx): Promise<Row[]> {
  const { page } = ctx.person;
  const box = await labelledBox(ctx, [[560, 640], [680, 700]], "Person");
  let heldSave: Route | undefined;
  await page.route("**/api/save", (route) => {
    if (heldSave) {
      void route.continue();
      return;
    }
    heldSave = route;
  });
  await clickScene(page, [620, 640]);
  await page.keyboard.press("Delete");
  await waitUntil(() => heldSave !== undefined, 10000, "delete save held");
  await agentPatch(ctx.server, [{ op: "change", id: box.id, set: { text: "Agent name" } }]);
  await heldSave!.continue();
  await page.unroute("**/api/save");
  await waitUntil(async () => (await ctx.server.agent.openConflicts(ctx.server.boardId)).some((item) => item.field === "deleted"), 10000, "deleted conflict recorded");
  await page.waitForSelector('.board-notices button:has-text("Delete anyway")', { timeout: 10000 });
  await ctx.shot("16-delete-vs-rename");
  const notice = (await page.textContent(".board-notices")) ?? "";
  const back = await waitUntil(async () => (await elements(page)).some((item) => item.text === "Agent name" && item.containerId === box.id && !item.isDeleted), 10000, "box back on page").then(() => true, () => false);
  await page.click('.board-notices button:has-text("Delete anyway")');
  await waitUntil(async () => live(await storedElements(ctx.server)).every((item) => item.id !== box.id), 10000, "deleted everywhere");
  const removedEverywhere = live(await storedElements(ctx.server)).every((item) => item.id !== box.id);
  await Bun.sleep(400);
  const gone = (await elements(page)).every((item) => item.id !== box.id || item.isDeleted === true);
  const ok = back && notice.includes("kept because someone else changed it") && removedEverywhere && gone;
  return [row(ok ? "✅" : "❌", "16 delete from old revision vs agent rename: box returns with agent text, notice, 'Delete anyway' removes it everywhere", `back on page ${back}, notice ${notice.includes("kept because") ? "shown" : "missing"}, removed in store ${removedEverywhere}, gone on page ${gone}`)];
}

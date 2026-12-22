import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agentPatch, elements, launchBrowser, LIVE_DIR, openPage, startServer, waitUntil } from "./harness";
import * as cases from "./cases";
import * as drawn from "./cases-drawn";
import { caseHomeCards } from "./home-cards";

const RUN_ID = `run-${new Date().toISOString().replace(/[:.]/g, "-")}`;
const LATENCY_EDITS = 20;

type Row = { status: string; name: string; value: string };

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

async function latencyRow(server: Awaited<ReturnType<typeof startServer>>, person: Awaited<ReturnType<typeof openPage>>): Promise<Row> {
  const samples: number[] = [];
  for (let index = 0; index < LATENCY_EDITS; index += 1) {
    const text = `latency ${index} ${Math.random().toString(36).slice(2, 6)}`;
    const { committedAt } = await agentPatch(server, [{ op: "change", id: "e1", set: { text } }]);
    const detectedAt = await person.page.waitForFunction(
      (wanted) => (window as unknown as { board: { elements(): { text?: string }[] } }).board.elements().some((item) => item.text === wanted),
      text,
      { timeout: 10000, polling: "raf" },
    ).then(() => Date.now());
    samples.push(detectedAt - committedAt);
  }
  const worst = Math.max(...samples);
  return { status: worst < 1000 ? "✅" : "⚠️", name: `latency, ${LATENCY_EDITS} agent edits, commit to change in page`, value: `median ${median(samples).toFixed(0)} ms, worst ${worst.toFixed(0)} ms` };
}

async function main(): Promise<void> {
  const server = await startServer(RUN_ID);
  const shotDir = join(LIVE_DIR, RUN_ID);
  mkdirSync(shotDir, { recursive: true });
  const seed = [
    { op: "add" as const, element: { id: "e1", type: "box" as const, x: 100, y: 120, width: 200, height: 100, text: "Old" } },
    { op: "add" as const, element: { id: "e2", type: "box" as const, x: 500, y: 120, width: 200, height: 100, text: "Other" } },
  ];
  const browser = await launchBrowser();
  const rows: Row[] = [];
  try {
  await agentPatch(server, seed);
  const person = await openPage(browser, `${server.origin}/?as=person`);
  const ctx = {
    browser,
    server,
    person,
    state: {} as { arrowId?: string },
    shot: async (name: string) => {
      await person.page.screenshot({ path: join(shotDir, `${name}.png`) });
    },
  };
  const steps: [string, () => Promise<Row[]>][] = [
    ["opens", () => cases.caseOpens(ctx)],
    ["draw", () => cases.caseDrawAndReload(ctx)],
    ["agent-adds", () => cases.caseAgentAdds(ctx)],
    ["agent-edit-view", () => cases.caseAgentEditKeepsView(ctx)],
    ["undo", () => cases.caseUndo(ctx)],
    ["typing-held", () => cases.caseTypingHeld(ctx)],
    ["use-mine", () => cases.caseUseMine(ctx)],
    ["second-page", () => cases.caseSecondPage(ctx)],
    ["image", () => cases.caseImageRefused(ctx)],
    ["hosts", () => cases.caseHosts(ctx)],
    ["hand-drawn", () => drawn.caseHandDrawn(ctx)],
    ["rename", () => drawn.caseLabelRename(ctx)],
    ["arrow-drag", () => drawn.caseArrowOffCentre(ctx)],
    ["agent-moves", () => drawn.caseAgentMovesBox(ctx)],
    ["delete-undo", () => drawn.caseDeleteUndo(ctx)],
    ["delete-vs-rename", () => drawn.caseDeleteAgainstRename(ctx)],
  ];
    for (const [name, step] of steps) {
      try {
        rows.push(...(await step()));
      } catch (error) {
        rows.push({ status: "❌", name: `${name} threw`, value: (error as Error).message.split("\n")[0] });
        await ctx.shot(`error-${name}`);
      }
    }
    try {
      rows.push(...(await caseHomeCards(browser, RUN_ID)));
    } catch (error) {
      rows.push({ status: "❌", name: "home cards threw", value: (error as Error).message.split("\n")[0] });
    }
    rows.push(await latencyRow(server, person));
  } finally {
    await browser.close();
    await server.stop();
  }
  const table = rows.map((item) => `| ${item.status} | ${item.name} | ${item.value} |`).join("\n");
  console.log(`| | Case | Measured |\n|---|---|---|\n${table}`);
  writeFileSync(join(shotDir, "results.json"), JSON.stringify(rows, null, 2));
  console.log(`screenshots and results: ${shotDir}`);
}

await main();

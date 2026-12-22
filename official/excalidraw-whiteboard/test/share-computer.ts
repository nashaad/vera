import { createInterface } from "node:readline";
import type { BoardElement, FractionalIndex } from "../core/types";
import { BoardRefusal } from "../core/types";
import type { Op } from "../core/types";
import { centreOn, indexBetween, isShapeElement, labelIdFor, makeLabel, makeShape, markDeleted, setTextContent } from "../core/create";
import { remoteBoardService } from "../share/remote-service";
import type { RemoteBoardService } from "../share/remote-service";
import { faultyFetch, mulberry32, newFaultStats } from "./share-faults";
import type { FaultPlan, FaultStats } from "./share-faults";
import { openPage, untilAnswered } from "./share-page";
import type { Page } from "./share-page";

export type Ledger = {
  actor: string;
  adds: string[];
  addTexts: Record<string, string>;
  deletes: string[];
  renames: string[];
  typedText: Record<string, string>;
  refusals: number;
  agentRetries: number;
};

type Args = { url: string; board: string; key: string; name: string; seed: number; rounds: number };

const PERSON_WEIGHTS: [string, number][] = [["add", 25], ["move", 20], ["rename", 25], ["delete", 15], ["restore", 15]];
const AGENT_WEIGHTS: [string, number][] = [["add", 30], ["move", 20], ["rename", 30], ["delete", 20]];
const SYNC_EVERY = 3;
const AGENT_RESEND_LIMIT = 30;

function parseArgs(argv: string[]): Args {
  const flags = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 2) {
    flags.set(argv[index].replace(/^--/, ""), argv[index + 1]);
  }
  return {
    url: flags.get("url") ?? "",
    board: flags.get("board") ?? "",
    key: flags.get("key") ?? "",
    name: flags.get("name") ?? "",
    seed: Number(flags.get("seed") ?? 1),
    rounds: Number(flags.get("rounds") ?? 40),
  };
}

function emit(event: string, body: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ event, ...body }));
}

function newLedger(actor: string): Ledger {
  return { actor, adds: [], addTexts: {}, deletes: [], renames: [], typedText: {}, refusals: 0, agentRetries: 0 };
}

function pick(random: () => number, weights: [string, number][]): string {
  const total = weights.reduce((sum, [, weight]) => sum + weight, 0);
  let roll = random() * total;
  for (const [name, weight] of weights) {
    roll -= weight;
    if (roll < 0) {
      return name;
    }
  }
  return weights[0][0];
}

function pickOne<T>(random: () => number, items: T[]): T | undefined {
  return items.length === 0 ? undefined : items[Math.floor(random() * items.length)];
}

function liveShapes(scene: readonly BoardElement[]): BoardElement[] {
  return scene.filter((element) => isShapeElement(element) && !element.isDeleted);
}

function liveLabelOf(scene: readonly BoardElement[], shapeId: string): BoardElement | undefined {
  return scene.find((element) => element.id === labelIdFor(shapeId) && !element.isDeleted);
}

function nextIndex(scene: readonly BoardElement[]): FractionalIndex {
  const indexes = scene.map((element) => element.index).filter((index): index is FractionalIndex => typeof index === "string");
  indexes.sort();
  return indexBetween(indexes.at(-1) ?? null, null);
}

function replaceElement(page: Page, next: BoardElement): void {
  page.scene = page.scene.map((element) => (element.id === next.id ? next : element));
}

function addPersonShape(page: Page, ledger: Ledger, id: string, random: () => number): void {
  const index = nextIndex(page.scene);
  const shape = makeShape({
    id,
    kind: "box",
    x: Math.floor(random() * 800),
    y: Math.floor(random() * 600),
    width: 200,
    height: 100,
    index,
  });
  const label = makeLabel(shape, id, index);
  page.scene = [...page.scene, shape, label];
  ledger.adds.push(id);
  ledger.addTexts[id] = id;
  ledger.typedText[id] = id;
}

function personMove(page: Page, random: () => number): void {
  const shape = pickOne(random, liveShapes(page.scene));
  if (!shape) {
    return;
  }
  const moved = { ...shape, x: shape.x + Math.floor(random() * 200) - 100, y: shape.y + Math.floor(random() * 200) - 100 } as BoardElement;
  replaceElement(page, moved);
  const label = liveLabelOf(page.scene, shape.id);
  if (label) {
    replaceElement(page, centreOn(label, moved));
  }
}

function personRename(page: Page, ledger: Ledger, random: () => number, text: string): void {
  const candidates = liveShapes(page.scene).filter((shape) => liveLabelOf(page.scene, shape.id) !== undefined);
  const shape = pickOne(random, candidates);
  if (!shape) {
    return;
  }
  const label = liveLabelOf(page.scene, shape.id) as BoardElement;
  replaceElement(page, setTextContent(label, text));
  ledger.renames.push(shape.id);
  ledger.typedText[shape.id] = text;
}

function personDelete(page: Page, ledger: Ledger, random: () => number): void {
  const shape = pickOne(random, liveShapes(page.scene));
  if (!shape) {
    return;
  }
  replaceElement(page, markDeleted(shape));
  const label = liveLabelOf(page.scene, shape.id);
  if (label) {
    replaceElement(page, markDeleted(label));
  }
  ledger.deletes.push(shape.id);
}

// Restoring is a page action: the stored element is live again with its label.
function personRestore(page: Page, random: () => number): void {
  const deleted = page.scene.filter((element) => isShapeElement(element) && element.isDeleted);
  const shape = pickOne(random, deleted);
  if (!shape) {
    return;
  }
  replaceElement(page, { ...shape, isDeleted: false } as BoardElement);
  const label = page.scene.find((element) => element.id === labelIdFor(shape.id) && element.isDeleted);
  if (label) {
    replaceElement(page, { ...label, isDeleted: false } as BoardElement);
  }
}

async function personLoop(page: Page, random: () => number, ledger: Ledger, prefix: string, rounds: number): Promise<void> {
  for (let round = 1; round <= rounds; round += 1) {
    const action = pick(random, PERSON_WEIGHTS);
    const id = `${prefix}-${round}`;
    const text = `${prefix}-text-${round}`;
    if (action === "add") {
      addPersonShape(page, ledger, id, random);
    } else if (action === "move") {
      personMove(page, random);
    } else if (action === "rename") {
      personRename(page, ledger, random, text);
    } else if (action === "delete") {
      personDelete(page, ledger, random);
    } else {
      personRestore(page, random);
    }
    if (round % SYNC_EVERY === 0) {
      page.sync.request();
      await page.sync.done();
    }
  }
  page.sync.request();
  await page.sync.done();
}

async function agentStep(
  service: RemoteBoardService,
  boardId: string,
  random: () => number,
  ledger: Ledger,
  prefix: string,
  round: number,
): Promise<void> {
  const board = await untilAnswered(() => service.read(boardId));
  const shapes = liveShapes(board.elements);
  const action = pick(random, AGENT_WEIGHTS);
  const target = pickOne(random, shapes);
  const id = `${prefix}-${round}`;
  const text = `${prefix}-text-${round}`;
  let op: Op | undefined;
  if (action === "add" || target === undefined) {
    op = { op: "add", element: { id, type: "box", x: Math.floor(random() * 800), y: Math.floor(random() * 600), width: 200, height: 100, text: id } };
  } else if (action === "move") {
    op = { op: "change", id: target.id, set: { x: Math.floor(random() * 800), y: Math.floor(random() * 600) } };
  } else if (action === "rename") {
    op = { op: "change", id: target.id, set: { text } };
  } else {
    op = { op: "remove", id: target.id };
  }
  try {
    await sendUntilLanded(service, boardId, { baseRev: board.rev, author: ledger.actor, ops: [op], key: crypto.randomUUID() }, ledger);
  } catch (error) {
    if (!(error instanceof BoardRefusal)) {
      throw error;
    }
    ledger.refusals += 1;
    return;
  }
  recordAgentEdit(ledger, op, text);
}

// The same key goes with every attempt, so a write that landed but whose answer was lost is not applied twice.
async function sendUntilLanded(
  service: RemoteBoardService,
  boardId: string,
  input: { baseRev: number; author: string; ops: Op[]; key: string },
  ledger: Ledger,
): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await service.patch(boardId, input);
      return;
    } catch (error) {
      if (error instanceof BoardRefusal || attempt >= AGENT_RESEND_LIMIT) {
        throw error;
      }
      ledger.agentRetries += 1;
      await Bun.sleep(30);
    }
  }
}

function recordAgentEdit(ledger: Ledger, op: Op, text: string): void {
  if (op.op === "add") {
    const id = op.element.id as string;
    ledger.adds.push(id);
    ledger.addTexts[id] = id;
    ledger.typedText[id] = id;
  } else if (op.op === "remove") {
    ledger.deletes.push(op.id);
  } else if (op.op === "change" && "text" in op.set) {
    ledger.renames.push(op.id);
    ledger.typedText[op.id] = text;
  }
}

async function agentLoop(
  service: RemoteBoardService,
  boardId: string,
  random: () => number,
  ledger: Ledger,
  prefix: string,
  rounds: number,
): Promise<void> {
  for (let round = 1; round <= rounds; round += 1) {
    await agentStep(service, boardId, random, ledger, prefix, round);
  }
}

async function settle(page: Page, service: RemoteBoardService): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    page.sync.request();
    await page.sync.done();
    page.sync.pullSoon();
    await page.sync.done();
    const latest = await service.read(page.boardId);
    const sent = page.session.outgoing(page.scene, page.busy).length === 0;
    if (sent && page.session.held.size === 0 && page.session.rev === latest.rev) {
      return;
    }
    await Bun.sleep(50);
  }
}

function leftToSend(page: Page): { outgoing: number; held: number; rev: number } {
  return { outgoing: page.session.outgoing(page.scene, page.busy).length, held: page.session.held.size, rev: page.session.rev };
}

async function main(args: Args): Promise<void> {
  const stats: FaultStats = newFaultStats();
  const plan: FaultPlan = { enabled: true };
  const fetchFaulty = faultyFetch(mulberry32(args.seed * 7919 + args.name.length), stats, plan);
  const person = remoteBoardService({ url: args.url, key: args.key, as: "person", fetch: fetchFaulty });
  const agent = remoteBoardService({ url: args.url, key: args.key, as: "agent", fetch: fetchFaulty });
  const page = await openPage(person, args.board);
  person.watch(args.board, {
    onRevision: (rev) => page.sync.announce(rev),
    onGone: () => undefined,
  });
  const personLedger = newLedger(args.name);
  const agentLedger = newLedger(`${args.name}'s agent`);
  const editRandom = mulberry32(args.seed * 104729 + args.name.charCodeAt(0));
  const agentRandom = mulberry32(args.seed * 1299709 + args.name.charCodeAt(0));
  const prefix = args.name.toLowerCase();

  const readline = createInterface({ input: process.stdin });
  emit("ready");
  for await (const line of readline) {
    const command = line.trim();
    if (command === "edit") {
      const started = performance.now();
      await Promise.all([
        personLoop(page, editRandom, personLedger, prefix, args.rounds),
        agentLoop(agent, args.board, agentRandom, agentLedger, `agent-${prefix}`, args.rounds),
      ]);
      emit("edited", { ms: Math.round(performance.now() - started), faults: { ...stats } });
    } else if (command === "settle") {
      plan.enabled = false;
      await settle(page, person);
      emit("settled", leftToSend(page));
    } else if (command === "report") {
      await settle(page, person);
      emit("report", {
        name: args.name,
        scene: page.scene,
        ...leftToSend(page),
        person: personLedger,
        agent: agentLedger,
        faults: { ...stats },
      });
      readline.close();
    }
  }
}

if (import.meta.main) {
  await main(parseArgs(Bun.argv.slice(2)));
  process.exit(0);
}

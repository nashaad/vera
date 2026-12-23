import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Subprocess } from "bun";
import { labelIdFor } from "../core/create";
import { sameContent } from "../core/merge";
import type { BoardElement } from "../core/types";
import { remoteBoardService } from "../share/remote-service";
import type { FaultStats } from "./share-faults";
import type { Ledger } from "./share-computer";

const ROOT = join(import.meta.dir, "..");
const OUT_DIR = join(import.meta.dir, "../out/share-proof");
const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
const ROUNDS = 40;
const SEED_TIMEOUT_MS = 90_000;
const NAMES = ["Ana", "Ben"];
const ACTOR_NAMES = ["Ana", "Ana's agent", "Ben", "Ben's agent"];

type Pipe = Subprocess<"pipe", "pipe", "inherit">;
type Event = Record<string, unknown>;
type Report = {
  name: string;
  scene: BoardElement[];
  outgoing: number;
  held: number;
  rev: number;
  person: Ledger;
  agent: Ledger;
  faults: FaultStats;
};
type Revision = { rev: number; author: string; baseRev: number; changes: { id: string; before: unknown; after: BoardElement | null }[] };
type Write = { rev: number; author: string; baseRev: number; text: string };
type SeedResult = { seed: number; problems: string[]; faults: FaultStats; conflicts: number; refusals: number; agentRetries: number; ms: number };

async function* jsonLines(stream: ReadableStream<Uint8Array>): AsyncGenerator<Event> {
  const decoder = new TextDecoder();
  const reader = stream.getReader();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    buffer += decoder.decode(value, { stream: true });
    let end = buffer.indexOf("\n");
    while (end >= 0) {
      const line = buffer.slice(0, end).trim();
      buffer = buffer.slice(end + 1);
      if (line !== "") {
        yield JSON.parse(line) as Event;
      }
      end = buffer.indexOf("\n");
    }
  }
}

class Process {
  private readonly lines: AsyncGenerator<Event>;

  constructor(readonly child: Pipe) {
    this.lines = jsonLines(child.stdout);
  }

  command(text: string): void {
    this.child.stdin.write(`${text}\n`);
    this.child.stdin.flush();
  }

  async expect(event: string): Promise<Event> {
    for (;;) {
      const next = await this.lines.next();
      if (next.done) {
        throw new Error(`process ${this.child.pid} ended before "${event}"`);
      }
      if (next.value.event === event || event in next.value) {
        return next.value;
      }
    }
  }

  async stop(): Promise<number> {
    this.child.kill();
    return this.child.exited.then(() => this.child.exitCode ?? -1);
  }
}

function spawnProcess(args: string[]): Process {
  return new Process(Bun.spawn([process.execPath, ...args], { cwd: ROOT, stdin: "pipe", stdout: "pipe", stderr: "inherit" }));
}

function sumFaults(list: FaultStats[]): FaultStats {
  const total = { delays: 0, dropped: 0, lost: 0, streamDrops: 0 };
  for (const faults of list) {
    total.delays += faults.delays;
    total.dropped += faults.dropped;
    total.lost += faults.lost;
    total.streamDrops += faults.streamDrops;
  }
  return total;
}

function labelTextOf(elements: BoardElement[], shapeId: string): unknown {
  const label = elements.find((element) => element.id === labelIdFor(shapeId));
  return (label as { text?: unknown } | undefined)?.text;
}

function parseRevisions(db: Database, boardId: string): Revision[] {
  const rows = db
    .query<{ rev: number; author: string; base_rev: number; changes: string }, [string]>(
      "SELECT rev, author, base_rev, changes FROM revisions WHERE board_id = ? ORDER BY rev",
    )
    .all(boardId);
  return rows.map((row) => ({ rev: row.rev, author: row.author, baseRev: row.base_rev, changes: JSON.parse(row.changes) }));
}

// Only writes that changed the label text count; moves carry the stored text along.
function writesTo(revisions: Revision[], labelId: string): Write[] {
  const writes: Write[] = [];
  for (const revision of revisions) {
    for (const change of revision.changes) {
      if (change.id !== labelId || change.after === null) {
        continue;
      }
      const text = (change.after as { text?: unknown }).text;
      const before = change.before === null ? undefined : (change.before as { text?: unknown }).text;
      if (typeof text === "string" && text !== before) {
        writes.push({ rev: revision.rev, author: revision.author, baseRev: revision.baseRev, text });
      }
    }
  }
  return writes;
}

type Conflict = { elementId: string; field: string; mine: unknown; kept: unknown };

// The text an actor typed last must be on the board, or on a conflict record, or else the write that first stored
// it must have been overwritten only by writes that had already seen it (base revision at or after that rev).
function lastTextProblem(actor: string, shapeId: string, text: string, storedText: unknown, conflicts: Conflict[], revisions: Revision[]): string | undefined {
  const labelId = labelIdFor(shapeId);
  if (storedText === text) {
    return undefined;
  }
  const onConflict = conflicts.some((conflict) => conflict.elementId === labelId && (conflict.mine === text || conflict.kept === text));
  if (onConflict) {
    return undefined;
  }
  const writes = writesTo(revisions, labelId);
  const landed = writes.find((write) => write.author === actor && write.text === text);
  if (!landed) {
    return `${actor} last typed "${text}" on ${shapeId}, which is neither on the board nor in a conflict, and no write stored it`;
  }
  const blind = writes.find((write) => write.rev > landed.rev && write.text !== text && write.baseRev < landed.rev);
  if (blind) {
    return `${actor}'s "${text}" on ${shapeId} (rev ${landed.rev}) was overwritten at rev ${blind.rev} by a write based on rev ${blind.baseRev}, with no conflict`;
  }
  return undefined;
}

function sideOf(actor: string): string {
  return actor.replace(/'s agent$/, "");
}

function checkRenamedByBoth(ledgers: Ledger[], board: { elements: BoardElement[] }, conflicts: Conflict[], revisions: Revision[], problems: string[]): void {
  const sidesRenaming = new Map<string, Set<string>>();
  for (const ledger of ledgers) {
    for (const shapeId of ledger.renames) {
      sidesRenaming.set(shapeId, new Set([...(sidesRenaming.get(shapeId) ?? []), sideOf(ledger.actor)]));
    }
  }
  for (const [shapeId, sides] of sidesRenaming) {
    if (sides.size < 2) {
      continue;
    }
    for (const ledger of ledgers) {
      const text = ledger.typedText[shapeId];
      if (text === undefined || !sides.has(sideOf(ledger.actor))) {
        continue;
      }
      const problem = lastTextProblem(ledger.actor, shapeId, text, labelTextOf(board.elements, shapeId), conflicts, revisions);
      if (problem) {
        problems.push(problem);
      }
    }
  }
}

function checkAdds(ledgers: Ledger[], board: { elements: BoardElement[] }, problems: string[]): void {
  const deleted = new Set(ledgers.flatMap((ledger) => ledger.deletes));
  const renamed = new Set(ledgers.flatMap((ledger) => ledger.renames));
  for (const ledger of ledgers) {
    for (const shapeId of ledger.adds) {
      if (deleted.has(shapeId)) {
        continue;
      }
      const shape = board.elements.find((element) => element.id === shapeId);
      if (!shape || shape.isDeleted) {
        problems.push(`added shape ${shapeId} is not live on the board`);
        continue;
      }
      if (!renamed.has(shapeId)) {
        const liveLabels = board.elements.filter((element) => element.id === labelIdFor(shapeId) && !element.isDeleted);
        const text = ledger.addTexts[shapeId];
        if (liveLabels.length !== 1 || (liveLabels[0] as { text?: unknown }).text !== text) {
          problems.push(`added shape ${shapeId} is not present exactly once with its text "${text}"`);
        }
      }
    }
  }
}

function checkScenes(reports: Report[], board: { elements: BoardElement[] }, problems: string[]): void {
  const ids = new Set([...board.elements, ...reports.flatMap((report) => report.scene)].map((element) => element.id));
  for (const id of ids) {
    const stored = board.elements.find((element) => element.id === id);
    if (!stored) {
      problems.push(`${id} is on a page but not on the board`);
      continue;
    }
    for (const report of reports) {
      const seen = report.scene.find((element) => element.id === id);
      if (!seen || !sameContent(seen, stored)) {
        problems.push(`${id} differs between ${report.name}'s scene and the board`);
      }
    }
  }
}

function checkPages(reports: Report[], boardRev: number, problems: string[]): void {
  for (const report of reports) {
    if (report.outgoing !== 0 || report.held !== 0) {
      problems.push(`${report.name}'s page still has ${report.outgoing} to send and ${report.held} held`);
    }
    if (report.rev !== boardRev) {
      problems.push(`${report.name}'s page is at rev ${report.rev}, the board is at ${boardRev}`);
    }
  }
}

async function runSeed(seed: number): Promise<SeedResult> {
  const started = performance.now();
  const dir = join(OUT_DIR, `seed-${seed}-${crypto.randomUUID()}`);
  mkdirSync(dir, { recursive: true });
  const dataPath = join(dir, "board.sqlite");
  const keys = NAMES.map((name) => ({ name, key: `${name.toLowerCase()}-${crypto.randomUUID()}` }));
  const people = Object.fromEntries(keys.map(({ name, key }) => [key, { name, canEdit: true }]));
  const peoplePath = join(dir, "people.json");
  await Bun.write(peoplePath, JSON.stringify(people));

  const server = spawnProcess(["share/store-server.ts", "--data", dataPath, "--people", peoplePath, "--port", "0"]);
  const url = String((await server.expect("listening")).listening);
  const ana = remoteBoardService({ url, key: keys[0].key, as: "person" });
  const boardId = await ana.create("Proof", "Ana");
  const seedIds = ["seed-a", "seed-b"];
  await ana.patch(boardId, {
    baseRev: 1,
    author: "Ana",
    key: crypto.randomUUID(),
    ops: seedIds.map((id) => ({ op: "add" as const, element: { id, type: "box" as const, x: 0, y: 0, width: 200, height: 100, text: id } })),
  });

  const computers = keys.map(({ name, key }) =>
    spawnProcess(["test/share-computer.ts", "--url", url, "--board", boardId, "--key", key, "--name", name, "--seed", String(seed), "--rounds", String(ROUNDS)]),
  );
  let removeScratch = false;
  try {
    for (const computer of computers) {
      await computer.expect("ready");
    }
    computers.forEach((computer) => computer.command("edit"));
    await Promise.all(computers.map((computer) => computer.expect("edited")));
    computers.forEach((computer) => computer.command("settle"));
    await Promise.all(computers.map((computer) => computer.expect("settled")));
    computers.forEach((computer) => computer.command("report"));
    const reports = (await Promise.all(computers.map((computer) => computer.expect("report")))) as unknown as Report[];

    const board = await ana.read(boardId);
    const db = new Database(dataPath, { readonly: true });
    const authors = db
      .query<{ author: string }, []>("SELECT author FROM revisions UNION SELECT author FROM conflicts")
      .all()
      .map((row) => row.author)
      .sort();
    const conflictRows = db.query<{ element_id: string; field: string; mine: string; kept: string }, []>("SELECT element_id, field, mine, kept FROM conflicts").all();
    const conflicts: Conflict[] = conflictRows.map((row) => ({ elementId: row.element_id, field: row.field, mine: JSON.parse(row.mine), kept: JSON.parse(row.kept) }));
    const revisions = parseRevisions(db, boardId);
    db.close();

    const ledgers = reports.flatMap((report) => [report.person, report.agent]);
    ledgers.push({ actor: "seed", adds: seedIds, addTexts: Object.fromEntries(seedIds.map((id) => [id, id])), deletes: [], renames: [], typedText: {}, refusals: 0, agentRetries: 0 });
    const problems: string[] = [];
    checkScenes(reports, board, problems);
    checkAdds(ledgers, board, problems);
    checkRenamedByBoth(ledgers, board, conflicts, revisions, problems);
    checkPages(reports, board.rev, problems);
    if (JSON.stringify(authors) !== JSON.stringify([...ACTOR_NAMES].sort())) {
      problems.push(`authors recorded are ${authors.join(", ")}`);
    }
    const faults = sumFaults(reports.map((report) => report.faults));
    removeScratch = problems.length === 0;
    return {
      seed,
      problems,
      faults,
      conflicts: conflicts.length,
      refusals: ledgers.reduce((sum, ledger) => sum + ledger.refusals, 0),
      agentRetries: ledgers.reduce((sum, ledger) => sum + ledger.agentRetries, 0),
      ms: Math.round(performance.now() - started),
    };
  } finally {
    await Promise.all([...computers, server].map((process) => process.stop()));
    if (removeScratch) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

describe("two people and their agents over a bad network", () => {
  test("ten seeds settle to one board with no lost edits", async () => {
    const started = performance.now();
    const results = await Promise.all(SEEDS.map((seed) => runSeed(seed)));
    const total = Math.round(performance.now() - started);
    console.log(`seeds run in ${total} ms`);
    for (const result of results) {
      console.log(
        `seed ${result.seed}: ${result.problems.length === 0 ? "ok" : "FAILED"} ${result.ms} ms, faults ${JSON.stringify(result.faults)}, conflicts ${result.conflicts}, refusals ${result.refusals}, agent retries ${result.agentRetries}`,
      );
      expect(result.problems).toEqual([]);
    }
  }, SEED_TIMEOUT_MS);
});

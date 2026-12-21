import type { BoardElement } from "./types";
import { mergeBoards, sameContent } from "./merge";

export type Batch = { key: string; baseRev: number; changed: BoardElement[]; base: BoardElement[] };
export type Remote = { rev: number; elements: BoardElement[] };

// The page's editor changes elements in place, so the session copies every element
// that comes from the page or goes to it.
export class BoardSession {
  rev: number;
  // The page's copy of each element from its last exchange with the store: the copy last
  // sent, or the copy last taken from a reply. A held element keeps its older copy.
  // Entries are never removed.
  readonly known = new Map<string, BoardElement>();
  // The lowest revision each held element was based on. An entry leaves when a batch
  // carrying the element is sent, or when a reply finds the element free and in no conflict.
  readonly held = new Map<string, number>();
  // The stored version of a held element, from the latest reply that carried it. An entry
  // leaves when a reply finds the element free. Sending a batch does not remove it.
  private readonly waiting = new Map<string, BoardElement>();

  constructor(start: Remote) {
    this.rev = start.rev;
    for (const element of start.elements) {
      this.known.set(element.id, structuredClone(element));
    }
  }

  outgoing(scene: readonly BoardElement[], busyIds: ReadonlySet<string>): Batch[] {
    const byBaseRev = new Map<number, { changed: BoardElement[]; base: BoardElement[] }>();
    for (const element of scene) {
      if (busyIds.has(element.id) || !this.differsFromKnown(element)) {
        continue;
      }
      const baseRev = this.held.get(element.id) ?? this.rev;
      const group = byBaseRev.get(baseRev) ?? { changed: [], base: [] };
      group.changed.push(structuredClone(element));
      const known = this.known.get(element.id);
      if (known) {
        group.base.push(structuredClone(known));
      }
      byBaseRev.set(baseRev, group);
    }
    return [...byBaseRev].map(([baseRev, group]) => ({
      key: crypto.randomUUID(),
      baseRev,
      changed: group.changed,
      base: group.base,
    }));
  }

  sent(batch: Batch): void {
    for (const element of batch.changed) {
      this.known.set(element.id, element);
      this.held.delete(element.id);
    }
  }

  receive(remote: Remote, scene: readonly BoardElement[], busyIds: ReadonlySet<string>): BoardElement[] {
    const revisionBefore = this.rev;
    const remoteById = this.remoteVersions(remote);
    const merged = mergeBoards([...this.known.values()], scene, [...this.overlaidKnown(remoteById).values()]);
    const conflicted = new Set(merged.conflicts.map((conflict) => conflict.elementId));
    const sceneById = new Map(scene.map((element) => [element.id, element]));

    const result = merged.elements.map((element) => {
      const remoteVersion = remoteById.get(element.id);
      if (busyIds.has(element.id) || conflicted.has(element.id)) {
        return this.keepHeld(element, sceneById.get(element.id) ?? element, remoteVersion, revisionBefore);
      }
      return this.takeFree(element, remoteVersion);
    });

    this.rev = Math.max(this.rev, remote.rev);
    return sortScene(result);
  }

  pullFrom(): number {
    return Math.min(this.rev, ...this.held.values());
  }

  // The waiting versions, overwritten by the versions in this reply.
  private remoteVersions(remote: Remote): Map<string, BoardElement> {
    const byId = new Map(this.waiting);
    for (const element of remote.elements) {
      byId.set(element.id, element);
    }
    return byId;
  }

  // The known copies with the stored versions laid over them.
  private overlaidKnown(remoteById: ReadonlyMap<string, BoardElement>): Map<string, BoardElement> {
    const overlaid = new Map(this.known);
    for (const element of remoteById.values()) {
      overlaid.set(element.id, element);
    }
    return overlaid;
  }

  // The page keeps its own version on screen and waits for the stored one.
  private keepHeld(
    element: BoardElement,
    sceneElement: BoardElement,
    remoteVersion: BoardElement | undefined,
    revisionBefore: number,
  ): BoardElement {
    this.holdAt(element.id, revisionBefore);
    if (remoteVersion) {
      this.waiting.set(element.id, remoteVersion);
    }
    return sceneElement;
  }

  private takeFree(element: BoardElement, remoteVersion: BoardElement | undefined): BoardElement {
    if (remoteVersion) {
      this.known.set(element.id, remoteVersion);
    }
    this.held.delete(element.id);
    this.waiting.delete(element.id);
    return structuredClone(element);
  }

  private differsFromKnown(element: BoardElement): boolean {
    const known = this.known.get(element.id);
    return known === undefined || !sameContent(known, element);
  }

  private holdAt(id: string, rev: number): void {
    const existing = this.held.get(id);
    this.held.set(id, existing === undefined ? rev : Math.min(existing, rev));
  }
}

function sortScene(elements: BoardElement[]): BoardElement[] {
  return elements.sort((a, b) => compareText(String(a.index ?? ""), String(b.index ?? "")) || compareText(a.id, b.id));
}

function compareText(a: string, b: string): number {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
}

export function sceneChanged(before: readonly BoardElement[], after: readonly BoardElement[]): boolean {
  if (before.length !== after.length) {
    return true;
  }
  const beforeById = new Map(before.map((element) => [element.id, element]));
  return after.some((element) => {
    const previous = beforeById.get(element.id);
    return previous === undefined || !sameContent(previous, element);
  });
}

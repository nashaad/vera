import type { BoardElement, MergeConflict } from "./types";
import { settle, stampRoutes } from "./arrows";
import { isLabelElement, randomInt } from "./create";

const META_KEYS = new Set(["version", "versionNonce", "updated", "seed", "boundElements"]);
const GEOMETRY_KEYS = ["x", "y", "width", "height", "angle", "points"];
const TEXT_KEYS = ["text", "originalText"];

type Fields = Record<string, unknown>;
type ById = Map<string, BoardElement>;
type Edits = { mine: Set<string>; head: Set<string> };

export type MergeResult = { elements: BoardElement[]; conflicts: MergeConflict[] };

export function mergeBoards(
  base: readonly BoardElement[],
  mine: readonly BoardElement[],
  head: readonly BoardElement[],
): MergeResult {
  const baseSide = prepareSide(base);
  const mineSide = prepareSide(mine);
  const headSide = prepareSide(head);
  const baseById = indexById(baseSide);
  const mineById = indexById(mineSide);
  const headById = indexById(headSide);
  const edits: Edits = {
    mine: labelEdits(baseById, mineSide),
    head: labelEdits(baseById, headSide),
  };
  const conflicts: MergeConflict[] = [];
  const merged: BoardElement[] = [];
  for (const id of allIds(headSide, mineSide, baseSide)) {
    const element = mergeElement(baseById.get(id), mineById.get(id), headById.get(id), edits, conflicts);
    if (element) {
      merged.push(element);
    }
  }
  return { elements: settleAndVersion(head, merged), conflicts };
}

// Stamps route keys from the list's own shapes, then makes a label deleted only by its
// box's deletion count as live, so the box's state alone decides that label's fate.
function prepareSide(elements: readonly BoardElement[]): BoardElement[] {
  const stamped = stampRoutes(elements);
  const containerDeleted = new Set(stamped.filter((element) => element.isDeleted).map((element) => element.id));
  return stamped.map((element) => {
    if (isLabelElement(element) && element.isDeleted && containerDeleted.has(element.containerId ?? "")) {
      return { ...element, isDeleted: false } as BoardElement;
    }
    return element;
  });
}

export function settleAndVersion(head: readonly BoardElement[], elements: readonly BoardElement[]): BoardElement[] {
  return finishElements(indexById(head), settle(elements));
}

function indexById(elements: readonly BoardElement[]): ById {
  return new Map(elements.map((element) => [element.id, element]));
}

function allIds(...lists: readonly (readonly BoardElement[])[]): string[] {
  const ids = new Set<string>();
  for (const list of lists) {
    for (const element of list) {
      ids.add(element.id);
    }
  }
  return [...ids];
}

// Containers whose label text this side changed or added.
function labelEdits(baseById: ById, side: readonly BoardElement[]): Set<string> {
  const containers = new Set<string>();
  for (const element of side) {
    if (!isLabelElement(element) || !element.containerId) {
      continue;
    }
    const before = baseById.get(element.id);
    if (!before || TEXT_KEYS.some((key) => !sameValue(valueOf(before, key), valueOf(element, key)))) {
      containers.add(element.containerId);
    }
  }
  return containers;
}

function mergeElement(
  base: BoardElement | undefined,
  mineRaw: BoardElement | undefined,
  headRaw: BoardElement | undefined,
  edits: Edits,
  conflicts: MergeConflict[],
): BoardElement | undefined {
  if (base === undefined) {
    return mergeAdded(mineRaw, headRaw, conflicts);
  }
  // An element missing from one side is unchanged on that side.
  const mine = mineRaw ?? base;
  const head = headRaw ?? base;
  return mergeExisting(base, mine, head, edits, conflicts);
}

// Both sides added the same id. Text from both is kept: head's text is stored and mine is a text conflict.
function mergeAdded(
  mine: BoardElement | undefined,
  head: BoardElement | undefined,
  conflicts: MergeConflict[],
): BoardElement | undefined {
  if (!mine) {
    return head;
  }
  if (!head) {
    return mine;
  }
  if (!sameContent(mine, head) && mine.type === "text" && head.type === "text") {
    conflicts.push({ elementId: head.id, field: "text", base: null, mine: mine.text, kept: head.text });
  }
  return head;
}

function mergeExisting(
  base: BoardElement,
  mine: BoardElement,
  head: BoardElement,
  edits: Edits,
  conflicts: MergeConflict[],
): BoardElement {
  if (base.isDeleted && mine.isDeleted !== head.isDeleted) {
    return mine.isDeleted ? head : mine;
  }
  if (mine.isDeleted !== head.isDeleted) {
    return mergeAcrossDelete(base, mine, head, edits, conflicts);
  }
  return mergeFields(base, mine, head, conflicts);
}

// A delete wins over geometry-only edits. Any other edit on the live side, including a
// change to its label's text, is kept and reported as a deleted conflict whose kept
// value is head's status.
function mergeAcrossDelete(
  base: BoardElement,
  mine: BoardElement,
  head: BoardElement,
  edits: Edits,
  conflicts: MergeConflict[],
): BoardElement {
  const headIsLive = !head.isDeleted;
  const liveSide = headIsLive ? head : mine;
  const deletedSide = headIsLive ? mine : head;
  const liveEdits = headIsLive ? edits.head : edits.mine;
  const liveChanges = changedKeys(base, liveSide);
  if (!liveEdits.has(base.id) && liveChanges.every((key) => GEOMETRY_KEYS.includes(key))) {
    return deletedSide;
  }
  conflicts.push({
    elementId: base.id,
    field: "deleted",
    base: statusOf(base),
    mine: statusOf(mine),
    kept: statusOf(head),
  });
  return { ...liveSide, isDeleted: false } as BoardElement;
}

function statusOf(element: BoardElement): "live" | "deleted" {
  return element.isDeleted ? "deleted" : "live";
}

function mergeFields(
  base: BoardElement,
  mine: BoardElement,
  head: BoardElement,
  conflicts: MergeConflict[],
): BoardElement {
  const result: Fields = { ...head };
  const mineChanged = (key: string) => !sameValue(valueOf(base, key), valueOf(mine, key));
  for (const key of allKeys(base, mine, head)) {
    if (!META_KEYS.has(key) && mineChanged(key) && !isUnitKey(key)) {
      result[key] = valueOf(mine, key);
    }
  }
  if (GEOMETRY_KEYS.some(mineChanged)) {
    copyKeys(result, mine, GEOMETRY_KEYS);
  }
  applyTextUnit(result, base, mine, head, conflicts);
  return result as BoardElement;
}

function isUnitKey(key: string): boolean {
  return GEOMETRY_KEYS.includes(key) || TEXT_KEYS.includes(key);
}

function textOf(element: BoardElement): unknown {
  return "text" in element ? element.text : undefined;
}

function applyTextUnit(
  result: Fields,
  base: BoardElement,
  mine: BoardElement,
  head: BoardElement,
  conflicts: MergeConflict[],
): void {
  const mineChanged = TEXT_KEYS.some((key) => !sameValue(valueOf(base, key), valueOf(mine, key)));
  const headChanged = TEXT_KEYS.some((key) => !sameValue(valueOf(base, key), valueOf(head, key)));
  let source: BoardElement | null = null;
  if (mineChanged && headChanged) {
    if (sameValue(textOf(mine), textOf(head))) {
      source = mine;
    } else {
      conflicts.push({ elementId: base.id, field: "text", base: textOf(base), mine: textOf(mine), kept: textOf(head) });
      source = head;
    }
  } else if (mineChanged) {
    source = mine;
  } else if (headChanged) {
    source = head;
  }
  if (source) {
    copyTextUnit(result, source);
  }
}

function copyTextUnit(result: Fields, source: BoardElement): void {
  copyKeys(result, source, TEXT_KEYS);
  if (source.type === "text") {
    copyKeys(result, source, ["width", "height"]);
  }
}

function copyKeys(target: Fields, source: object, keys: readonly string[]): void {
  for (const key of keys) {
    target[key] = (source as Fields)[key];
  }
}

function valueOf(element: BoardElement, key: string): unknown {
  return (element as unknown as Fields)[key];
}

function allKeys(...elements: readonly BoardElement[]): string[] {
  const keys = new Set<string>();
  for (const element of elements) {
    for (const key of Object.keys(element)) {
      keys.add(key);
    }
  }
  return [...keys];
}

function changedKeys(base: BoardElement, other: BoardElement): string[] {
  return allKeys(base, other).filter((key) => !META_KEYS.has(key) && !sameValue(valueOf(base, key), valueOf(other, key)));
}

// Final step of every merge: keeps head's object when content is unchanged,
// otherwise bumps the version past both sides.
function finishElements(headById: ById, elements: readonly BoardElement[]): BoardElement[] {
  return elements.map((element) => {
    const previous = headById.get(element.id);
    if (previous && sameContent(previous, element)) {
      return sameValue(previous.boundElements, element.boundElements)
        ? previous
        : ({ ...previous, boundElements: element.boundElements } as BoardElement);
    }
    const version = Math.max(previous?.version ?? 0, element.version) + 1;
    return { ...element, version, versionNonce: randomInt(), updated: Date.now() } as BoardElement;
  });
}

export function sameContent(a: BoardElement, b: BoardElement): boolean {
  return allKeys(a, b).every((key) => META_KEYS.has(key) || sameValue(valueOf(a, key), valueOf(b, key)));
}

export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true;
  }
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) {
    return false;
  }
  if (Array.isArray(a) !== Array.isArray(b)) {
    return false;
  }
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) {
    return false;
  }
  return aKeys.every((key) => sameValue((a as Fields)[key], (b as Fields)[key]));
}

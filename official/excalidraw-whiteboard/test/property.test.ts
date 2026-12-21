import { describe, expect, test } from "bun:test";
import { mergeBoards } from "../core/merge";
import type { BoardElement } from "../core/types";
import { mulberry32, randomHandDrawn, randomOps, tryPatch } from "./generate";
import { arrowEnds, asArrow, distanceToOutline, findElement } from "./support";

const ROUNDS = 320;
const BATCHES_PER_ROUND = 6;
const TOLERANCE = 5;

function checkInvariants(elements: readonly BoardElement[]): void {
  const ids = new Set<string>();
  const indexes = new Set<string>();
  for (const element of elements) {
    expect(ids.has(element.id)).toBe(false);
    ids.add(element.id);
    expect(indexes.has(String(element.index))).toBe(false);
    indexes.add(String(element.index));
  }
  const live = elements.filter((element) => !element.isDeleted);
  for (const element of live) {
    if (element.type === "arrow") {
      checkArrow(elements, asArrow(element));
    }
    for (const reference of element.boundElements ?? []) {
      if (reference.type !== "arrow") {
        continue;
      }
      const arrow = findElement(elements, reference.id);
      expect(arrow.isDeleted).toBe(false);
      const binding = asArrow(arrow);
      const bound = [binding.startBinding?.elementId, binding.endBinding?.elementId];
      expect(bound).toContain(element.id);
    }
  }
}

function checkArrow(elements: readonly BoardElement[], arrow: ReturnType<typeof asArrow>): void {
  const ends: [typeof arrow.startBinding, typeof arrow.endBinding] = [arrow.startBinding, arrow.endBinding];
  for (const binding of ends) {
    if (!binding) {
      continue;
    }
    const target = findElement(elements, binding.elementId);
    expect(target.isDeleted).toBe(false);
    expect(target.boundElements).toContainEqual({ id: arrow.id, type: "arrow" });
  }
  const [start, end] = arrowEnds(arrow);
  if (arrow.startBinding) {
    const shape = findElement(elements, arrow.startBinding.elementId);
    expect(distanceToOutline(shape, start)).toBeLessThan(TOLERANCE);
  }
  if (arrow.endBinding) {
    const shape = findElement(elements, arrow.endBinding.elementId);
    expect(distanceToOutline(shape, end)).toBeLessThan(TOLERANCE);
  }
}

describe("seeded board invariants", () => {
  test(`${ROUNDS} rounds of random patches keep ids, indexes and bindings consistent`, () => {
    let applied = 0;
    for (let seed = 1; seed <= ROUNDS; seed += 1) {
      const random = mulberry32(seed);
      let elements: BoardElement[] = [];
      for (let batch = 0; batch < BATCHES_PER_ROUND; batch += 1) {
        const next = tryPatch(elements, randomOps(random, elements));
        if (next) {
          elements = next;
          applied += 1;
          checkInvariants(elements);
        }
      }
    }
    expect(applied).toBeGreaterThan(ROUNDS);
  });

  test(`${ROUNDS} rounds of random two-writer merges keep the same invariants`, () => {
    let merged = 0;
    for (let seed = 1; seed <= ROUNDS; seed += 1) {
      const random = mulberry32(seed * 7919);
      const base = tryPatch([], randomOps(random, [])) ?? [];
      const mine = tryPatch(base, randomOps(random, base), base) ?? base;
      const head = tryPatch(base, randomOps(random, base), mine) ?? base;
      const result = mergeBoards(base, mine, head).elements;
      checkInvariants(result);
      merged += 1;
    }
    expect(merged).toBe(ROUNDS);
  });

  test(`${ROUNDS} rounds of merges with hand-drawn elements keep an untouched live element live`, () => {
    let checked = 0;
    for (let seed = 1; seed <= ROUNDS; seed += 1) {
      const random = mulberry32(seed * 6151);
      const seedBoard = tryPatch([], randomOps(random, [])) ?? [];
      const base = [...seedBoard, ...randomHandDrawn(random, seedBoard)];
      const mine = tryPatch(base, randomOps(random, base), base) ?? base;
      const head = tryPatch(base, randomOps(random, base), mine) ?? base;
      const result = mergeBoards(base, mine, head).elements;
      const resultIds = new Set(result.map((element) => element.id));
      expect(resultIds.size).toBe(result.length);

      const liveOnBoth = (id: string) => isLiveOn(mine, id) && isLiveOn(head, id);
      for (const element of base) {
        const container = element.type === "text" ? element.containerId : undefined;
        if (!liveOnBoth(element.id) || (container && !liveOnBoth(container))) {
          continue;
        }
        expect(isLiveOn(result, element.id)).toBe(true);
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(ROUNDS);
  });
});

function isLiveOn(elements: readonly BoardElement[], id: string): boolean {
  const found = elements.find((element) => element.id === id);
  return found !== undefined && !found.isDeleted;
}

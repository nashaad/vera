import { applyPatch } from "../core/patch";
import { indexBetween } from "../core/create";
import { BoardRefusal, type BoardElement, type FractionalIndex, type Op } from "../core/types";
import { handArrow, handBox, handLabel } from "./fixtures";

export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

export type Rng = () => number;

function pick<T>(random: Rng, items: readonly T[]): T {
  return items[Math.floor(random() * items.length)];
}

function between(random: Rng, low: number, high: number): number {
  return Math.round(low + random() * (high - low));
}

export function liveShapes(elements: readonly BoardElement[]): BoardElement[] {
  return elements.filter(
    (element) => !element.isDeleted && ["rectangle", "ellipse", "diamond"].includes(element.type),
  );
}

export function randomOps(random: Rng, elements: readonly BoardElement[]): Op[] {
  const shapes = liveShapes(elements);
  const ops: Op[] = [];
  const count = between(random, 1, 6);
  for (let step = 0; step < count; step += 1) {
    const roll = random();
    if (roll < 0.3 || shapes.length < 2 && roll < 0.6) {
      ops.push({
        op: "add",
        element: {
          type: pick(random, ["box", "ellipse", "diamond"] as const),
          x: between(random, -400, 400),
          y: between(random, -400, 400),
          width: between(random, 40, 300),
          height: between(random, 30, 200),
          text: random() < 0.6 ? `node ${between(random, 0, 99)}` : undefined,
        },
      });
    } else if (roll < 0.45 && shapes.length >= 2) {
      const from = pick(random, shapes);
      const to = pick(random, shapes.filter((shape) => shape.id !== from.id));
      ops.push({ op: "add", element: { type: "arrow", from: from.id, to: to.id } });
    } else if (roll < 0.7 && shapes.length > 0) {
      ops.push({
        op: "change",
        id: pick(random, shapes).id,
        set: { x: between(random, -400, 400), y: between(random, -400, 400), width: between(random, 40, 300) },
      });
    } else if (roll < 0.8 && shapes.length > 0) {
      ops.push({ op: "change", id: pick(random, shapes).id, set: { text: `renamed ${between(random, 0, 99)}` } });
    } else if (roll < 0.9 && shapes.length > 0) {
      ops.push({ op: "remove", id: pick(random, shapes).id });
    } else {
      ops.push({ op: "add", element: { type: "text", x: between(random, -200, 200), y: between(random, -200, 200), text: "free" } });
    }
  }
  return ops;
}

export function tryPatch(elements: BoardElement[], ops: Op[], head?: BoardElement[]): BoardElement[] | null {
  try {
    return applyPatch(elements, ops, head).elements;
  } catch (error) {
    if (error instanceof BoardRefusal) {
      return null;
    }
    throw error;
  }
}


function highestIndex(elements: readonly BoardElement[]): string | null {
  const keys = elements.map((element) => element.index).filter((key): key is NonNullable<typeof key> => key !== null && key !== undefined);
  return keys.length === 0 ? null : keys.sort().at(-1) ?? null;
}

// Hand-drawn elements have no route key, bindings or label placement that the
// patch path would produce, so the generator builds them directly.
export function randomHandDrawn(random: Rng, elements: readonly BoardElement[]): BoardElement[] {
  const boxIds = liveShapes(elements).map((shape) => shape.id);
  const added: BoardElement[] = [];
  const count = between(random, 1, 4);
  for (let step = 0; step < count; step += 1) {
    const id = `hand-${step}-${between(random, 0, 999999)}`;
    const box = boxIds.length > 0 ? pick(random, boxIds) : null;
    const roll = random();
    let element: BoardElement;
    if (roll < 0.15) {
      element = handArrow({ id, x: 0, y: 0, points: [[0, 0], [between(random, 20, 200), between(random, -80, 80)]], position: 0 });
    } else if (roll < 0.3 && box) {
      element = handArrow({ id, x: 0, y: 0, points: [[0, 0], [60, 35]], startId: box, position: 0 });
    } else if (roll < 0.45 && box) {
      element = handArrow({ id, x: 0, y: 0, points: [[0, 0], [60, 0], [60, 40]], startId: box, endId: box, position: 0 });
    } else if (roll < 0.55) {
      element = handArrow({ id, x: 0, y: 0, points: [[0, 0], [60, 0], [60, 40]], elbowed: true, position: 0 });
    } else if (roll < 0.65 && box) {
      element = handArrow({ id, x: 0, y: 0, points: [[0, 0], [90, 25]], startId: box, endId: box, position: 0 });
    } else if (roll < 0.75) {
      element = handBox(id, between(random, -300, 300), between(random, -300, 300), 120, 80, 0);
    } else if (roll < 0.85 && box) {
      element = handLabel({ id, containerId: box, text: "free text", x: 10, y: 10, align: random() < 0.5 ? "left" : "center", position: 0 });
    } else if (roll < 0.92 && added.length > 0) {
      const arrow = added.find((item) => item.type === "arrow");
      element = arrow
        ? handLabel({ id, containerId: arrow.id, text: "on arrow", x: 5, y: 5, position: 0 })
        : handLabel({ id, containerId: id, text: "orphan", x: 5, y: 5, position: 0 });
    } else {
      element = { ...handArrow({ id, x: 0, y: 0, points: [[0, 0], [10, 4], [25, 9], [40, 12]], position: 0 }), type: "freedraw" } as BoardElement;
    }
    added.push(element);
  }
  let previous = highestIndex(elements);
  return added.map((element) => {
    const index = indexBetween(previous as FractionalIndex | null, null);
    previous = index;
    return { ...element, index } as BoardElement;
  });
}

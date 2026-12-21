import type { ArrowElement, BoardElement, TextElement } from "../core/types";
import { isShapeElement } from "../core/create";

export type Point = { x: number; y: number };

export function liveElements(elements: readonly BoardElement[]): BoardElement[] {
  return elements.filter((element) => !element.isDeleted);
}

export function findElement(elements: readonly BoardElement[], id: string): BoardElement {
  const found = elements.find((element) => element.id === id);
  if (!found) {
    throw new Error(`no element ${id}`);
  }
  return found;
}

export function arrowEnds(arrow: BoardElement): [Point, Point] {
  const offset = arrow.type === "arrow" ? arrow.points[1] : [0, 0];
  return [
    { x: arrow.x, y: arrow.y },
    { x: arrow.x + offset[0], y: arrow.y + offset[1] },
  ];
}

const SAMPLES_PER_EDGE = 400;

function outlinePolygon(shape: BoardElement): Point[] {
  const left = shape.x;
  const top = shape.y;
  const right = shape.x + shape.width;
  const bottom = shape.y + shape.height;
  const middleX = shape.x + shape.width / 2;
  const middleY = shape.y + shape.height / 2;
  if (shape.type === "diamond") {
    return [
      { x: middleX, y: top },
      { x: right, y: middleY },
      { x: middleX, y: bottom },
      { x: left, y: middleY },
    ];
  }
  return [
    { x: left, y: top },
    { x: right, y: top },
    { x: right, y: bottom },
    { x: left, y: bottom },
  ];
}

function ellipseSamples(shape: BoardElement): Point[] {
  const centreX = shape.x + shape.width / 2;
  const centreY = shape.y + shape.height / 2;
  const samples: Point[] = [];
  for (let step = 0; step < 4 * SAMPLES_PER_EDGE; step += 1) {
    const angle = (2 * Math.PI * step) / (4 * SAMPLES_PER_EDGE);
    samples.push({
      x: centreX + (shape.width / 2) * Math.cos(angle),
      y: centreY + (shape.height / 2) * Math.sin(angle),
    });
  }
  return samples;
}

function edgeSamples(shape: BoardElement): Point[] {
  if (shape.type === "ellipse") {
    return ellipseSamples(shape);
  }
  const polygon = outlinePolygon(shape);
  const samples: Point[] = [];
  polygon.forEach((from, position) => {
    const to = polygon[(position + 1) % polygon.length];
    for (let step = 0; step < SAMPLES_PER_EDGE; step += 1) {
      const fraction = step / SAMPLES_PER_EDGE;
      samples.push({ x: from.x + (to.x - from.x) * fraction, y: from.y + (to.y - from.y) * fraction });
    }
  });
  return samples;
}

export function distanceToOutline(shape: BoardElement, point: Point): number {
  if (!isShapeElement(shape)) {
    throw new Error(`${shape.id} is not a shape`);
  }
  let best = Number.POSITIVE_INFINITY;
  for (const sample of edgeSamples(shape)) {
    best = Math.min(best, Math.hypot(sample.x - point.x, sample.y - point.y));
  }
  return best;
}

export function asText(element: BoardElement): TextElement {
  if (element.type !== "text") {
    throw new Error(`${element.id} is not text`);
  }
  return element;
}

export function asArrow(element: BoardElement): ArrowElement {
  if (element.type !== "arrow") {
    throw new Error(`${element.id} is not an arrow`);
  }
  return element as ArrowElement;
}

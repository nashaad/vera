import { generateKeyBetween } from "fractional-indexing";
import type { ArrowElement, BoardElement, FractionalIndex, LocalPoint, TextElement } from "./types";
import { ARROW_GAP, centreOn, isCentred, isLabelElement, isShapeElement, markDeleted } from "./create";

type ById = ReadonlyMap<string, BoardElement>;
type Binding = { elementId: string } | null;
type BoundEntry = { id: string; type: "arrow" | "text" };
type Point = { x: number; y: number };

// An arrow is tracked when it has two points, is not elbowed and carries a route key.
// A tracked arrow is routed again only when its key no longer matches its shapes.
export function settle(elements: readonly BoardElement[]): BoardElement[] {
  const byId: ById = new Map(elements.map((element) => [element.id, element]));
  const routed = elements.map((element) => settleOne(element, byId));
  const bound = withBoundElements(routed);
  return sortByIndex(withUniqueIndexes(withFilledIndexes(bound)));
}

// Writes the route key of every tracked arrow from the shapes in this same list.
// Geometry is left as it is.
export function stampRoutes(elements: readonly BoardElement[]): BoardElement[] {
  const byId: ById = new Map(elements.map((element) => [element.id, element]));
  return elements.map((element) => {
    if (!isTrackable(element)) {
      return element;
    }
    const arrow = element as ArrowElement;
    const key = routeKeyFor(arrow, byId);
    if (key === null || arrow.customData?.boardRoute === key) {
      return element;
    }
    return { ...arrow, customData: { ...arrow.customData, boardRoute: key } } as BoardElement;
  });
}

function settleOne(element: BoardElement, byId: ById): BoardElement {
  if (element.type === "arrow") {
    return settleArrow(element as ArrowElement, byId);
  }
  if (isLabelElement(element)) {
    return settleLabel(element, byId);
  }
  return element;
}

function isTrackable(element: BoardElement): boolean {
  return element.type === "arrow" && element.points.length === 2 && !("elbowed" in element && element.elbowed);
}

function isTracked(arrow: ArrowElement): boolean {
  return isTrackable(arrow) && arrow.customData?.boardRoute !== undefined;
}

function liveTarget(binding: Binding, byId: ById): BoardElement | null {
  if (!binding) {
    return null;
  }
  const target = byId.get(binding.elementId);
  if (!target || target.isDeleted) {
    return null;
  }
  return target;
}

function settleArrow(arrow: ArrowElement, byId: ById): BoardElement {
  const cleared = clearDeadBindings(arrow, byId);
  if (!isTracked(cleared)) {
    return cleared;
  }
  const start = liveTarget(cleared.startBinding, byId);
  const end = liveTarget(cleared.endBinding, byId);
  if (start && end) {
    return routeArrow(cleared, start, end);
  }
  if (start) {
    return reanchor(cleared, start, true);
  }
  if (end) {
    return reanchor(cleared, end, false);
  }
  return cleared;
}

function clearDeadBindings(arrow: ArrowElement, byId: ById): ArrowElement {
  return {
    ...arrow,
    startBinding: liveTarget(arrow.startBinding, byId) ? arrow.startBinding : null,
    endBinding: liveTarget(arrow.endBinding, byId) ? arrow.endBinding : null,
  };
}

function routeKeyFor(arrow: ArrowElement, byId: ById): string | null {
  const start = liveTarget(arrow.startBinding, byId);
  const end = liveTarget(arrow.endBinding, byId);
  if (start && end) {
    return routeKey(start, end);
  }
  if (start) {
    return reanchorKey(start, freeEnd(arrow, true));
  }
  if (end) {
    return reanchorKey(end, freeEnd(arrow, false));
  }
  return null;
}

function reanchor(arrow: ArrowElement, target: BoardElement, boundIsStart: boolean): ArrowElement {
  const free = freeEnd(arrow, boundIsStart);
  const key = reanchorKey(target, free);
  if (arrow.customData?.boardRoute === key) {
    return arrow;
  }
  const bound = boundPoint(target, free);
  if (!bound) {
    return arrow;
  }
  return boundIsStart ? placeArrow(arrow, bound, free, key) : placeArrow(arrow, free, bound, key);
}

function freeEnd(arrow: ArrowElement, boundIsStart: boolean): Point {
  if (boundIsStart) {
    return { x: arrow.x + arrow.points[1][0], y: arrow.y + arrow.points[1][1] };
  }
  return { x: arrow.x, y: arrow.y };
}

function boundPoint(target: BoardElement, free: Point): Point | null {
  const origin = centre(target);
  const direction = unitVector(origin, free);
  if (!direction) {
    return null;
  }
  const distance = outlineDistance(target, direction.x, direction.y) + ARROW_GAP;
  return { x: origin.x + direction.x * distance, y: origin.y + direction.y * distance };
}

function reanchorKey(target: BoardElement, free: Point): string {
  const shape = [target.x, target.y, target.width, target.height].join(",");
  return `half:${shape}|${free.x.toFixed(6)},${free.y.toFixed(6)}`;
}

function routeArrow(arrow: ArrowElement, from: BoardElement, to: BoardElement): ArrowElement {
  const key = routeKey(from, to);
  if (arrow.customData?.boardRoute === key) {
    return arrow;
  }
  const fromCentre = centre(from);
  const toCentre = centre(to);
  const direction = unitVector(fromCentre, toCentre);
  if (!direction) {
    return arrow;
  }
  const startDistance = outlineDistance(from, direction.x, direction.y) + ARROW_GAP;
  const endDistance = outlineDistance(to, -direction.x, -direction.y) + ARROW_GAP;
  const start = {
    x: fromCentre.x + direction.x * startDistance,
    y: fromCentre.y + direction.y * startDistance,
  };
  const end = {
    x: toCentre.x - direction.x * endDistance,
    y: toCentre.y - direction.y * endDistance,
  };
  return placeArrow(arrow, start, end, key);
}

function placeArrow(arrow: ArrowElement, start: Point, end: Point, key: string): ArrowElement {
  const points = [
    [0, 0],
    [end.x - start.x, end.y - start.y],
  ] as unknown as LocalPoint[];
  return {
    ...arrow,
    x: start.x,
    y: start.y,
    width: Math.abs(end.x - start.x),
    height: Math.abs(end.y - start.y),
    points,
    customData: { ...arrow.customData, boardRoute: key },
  };
}

function routeKey(from: BoardElement, to: BoardElement): string {
  return [from, to].map((shape) => [shape.x, shape.y, shape.width, shape.height].join(",")).join("|");
}

function centre(shape: BoardElement): Point {
  return { x: shape.x + shape.width / 2, y: shape.y + shape.height / 2 };
}

function unitVector(from: Point, to: Point): Point | null {
  const deltaX = to.x - from.x;
  const deltaY = to.y - from.y;
  const length = Math.hypot(deltaX, deltaY);
  if (length === 0) {
    return null;
  }
  return { x: deltaX / length, y: deltaY / length };
}

// Distance from a shape's centre to its outline along the unit direction (ux, uy).
function outlineDistance(shape: BoardElement, ux: number, uy: number): number {
  const halfWidth = shape.width / 2;
  const halfHeight = shape.height / 2;
  if (shape.type === "ellipse") {
    return 1 / Math.sqrt((ux / halfWidth) ** 2 + (uy / halfHeight) ** 2);
  }
  if (shape.type === "diamond") {
    return 1 / (Math.abs(ux) / halfWidth + Math.abs(uy) / halfHeight);
  }
  return 1 / Math.max(Math.abs(ux) / halfWidth, Math.abs(uy) / halfHeight);
}

function settleLabel(label: TextElement, byId: ById): BoardElement {
  if (!label.containerId) {
    return label;
  }
  const container = byId.get(label.containerId);
  if (!container || container.isDeleted) {
    return markDeleted(label);
  }
  if (container.type === "arrow") {
    return label;
  }
  if (!isShapeElement(container)) {
    return markDeleted(label);
  }
  return isCentred(label) ? centreOn(label, container) : label;
}

function withFilledIndexes(elements: readonly BoardElement[]): BoardElement[] {
  let last = highestIndex(elements);
  return elements.map((element) => {
    if (element.index) {
      return element;
    }
    last = generateKeyBetween(last, null) as FractionalIndex;
    return { ...element, index: last } as BoardElement;
  });
}

function highestIndex(elements: readonly BoardElement[]): FractionalIndex | null {
  let highest: FractionalIndex | null = null;
  for (const element of elements) {
    if (element.index && (highest === null || element.index > highest)) {
      highest = element.index;
    }
  }
  return highest;
}

function withBoundElements(elements: readonly BoardElement[]): BoardElement[] {
  const boundTo = new Map<string, BoundEntry[]>();
  const addBound = (targetId: string, entry: BoundEntry) => {
    const list = boundTo.get(targetId) ?? [];
    list.push(entry);
    boundTo.set(targetId, list);
  };
  for (const element of elements) {
    if (element.isDeleted) {
      continue;
    }
    if (element.type === "arrow") {
      if (element.startBinding) addBound(element.startBinding.elementId, { id: element.id, type: "arrow" });
      if (element.endBinding) addBound(element.endBinding.elementId, { id: element.id, type: "arrow" });
    }
    if (isLabelElement(element) && element.containerId) {
      addBound(element.containerId, { id: element.id, type: "text" });
    }
  }
  return elements.map((element) => {
    const next = (boundTo.get(element.id) ?? []).sort((a, b) => (a.id < b.id ? -1 : 1));
    if (sameBoundList(element.boundElements ?? [], next)) {
      return element;
    }
    return { ...element, boundElements: next } as BoardElement;
  });
}

function sameBoundList(current: readonly BoundEntry[], next: readonly BoundEntry[]): boolean {
  if (current.length !== next.length) {
    return false;
  }
  return current.every((entry, position) => entry.id === next[position].id && entry.type === next[position].type);
}

function withUniqueIndexes(elements: readonly BoardElement[]): BoardElement[] {
  const ordered = sortByIndex(elements);
  const keys = ordered.map((element) => element.index as FractionalIndex);
  const seen = new Set<string>();
  return ordered.map((element, position) => {
    const key = keys[position];
    if (!seen.has(key)) {
      seen.add(key);
      return element;
    }
    const fresh = nextKeyAfter(key, keys);
    keys[position] = fresh;
    seen.add(fresh);
    return { ...element, index: fresh } as BoardElement;
  });
}

function nextKeyAfter(key: FractionalIndex, keys: readonly FractionalIndex[]): FractionalIndex {
  let upper: FractionalIndex | null = null;
  for (const candidate of keys) {
    if (candidate > key && (upper === null || candidate < upper)) {
      upper = candidate;
    }
  }
  return generateKeyBetween(key, upper) as FractionalIndex;
}

function compareByIndexThenId(a: BoardElement, b: BoardElement): number {
  if (a.index !== b.index) {
    return (a.index as string) < (b.index as string) ? -1 : 1;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function sortByIndex(elements: readonly BoardElement[]): BoardElement[] {
  return [...elements].sort(compareByIndexThenId);
}

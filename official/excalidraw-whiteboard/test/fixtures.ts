import { indexBetween, makeArrow, makeShape, makeText } from "../core/create";
import type { BoardElement, FractionalIndex, LocalPoint } from "../core/types";

const KEYS: FractionalIndex[] = [];

export function indexAt(position: number): FractionalIndex {
  while (KEYS.length <= position) {
    KEYS.push(indexBetween(KEYS.length > 0 ? KEYS[KEYS.length - 1] : null, null));
  }
  return KEYS[position];
}

export function handBox(id: string, x: number, y: number, width: number, height: number, position: number): BoardElement {
  return makeShape({ id, kind: "box", x, y, width, height, index: indexAt(position) });
}

export function handLabel(input: {
  id: string;
  containerId: string;
  text: string;
  x: number;
  y: number;
  align?: "center" | "left";
  position: number;
}): BoardElement {
  const label = makeText({
    id: input.id,
    x: input.x,
    y: input.y,
    text: input.text,
    containerId: input.containerId,
    index: indexAt(input.position),
  });
  const alignment = input.align ?? "center";
  return { ...label, textAlign: alignment, verticalAlign: alignment === "center" ? "middle" : "top" } as BoardElement;
}

export function handArrow(input: {
  id: string;
  x: number;
  y: number;
  points: number[][];
  startId?: string;
  endId?: string;
  elbowed?: boolean;
  boardRoute?: string;
  position: number;
}): BoardElement {
  const arrow = makeArrow({ id: input.id, fromId: "", toId: "", index: indexAt(input.position) });
  const xs = input.points.map((point) => point[0]);
  const ys = input.points.map((point) => point[1]);
  return {
    ...arrow,
    x: input.x,
    y: input.y,
    width: Math.max(...xs) - Math.min(...xs),
    height: Math.max(...ys) - Math.min(...ys),
    points: input.points as unknown as LocalPoint[],
    startBinding: input.startId ? { elementId: input.startId, focus: 0, gap: 4 } : null,
    endBinding: input.endId ? { elementId: input.endId, focus: 0, gap: 4 } : null,
    elbowed: input.elbowed ?? false,
    customData: input.boardRoute ? { boardRoute: input.boardRoute } : {},
  } as BoardElement;
}

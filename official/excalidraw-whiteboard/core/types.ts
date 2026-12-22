import type { ExcalidrawArrowElement, ExcalidrawElement } from "@excalidraw/excalidraw/element/types";

export type BoardElement = ExcalidrawElement;
export type ArrowElement = ExcalidrawArrowElement;
export type TextElement = Extract<BoardElement, { type: "text" }>;
export type FractionalIndex = NonNullable<ExcalidrawElement["index"]>;
export type LocalPoint = ExcalidrawArrowElement["points"][number];

export type ShapeKind = "box" | "ellipse" | "diamond";
export type AddType = ShapeKind | "text" | "arrow";

export type AddInput = {
  id?: string;
  type: AddType;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  text?: string;
  color?: string;
  from?: string;
  to?: string;
};

export type SetFields = {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  text?: string;
  color?: string;
};

export type Op =
  | { op: "add"; element: AddInput }
  | { op: "change"; id: string; set: SetFields }
  | { op: "remove"; id: string };

export type MergeConflict = {
  elementId: string;
  field: "text" | "deleted";
  base: unknown;
  mine: unknown;
  kept: unknown;
};

export const MAX_OPS_PER_PATCH = 200;
export const MAX_LIVE_ELEMENTS = 3000;

export class BoardRefusal extends Error {
  code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "BoardRefusal";
    this.code = code;
  }
}

export function refuse(code: string, message: string): never {
  throw new BoardRefusal(code, message);
}

export function isLiveElement(element: BoardElement): boolean {
  return !element.isDeleted;
}

export function assertCapacity(elements: readonly BoardElement[]): void {
  const liveCount = elements.filter(isLiveElement).length;
  if (liveCount > MAX_LIVE_ELEMENTS) {
    refuse("board_full", `board would hold ${liveCount} live elements, the limit is ${MAX_LIVE_ELEMENTS}`);
  }
}

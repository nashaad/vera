import { generateKeyBetween } from "fractional-indexing";
import type { BoardElement, FractionalIndex, LocalPoint, ShapeKind, TextElement } from "./types";

export const DEFAULT_WIDTH = 200;
export const DEFAULT_HEIGHT = 100;
export const FONT_SIZE = 20;
export const LINE_HEIGHT = 1.25;
export const CHARACTER_WIDTH_RATIO = 0.55;
export const FONT_FAMILY_EXCALIFONT = 5;
export const ARROW_GAP = 4;
export const DEFAULT_STROKE = "#1e1e1e";
export const PENDING_ROUTE = "pending";

const KIND_TO_EXCALIDRAW_TYPE: Record<ShapeKind, string> = {
  box: "rectangle",
  ellipse: "ellipse",
  diamond: "diamond",
};

export function isShapeElement(element: BoardElement): boolean {
  return element.type === "rectangle" || element.type === "ellipse" || element.type === "diamond";
}

export function isLabelElement(element: BoardElement): element is TextElement {
  return element.type === "text" && element.containerId !== null;
}

export function isCentred(label: TextElement): boolean {
  return label.textAlign === "center" && label.verticalAlign === "middle";
}

export function labelIdFor(shapeId: string): string {
  return `${shapeId}:label`;
}

export function randomInt(): number {
  return Math.floor(Math.random() * 2 ** 31);
}

export function indexBetween(lower: FractionalIndex | null, upper: FractionalIndex | null): FractionalIndex {
  return generateKeyBetween(lower, upper) as FractionalIndex;
}

export function estimateTextSize(text: string): { width: number; height: number } {
  const lines = text.split("\n");
  const longest = Math.max(...lines.map((line) => line.length));
  return {
    width: longest * CHARACTER_WIDTH_RATIO * FONT_SIZE,
    height: lines.length * FONT_SIZE * LINE_HEIGHT,
  };
}

function baseFields(
  id: string,
  type: string,
  geometry: { x: number; y: number; width: number; height: number },
  index: FractionalIndex,
): Record<string, unknown> {
  return {
    id,
    type,
    x: geometry.x,
    y: geometry.y,
    width: geometry.width,
    height: geometry.height,
    angle: 0,
    strokeColor: DEFAULT_STROKE,
    backgroundColor: "transparent",
    fillStyle: "solid",
    strokeWidth: 2,
    strokeStyle: "solid",
    roundness: null,
    roughness: 1,
    opacity: 100,
    seed: randomInt(),
    version: 1,
    versionNonce: randomInt(),
    index,
    isDeleted: false,
    groupIds: [],
    frameId: null,
    boundElements: [],
    updated: Date.now(),
    link: null,
    locked: false,
  };
}

export function makeShape(input: {
  id: string;
  kind: ShapeKind;
  x: number;
  y: number;
  width: number;
  height: number;
  color?: string;
  index: FractionalIndex;
}): BoardElement {
  const fields = baseFields(input.id, KIND_TO_EXCALIDRAW_TYPE[input.kind], input, input.index);
  if (input.color !== undefined) {
    fields.backgroundColor = input.color;
  }
  return fields as BoardElement;
}

export function makeText(input: {
  id: string;
  x: number;
  y: number;
  text: string;
  color?: string;
  containerId: string | null;
  index: FractionalIndex;
}): BoardElement {
  const size = estimateTextSize(input.text);
  const fields = baseFields(input.id, "text", { x: input.x, y: input.y, ...size }, input.index);
  Object.assign(fields, {
    fontSize: FONT_SIZE,
    fontFamily: FONT_FAMILY_EXCALIFONT,
    text: input.text,
    originalText: input.text,
    textAlign: "center",
    verticalAlign: "middle",
    containerId: input.containerId,
    autoResize: true,
    lineHeight: LINE_HEIGHT,
  });
  if (input.color !== undefined) {
    fields.strokeColor = input.color;
  }
  return fields as BoardElement;
}

export function makeLabel(shape: BoardElement, text: string, index: FractionalIndex): BoardElement {
  const label = makeText({ id: labelIdFor(shape.id), x: 0, y: 0, text, containerId: shape.id, index });
  return centreOn(label, shape);
}

export function centreOn(label: BoardElement, shape: BoardElement): BoardElement {
  return {
    ...label,
    x: shape.x + (shape.width - label.width) / 2,
    y: shape.y + (shape.height - label.height) / 2,
  } as BoardElement;
}

export function setTextContent(element: BoardElement, text: string): BoardElement {
  const size = estimateTextSize(text);
  return { ...element, text, originalText: text, width: size.width, height: size.height } as BoardElement;
}

export function makeArrow(input: {
  id: string;
  fromId: string;
  toId: string;
  index: FractionalIndex;
}): BoardElement {
  const fields = baseFields(input.id, "arrow", { x: 0, y: 0, width: 0, height: 0 }, input.index);
  const points: LocalPoint[] = [
    [0, 0],
    [0, 0],
  ] as unknown as LocalPoint[];
  Object.assign(fields, {
    points,
    lastCommittedPoint: null,
    startBinding: { elementId: input.fromId, focus: 0, gap: ARROW_GAP },
    endBinding: { elementId: input.toId, focus: 0, gap: ARROW_GAP },
    startArrowhead: null,
    endArrowhead: "arrow",
    elbowed: false,
    customData: { boardRoute: PENDING_ROUTE },
  });
  return fields as BoardElement;
}

export function markDeleted(element: BoardElement): BoardElement {
  return { ...element, isDeleted: true } as BoardElement;
}

export function newGeneratedId(usedIds: { has(id: string): boolean }, startNumber: number): { id: string; next: number } {
  let number = startNumber;
  while (usedIds.has(`e${number}`)) {
    number += 1;
  }
  return { id: `e${number}`, next: number + 1 };
}

export function highestGeneratedNumber(ids: Iterable<string>): number {
  let highest = 0;
  for (const id of ids) {
    const match = /^e(\d+)$/.exec(id);
    if (match) {
      highest = Math.max(highest, Number(match[1]));
    }
  }
  return highest;
}

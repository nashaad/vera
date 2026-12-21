import type { AddInput, ArrowElement, BoardElement, FractionalIndex, Op, SetFields, TextElement } from "./types";
import { MAX_OPS_PER_PATCH, assertCapacity, refuse } from "./types";
import { checkOps } from "./validate";
import { settle } from "./arrows";
import {
  DEFAULT_HEIGHT,
  DEFAULT_WIDTH,
  PENDING_ROUTE,
  highestGeneratedNumber,
  indexBetween,
  isCentred,
  isLabelElement,
  isShapeElement,
  makeArrow,
  makeLabel,
  makeShape,
  makeText,
  markDeleted,
  newGeneratedId,
  setTextContent,
} from "./create";

type Draft = {
  byId: Map<string, BoardElement>;
  head: readonly BoardElement[];
  reservedIds: Set<string>;
  createdIds: string[];
  lastIndex: FractionalIndex | null;
  nextNumber: number;
  labelIdsByContainer: Map<string, Set<string>>;
  pendingArrowIds: Set<string>;
};

export type PatchResult = { elements: BoardElement[]; createdIds: string[] };

const SHAPE_GAP = 80;

export function applyPatch(
  elements: readonly BoardElement[],
  ops: readonly Op[],
  head: readonly BoardElement[] = elements,
): PatchResult {
  if (ops.length > MAX_OPS_PER_PATCH) {
    refuse("too_many_ops", `a patch holds at most ${MAX_OPS_PER_PATCH} ops, got ${ops.length}`);
  }
  checkOps(ops);
  const draft = startDraft(elements, head);
  for (const op of ops) {
    applyOp(draft, op);
  }
  const settled = settle([...draft.byId.values()]);
  assertCapacity(settled);
  return { elements: settled, createdIds: draft.createdIds };
}

function startDraft(elements: readonly BoardElement[], head: readonly BoardElement[]): Draft {
  const draft: Draft = {
    byId: new Map(elements.map((element) => [element.id, element])),
    head,
    reservedIds: new Set(head.map((element) => element.id)),
    createdIds: [],
    lastIndex: null,
    nextNumber: 0,
    labelIdsByContainer: new Map(),
    pendingArrowIds: new Set(),
  };
  for (const element of elements) {
    const key = element.index as FractionalIndex;
    if (draft.lastIndex === null || key > draft.lastIndex) {
      draft.lastIndex = key;
    }
    remember(draft, element);
  }
  draft.nextNumber = highestGeneratedNumber([...draft.byId.keys(), ...draft.reservedIds]) + 1;
  return draft;
}

function nextIndex(draft: Draft): FractionalIndex {
  const key = indexBetween(draft.lastIndex, null);
  draft.lastIndex = key;
  return key;
}

function remember(draft: Draft, element: BoardElement): void {
  if (isLabelElement(element) && element.containerId) {
    const ids = draft.labelIdsByContainer.get(element.containerId) ?? new Set<string>();
    ids.add(element.id);
    draft.labelIdsByContainer.set(element.containerId, ids);
  }
  if (element.type === "arrow" && element.customData?.boardRoute === PENDING_ROUTE) {
    draft.pendingArrowIds.add(element.id);
  }
}

function putElement(draft: Draft, element: BoardElement): void {
  draft.byId.set(element.id, element);
  remember(draft, element);
}

function liveLabelsOf(draft: Draft, shapeId: string): TextElement[] {
  const labels: TextElement[] = [];
  for (const id of draft.labelIdsByContainer.get(shapeId) ?? []) {
    const label = draft.byId.get(id);
    if (label && isLabelElement(label) && label.containerId === shapeId && !label.isDeleted) {
      labels.push(label);
    }
  }
  return labels;
}

function takenIds(draft: Draft): { has(id: string): boolean } {
  return { has: (id) => draft.byId.has(id) || draft.reservedIds.has(id) };
}

function takeGeneratedId(draft: Draft): string {
  const generated = newGeneratedId(takenIds(draft), draft.nextNumber);
  draft.nextNumber = generated.next;
  return generated.id;
}

function applyOp(draft: Draft, op: Op): void {
  if (op.op === "add") {
    addElement(draft, op.element);
  } else if (op.op === "change") {
    changeElement(draft, op.id, op.set);
  } else {
    removeElement(draft, op.id);
  }
}

function addElement(draft: Draft, input: AddInput): void {
  const id = input.id ?? takeGeneratedId(draft);
  if (takenIds(draft).has(id)) {
    refuse("duplicate_id", `id ${id} already exists`);
  }
  draft.createdIds.push(id);
  if (input.type === "arrow") {
    addArrow(draft, id, input);
  } else if (input.type === "text") {
    addFreeText(draft, id, input);
  } else {
    addShape(draft, id, input);
  }
}

// Without both x and y, the element goes to the right of everything else, level with the top
// of the element whose right edge is furthest. Arrows and labels inside shapes do not count.
function placementFor(draft: Draft, input: AddInput): { x: number; y: number } {
  if (input.x === undefined && input.y === undefined) {
    return rightOfEverything(draft);
  }
  return { x: input.x ?? 0, y: input.y ?? 0 };
}

function rightOfEverything(draft: Draft): { x: number; y: number } {
  let furthest: BoardElement | null = null;
  for (const element of placeableElements(draft)) {
    if (furthest === null || element.x + element.width > furthest.x + furthest.width) {
      furthest = element;
    }
  }
  if (furthest === null) {
    return { x: 0, y: 0 };
  }
  return { x: furthest.x + furthest.width + SHAPE_GAP, y: furthest.y };
}

// Live elements of the draft, which holds the base with this patch applied so far, and of
// the head, so a shape added since the base was read is not landed on.
function placeableElements(draft: Draft): BoardElement[] {
  return [...draft.byId.values(), ...draft.head].filter(
    (element) => !element.isDeleted && element.type !== "arrow" && !isLabelElement(element),
  );
}

function addShape(draft: Draft, id: string, input: AddInput): void {
  if (input.type === "text" || input.type === "arrow") {
    refuse("bad_type", `${input.type} is not a shape`);
  }
  const spot = placementFor(draft, input);
  const shape = makeShape({
    id,
    kind: input.type,
    x: spot.x,
    y: spot.y,
    width: input.width ?? DEFAULT_WIDTH,
    height: input.height ?? DEFAULT_HEIGHT,
    color: input.color,
    index: nextIndex(draft),
  });
  putElement(draft, shape);
  if (input.text) {
    putElement(draft, makeLabel(shape, input.text, nextIndex(draft)));
  }
}

function addFreeText(draft: Draft, id: string, input: AddInput): void {
  const spot = placementFor(draft, input);
  putElement(
    draft,
    makeText({
      id,
      x: spot.x,
      y: spot.y,
      text: input.text ?? "",
      color: input.color,
      containerId: null,
      index: nextIndex(draft),
    }),
  );
}

function addArrow(draft: Draft, id: string, input: AddInput): void {
  if (input.from === undefined || input.to === undefined) {
    refuse("missing_endpoint", "an arrow needs from and to");
  }
  const from = requireShape(draft, input.from);
  const to = requireShape(draft, input.to);
  if (from.id === to.id) {
    refuse("invalid_arrow", "an arrow needs two different shapes");
  }
  putElement(draft, makeArrow({ id, fromId: from.id, toId: to.id, index: nextIndex(draft) }));
}

function requireLive(draft: Draft, id: string): BoardElement {
  const element = draft.byId.get(id);
  if (!element || element.isDeleted) {
    refuse("unknown_element", `no live element with id ${id}`);
  }
  return element;
}

function requireShape(draft: Draft, id: string): BoardElement {
  const element = requireLive(draft, id);
  if (!isShapeElement(element)) {
    refuse("bad_target", `${id} is not a box, ellipse or diamond`);
  }
  return element;
}

function changeElement(draft: Draft, id: string, set: SetFields): void {
  const element = requireLive(draft, id);
  if (element.type === "arrow" || isLabelElement(element)) {
    refuse("bad_target", `${id} cannot be changed directly`);
  }
  if (isShapeElement(element)) {
    changeShape(draft, element, set);
  } else {
    changeFreeText(draft, element, set);
  }
}

function changeShape(draft: Draft, previous: BoardElement, set: SetFields): void {
  const colored = set.color === undefined ? {} : { backgroundColor: set.color, fillStyle: "solid" };
  const next = {
    ...previous,
    x: set.x ?? previous.x,
    y: set.y ?? previous.y,
    width: set.width ?? previous.width,
    height: set.height ?? previous.height,
    ...colored,
  } as BoardElement;
  putElement(draft, next);
  shiftLabels(draft, previous, next);
  if (set.text !== undefined) {
    setShapeText(draft, next, set.text);
  }
}

// Centred labels are re-centred by settle. Any other label keeps its offset from the shape.
function shiftLabels(draft: Draft, previous: BoardElement, next: BoardElement): void {
  const deltaX = next.x - previous.x;
  const deltaY = next.y - previous.y;
  for (const label of liveLabelsOf(draft, previous.id)) {
    if (!isCentred(label)) {
      putElement(draft, { ...label, x: label.x + deltaX, y: label.y + deltaY } as BoardElement);
    }
  }
}

function setShapeText(draft: Draft, shape: BoardElement, text: string): void {
  const labels = liveLabelsOf(draft, shape.id);
  if (text === "") {
    for (const label of labels) {
      putElement(draft, markDeleted(label));
    }
    return;
  }
  const [first] = labels;
  if (first) {
    putElement(draft, setTextContent(first, text));
    return;
  }
  putElement(draft, makeLabel(shape, text, nextIndex(draft)));
}

function changeFreeText(draft: Draft, element: BoardElement, set: SetFields): void {
  let next = { ...element, x: set.x ?? element.x, y: set.y ?? element.y } as BoardElement;
  if (set.color !== undefined) {
    next = { ...next, strokeColor: set.color } as BoardElement;
  }
  if (set.text !== undefined) {
    next = setTextContent(next, set.text);
  }
  putElement(draft, next);
}

function removeElement(draft: Draft, id: string): void {
  const element = requireLive(draft, id);
  if (isLabelElement(element)) {
    refuse("bad_target", `${id} is a label; change its shape instead`);
  }
  putElement(draft, markDeleted(element));
  if (isShapeElement(element)) {
    for (const label of liveLabelsOf(draft, id)) {
      putElement(draft, markDeleted(label));
    }
  }
  removePendingArrowsBoundTo(draft, id);
}

// An arrow that has not been routed yet cannot keep a dead end, so it goes with its shape.
function removePendingArrowsBoundTo(draft: Draft, shapeId: string): void {
  for (const arrowId of draft.pendingArrowIds) {
    const arrow = draft.byId.get(arrowId) as ArrowElement | undefined;
    if (arrow && !arrow.isDeleted && isBoundTo(arrow, shapeId)) {
      putElement(draft, markDeleted(arrow));
    }
  }
}

function isBoundTo(arrow: ArrowElement, shapeId: string): boolean {
  return arrow.startBinding?.elementId === shapeId || arrow.endBinding?.elementId === shapeId;
}

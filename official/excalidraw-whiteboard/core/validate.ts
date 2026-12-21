import type { AddType } from "./types";
import { refuse } from "./types";

const ADD_TYPES: readonly AddType[] = ["box", "ellipse", "diamond", "text", "arrow"];
const ADD_FIELDS = ["id", "type", "x", "y", "width", "height", "text", "color", "from", "to"];
const SET_FIELDS = ["x", "y", "width", "height", "text", "color"];
const NUMBER_FIELDS = ["x", "y", "width", "height"];
const POSITIVE_FIELDS = ["width", "height"];

type Fields = { [key: string]: unknown };

// Positions in messages are 1-based.
export function checkOps(ops: readonly unknown[]): void {
  ops.forEach((op, index) => checkOp(op, index + 1));
}

function checkOp(op: unknown, position: number): void {
  if (!isFields(op)) {
    badOp(position, "an op must be an object");
  }
  if (op.op === "add") {
    checkAdd(op.element, position);
  } else if (op.op === "change") {
    checkId(op.id, position);
    checkFields(op.set, SET_FIELDS, position);
  } else if (op.op === "remove") {
    checkId(op.id, position);
  } else {
    badOp(position, `unknown op ${JSON.stringify(op.op)}`);
  }
}

function checkAdd(element: unknown, position: number): void {
  if (!isFields(element)) {
    badOp(position, "add needs an element object");
  }
  if (!ADD_TYPES.includes(element.type as AddType)) {
    badOp(position, `unknown type ${JSON.stringify(element.type)}`);
  }
  checkFields(element, ADD_FIELDS, position);
}

function checkFields(fields: unknown, allowed: readonly string[], position: number): void {
  if (!isFields(fields)) {
    badOp(position, "fields must be an object");
  }
  for (const key of Object.keys(fields)) {
    if (!allowed.includes(key)) {
      badOp(position, `unknown field ${key}`);
    }
  }
  checkNumbers(fields, position);
  checkStrings(fields, position);
}

function checkNumbers(fields: Fields, position: number): void {
  for (const key of NUMBER_FIELDS) {
    const value = fields[key];
    if (value === undefined) {
      continue;
    }
    if (typeof value !== "number" || !Number.isFinite(value)) {
      badOp(position, `${key} must be a finite number`);
    }
    if (POSITIVE_FIELDS.includes(key) && value <= 0) {
      badOp(position, `${key} must be above 0`);
    }
  }
}

function checkStrings(fields: Fields, position: number): void {
  for (const key of ["id", "text", "color", "from", "to"]) {
    const value = fields[key];
    if (value !== undefined && typeof value !== "string") {
      badOp(position, `${key} must be a string`);
    }
  }
}

function checkId(id: unknown, position: number): void {
  if (typeof id !== "string" || id === "") {
    badOp(position, "op needs an element id");
  }
}

function isFields(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function badOp(position: number, problem: string): never {
  return refuse("bad_op", `op ${position}: ${problem}`);
}


export const MAX_BODY_BYTES = 8 * 1024 * 1024;
const MAX_KEY_LENGTH = 200;
const OP_NAMES = new Set(["add", "change", "remove"]);

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export type Body = Record<string, unknown>;

export async function readJsonBody(request: Request): Promise<Body> {
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY_BYTES) {
    throw new HttpError(413, "request body is over 8 MB");
  }
  const text = await readCapped(request);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new HttpError(400, "body is not valid JSON");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new HttpError(400, "body must be a JSON object");
  }
  return parsed as Body;
}

async function readCapped(request: Request): Promise<string> {
  if (request.body === null) {
    return "";
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel();
      throw new HttpError(413, "request body is over 8 MB");
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

export function requireAs(body: Body): "person" | "agent" {
  const value = body.as;
  if (value !== "person" && value !== "agent") {
    throw new HttpError(400, 'as must be "person" or "agent"');
  }
  return value;
}

export function requireString(body: Body, key: string): string {
  const value = body[key];
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_KEY_LENGTH) {
    throw new HttpError(400, `${key} must be a non-empty string`);
  }
  return value;
}

export function optionalKey(body: Body): string | undefined {
  return body.key === undefined ? undefined : requireString(body, "key");
}

export function requireRevision(body: Body, key: string): number {
  const value = body[key];
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new HttpError(400, `${key} must be a whole number of 1 or more`);
  }
  return value;
}

export function requireOps(body: Body): Record<string, unknown>[] {
  const ops = body.ops;
  if (!Array.isArray(ops)) {
    throw new HttpError(400, "ops must be a list");
  }
  for (const op of ops) {
    if (!isRecord(op) || typeof op.op !== "string" || !OP_NAMES.has(op.op)) {
      throw new HttpError(400, 'every op needs an op of "add", "change" or "remove"');
    }
  }
  return ops as Record<string, unknown>[];
}

export function requireElements(body: Body, key = "changed"): Record<string, unknown>[] {
  const elements = body[key];
  if (!Array.isArray(elements)) {
    throw new HttpError(400, `${key} must be a list`);
  }
  for (const element of elements) {
    if (!isRecord(element) || typeof element.id !== "string" || typeof element.type !== "string") {
      throw new HttpError(400, `every ${key} element needs a string id and type`);
    }
  }
  return elements as Record<string, unknown>[];
}

export function optionalElements(body: Body, key: string): Record<string, unknown>[] | undefined {
  return body[key] === undefined ? undefined : requireElements(body, key);
}

export function requireChoice(body: Body): "mine" | "kept" {
  const value = body.choice;
  if (value !== "mine" && value !== "kept") {
    throw new HttpError(400, 'choice must be "mine" or "kept"');
  }
  return value;
}

export function requireWholeNumber(text: string | null, name: string): number {
  const value = Number(text);
  if (text === null || text === "" || !Number.isInteger(value) || value < 0) {
    throw new HttpError(400, `${name} must be a whole number`);
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

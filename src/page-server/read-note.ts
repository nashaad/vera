import type { HealthNote } from "../../packages/arc/src/health/report-types.ts";
import { pageServerBase, readPageServerUrlThroughHost } from "./host-client.ts";

export type NoteRead =
    | { readonly ok: true; readonly title: string; readonly text: string }
    | { readonly ok: false; readonly reason: string };

const HOST_TIMEOUT_MS = 5_000;
const PAGE_SERVER_TIMEOUT_MS = 10_000;
const NOTES_READ_PATH = "x/vera.notes/notes/api/read";
const NOT_ANSWERED = "Notes did not answer.";
const NOT_TURNED_ON = "Notes is not turned on.";
const NOTE_MISSING = "There is no note with that id.";

type Fields = Record<string, unknown>;

export async function readNote(socketPath: string, id: string): Promise<NoteRead> {
    try {
        const base = await pageServerOrigin(socketPath);
        const response = await fetch(new URL(NOTES_READ_PATH, base), {
            method: "POST",
            headers: { "content-type": "application/json", origin: new URL(base).origin },
            body: JSON.stringify({ id }),
            signal: AbortSignal.timeout(PAGE_SERVER_TIMEOUT_MS),
        });
        return await answer(response);
    } catch {
        return { ok: false, reason: NOT_ANSWERED };
    }
}

// Every note is read before the model is called, so one missing note stops the assessment.
export async function readNotes(ids: readonly string[], read: (id: string) => Promise<NoteRead>): Promise<HealthNote[]> {
    const notes: HealthNote[] = [];
    for (const id of ids) {
        const note = await read(id);
        if (!note.ok) throw new Error(`Note ${id}: ${note.reason}`);
        notes.push({ id, title: note.title, text: note.text });
    }
    return notes;
}

async function pageServerOrigin(socketPath: string): Promise<string> {
    const pageServer = await readPageServerUrlThroughHost(socketPath, HOST_TIMEOUT_MS);
    if ("unavailable" in pageServer) throw new Error(pageServer.unavailable);
    const base = pageServerBase(pageServer.url);
    if (base === undefined) throw new Error("not loopback");
    return base;
}

async function answer(response: Response): Promise<NoteRead> {
    const body: unknown = await response.json().catch(() => undefined);
    if (response.status === 404) return { ok: false, reason: isMissingNote(body) ? NOTE_MISSING : NOT_TURNED_ON };
    if (!response.ok) return { ok: false, reason: NOT_ANSWERED };
    if (!isFields(body) || typeof body.text !== "string") return { ok: false, reason: NOT_ANSWERED };
    const title = typeof body.title === "string" ? body.title : "";
    return { ok: true, title, text: body.text };
}

function isMissingNote(body: unknown): boolean {
    return isFields(body) && body.error === "note not found";
}

function isFields(value: unknown): value is Fields {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

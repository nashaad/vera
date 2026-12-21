import { pageServerBase, readPageServerUrlThroughHost } from "../../../src/page-server/host-client.ts";
import { runScheduleOperationThroughHost } from "../../../src/host/schedule-client.ts";
import type {
    ArtifactListing,
    ArtifactListResult,
    NotesPinRequest,
    NotesPinResult,
    NotesPreviewResult,
    NotesSearchNote,
    NotesSearchRequest,
    NotesSearchResult,
    ScheduleListing,
    ScheduleListResult,
} from "../../ui/src/protocol/palette-sources.ts";

const HOST_TIMEOUT_MS = 5_000;
const PAGE_SERVER_TIMEOUT_MS = 10_000;
const MAX_QUERY_CHARS = 1000;
const MAX_TEXT_CHARS = 200;
const MAX_OFFSET = 100_000;
const PREVIEW_CHARS = 4000;
// One page of notes from discover; more is a reply this client refuses.
const MAX_NOTES = 50;
const MAX_SNIPPET_CHARS = 2000;
const ARTIFACT_LIMIT = 200;
const MAX_SCHEDULES = 1000;
const NOTES_API = "x/vera.notes/notes/api/";
const ARTIFACTS_API = "x/vera.artifacts/artifacts/api/";
const SORTS: ReadonlySet<string> = new Set([
    "relevance", "titleAsc", "titleDesc", "sizeAsc", "sizeDesc", "modifiedDesc", "modifiedAsc", "createdDesc", "createdAsc",
]);

type Fields = Record<string, unknown>;

function isFields(value: unknown): value is Fields {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown, limit: number): string | undefined {
    return typeof value === "string" && value.length <= limit ? value : undefined;
}

function sort(value: unknown): string | undefined {
    return typeof value === "string" && SORTS.has(value) ? value : undefined;
}

export function notesSearchArgument(value: unknown): NotesSearchRequest | undefined {
    if (!isFields(value)) return undefined;
    const query = text(value.query, MAX_QUERY_CHARS);
    const order = sort(value.sort);
    const offset = value.offset;
    if (query === undefined || order === undefined) return undefined;
    if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0 || offset > MAX_OFFSET) return undefined;
    const tag = value.tag === undefined ? undefined : text(value.tag, MAX_TEXT_CHARS);
    if (value.tag !== undefined && (tag === undefined || tag.length === 0)) return undefined;
    return { query, offset, sort: order, ...(tag === undefined ? {} : { tag }) };
}

export function notesPinArgument(value: unknown): NotesPinRequest | undefined {
    if (!isFields(value)) return undefined;
    const title = text(value.title, MAX_TEXT_CHARS)?.trim();
    const query = text(value.query, MAX_QUERY_CHARS);
    const order = value.sort === "" ? "" : sort(value.sort);
    if (title === undefined || title.length === 0 || query === undefined || order === undefined) return undefined;
    return { title, query, sort: order };
}

export function noteIdArgument(value: unknown): string | undefined {
    return typeof value === "string" && value.length > 0 && value.length <= 128 ? value : undefined;
}

async function pageServerOrigin(socketPath: string | undefined): Promise<string> {
    if (socketPath === undefined) throw new Error("The host is not running.");
    const pageServer = await readPageServerUrlThroughHost(socketPath, HOST_TIMEOUT_MS);
    if ("unavailable" in pageServer) throw new Error(pageServer.unavailable);
    const base = pageServerBase(pageServer.url);
    if (base === undefined) throw new Error("The host gave a page address this window does not open.");
    return base;
}

// The page server takes a POST only from its own origin, so the request names it.
async function postNotes(socketPath: string | undefined, route: string, body: Fields): Promise<unknown> {
    const base = await pageServerOrigin(socketPath);
    const response = await fetch(new URL(`${NOTES_API}${route}`, base), {
        method: "POST",
        headers: { "content-type": "application/json", origin: new URL(base).origin },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(PAGE_SERVER_TIMEOUT_MS),
    });
    return answer(response, "Notes");
}

async function answer(response: Response, what: string): Promise<unknown> {
    const body: unknown = await response.json().catch(() => undefined);
    if (response.ok) return body;
    if (response.status === 404) throw new Error(`${what} is not turned on.`);
    throw new Error(isFields(body) && typeof body.error === "string" ? body.error.slice(0, 300) : `${what} answered ${response.status}.`);
}

function failure(error: unknown, fallback: string): { readonly ok: false; readonly reason: string } {
    return { ok: false, reason: error instanceof Error && error.message.length > 0 ? error.message : fallback };
}

// The discover route reads tag filters at the top level of the body.
export function notesSearchBody(request: NotesSearchRequest): Fields {
    return {
        query: request.query,
        offset: request.offset,
        descendants: false,
        field: "any",
        sort: request.sort,
        paths: true,
        ...(request.tag === undefined ? {} : { include: [request.tag] }),
    };
}

export async function searchNotes(socketPath: string | undefined, request: NotesSearchRequest): Promise<NotesSearchResult> {
    try {
        const body = await postNotes(socketPath, "discover", notesSearchBody(request));
        const notes = isFields(body) ? parseNotes(body.notes) : undefined;
        if (!isFields(body) || notes === undefined) return { ok: false, reason: "Notes sent results this window could not read." };
        const next = body.nextOffset;
        return { ok: true, notes, nextOffset: typeof next === "number" && Number.isSafeInteger(next) ? next : undefined };
    } catch (error) {
        return failure(error, "Notes did not answer the search.");
    }
}

export function parseNotes(value: unknown): readonly NotesSearchNote[] | undefined {
    if (!Array.isArray(value) || value.length > MAX_NOTES) return undefined;
    const notes: NotesSearchNote[] = [];
    for (const entry of value) {
        if (!isFields(entry) || typeof entry.id !== "string" || typeof entry.title !== "string" || typeof entry.updatedAt !== "number") return undefined;
        notes.push({
            id: entry.id,
            title: entry.title.slice(0, MAX_TEXT_CHARS),
            snippet: typeof entry.snippet === "string" ? entry.snippet.slice(0, MAX_SNIPPET_CHARS) : "",
            path: typeof entry.path === "string" ? entry.path.slice(0, MAX_TEXT_CHARS) : "",
            updatedAt: entry.updatedAt,
        });
    }
    return notes;
}

// The note comes back whole, up to 1 MiB; only its opening crosses to the window.
export async function previewNote(socketPath: string | undefined, id: string): Promise<NotesPreviewResult> {
    try {
        const body = await postNotes(socketPath, "read", { id });
        if (!isFields(body) || typeof body.text !== "string") return { ok: false, reason: "Preview unavailable." };
        const title = typeof body.title === "string" ? body.title.slice(0, MAX_TEXT_CHARS) : "";
        return { ok: true, title, text: body.text.slice(0, PREVIEW_CHARS) };
    } catch (error) {
        return failure(error, "Preview unavailable.");
    }
}

export type NoteTitleResult = { readonly ok: true; readonly title: string } | { readonly ok: false; readonly reason: string };

// Unlike previewNote, a missing note and Notes being off get different reasons. Only the title leaves here.
export async function noteTitle(socketPath: string | undefined, id: string): Promise<NoteTitleResult> {
    try {
        const base = await pageServerOrigin(socketPath);
        const response = await fetch(new URL(`${NOTES_API}read`, base), {
            method: "POST",
            headers: { "content-type": "application/json", origin: new URL(base).origin },
            body: JSON.stringify({ id }),
            signal: AbortSignal.timeout(PAGE_SERVER_TIMEOUT_MS),
        });
        if (response.status === 404) return { ok: false, reason: await notFoundReason(response) };
        const body = await answer(response, "Notes");
        const title = isFields(body) && typeof body.title === "string" ? body.title.slice(0, MAX_TEXT_CHARS) : "";
        return { ok: true, title };
    } catch {
        // Transport errors name the socket path, so the reason is fixed text.
        return { ok: false, reason: "Notes did not answer." };
    }
}

// Notes answers a missing note in JSON. With Notes off, the page server answers in plain text.
async function notFoundReason(response: Response): Promise<string> {
    const body: unknown = await response.json().catch(() => undefined);
    return isFields(body) ? "There is no note with that id." : "Notes is not turned on.";
}

// Saved the way the Notes page saves a search, so its sidebar opens it.
export async function pinNotesSearch(socketPath: string | undefined, request: NotesPinRequest): Promise<NotesPinResult> {
    try {
        const saved = { folder: "", query: request.query, filters: {}, ...(request.sort === "" ? {} : { sort: request.sort }) };
        await postNotes(socketPath, "library", {
            action: "pin", kind: "search", id: crypto.randomUUID(), title: request.title, value: JSON.stringify(saved),
        });
        return { ok: true };
    } catch (error) {
        return failure(error, "The search could not be pinned.");
    }
}

export async function listArtifacts(socketPath: string | undefined): Promise<ArtifactListResult> {
    try {
        const base = await pageServerOrigin(socketPath);
        const response = await fetch(new URL(`${ARTIFACTS_API}artifacts?limit=${ARTIFACT_LIMIT}`, base), {
            signal: AbortSignal.timeout(PAGE_SERVER_TIMEOUT_MS),
        });
        const body = await answer(response, "Artifacts");
        const artifacts = isFields(body) ? parseArtifacts(body.artifacts) : undefined;
        return artifacts === undefined ? { ok: false, reason: "Artifacts sent a list this window could not read." } : { ok: true, artifacts };
    } catch (error) {
        return failure(error, "Artifacts did not answer.");
    }
}

// The artifact list sends an ISO timestamp; the palette works in epoch milliseconds.
function artifactTime(value: unknown): number {
    if (typeof value === "number") return Number.isFinite(value) ? value : 0;
    if (typeof value !== "string") return 0;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
}

export function parseArtifacts(value: unknown): readonly ArtifactListing[] | undefined {
    if (!Array.isArray(value) || value.length > ARTIFACT_LIMIT) return undefined;
    const artifacts: ArtifactListing[] = [];
    for (const entry of value) {
        if (!isFields(entry) || typeof entry.sessionId !== "string" || typeof entry.name !== "string" || typeof entry.title !== "string") return undefined;
        if (entry.sessionId.length > 128 || entry.name.length > 64) return undefined;
        artifacts.push({
            sessionId: entry.sessionId,
            name: entry.name,
            title: entry.title.slice(0, MAX_TEXT_CHARS),
            updatedAt: artifactTime(entry.updatedAt),
            openComments: typeof entry.openComments === "number" ? entry.openComments : 0,
        });
    }
    return artifacts;
}

export async function listSchedules(socketPath: string | undefined): Promise<ScheduleListResult> {
    if (socketPath === undefined) return { ok: false, reason: "The host is not running." };
    try {
        const result = await runScheduleOperationThroughHost(socketPath, { action: "list" }, HOST_TIMEOUT_MS);
        const schedules = parseSchedules(result.schedules);
        return schedules === undefined ? { ok: false, reason: "The host sent schedules this window could not read." } : { ok: true, schedules };
    } catch (error) {
        return failure(error, "The host did not list its schedules.");
    }
}

export function parseSchedules(value: unknown): readonly ScheduleListing[] | undefined {
    if (!Array.isArray(value) || value.length > MAX_SCHEDULES) return undefined;
    const schedules: ScheduleListing[] = [];
    for (const entry of value) {
        if (!isFields(entry)) return undefined;
        const { schedule_id: id, cron, timezone, address, next_run_at: next, enabled } = entry;
        if (typeof id !== "string" || typeof cron !== "string" || typeof address !== "string" || typeof enabled !== "boolean") return undefined;
        schedules.push({
            id: id.slice(0, MAX_TEXT_CHARS),
            cron: cron.slice(0, MAX_TEXT_CHARS),
            timezone: typeof timezone === "string" ? timezone.slice(0, MAX_TEXT_CHARS) : "",
            address: address.slice(0, MAX_TEXT_CHARS),
            nextRunAt: typeof next === "string" ? next : "",
            enabled,
        });
    }
    return schedules;
}

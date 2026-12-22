import type { PageLibraryContribution } from "../extensions/contributions.ts";
import type { VeraPageRouteHandler } from "../sdk/pages.ts";
import { isSameOrigin } from "./same-origin.ts";
import { LIBRARY_PAGE_TIMEOUT_MS, LibraryTimeoutError, withTimeout } from "./library-items.ts";

const MAX_ID_CHARS = 200;
const ACTIONS: ReadonlySet<string> = new Set(["delete", "star", "unstar"]);

export type LibraryAction = "delete" | "star" | "unstar";

export interface LibraryActionPage {
    readonly extensionId: string;
    readonly pageId: string;
    readonly library: PageLibraryContribution | undefined;
    readonly handlers: ReadonlyMap<string, VeraPageRouteHandler>;
}

interface ActionRequest {
    readonly page: string;
    readonly id: string;
    readonly action: LibraryAction;
}

type FindPage = (extensionId: string, pageId: string) => LibraryActionPage | undefined;

export function libraryActionRoute(
    findPage: FindPage,
    log: (message: string) => void,
): (request: Request, url: URL) => Promise<Response> {
    return async (request, url) => {
        if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
        if (!isSameOrigin(request, url)) return new Response("Forbidden", { status: 403 });
        const body = parseActionRequest(await readJson(request));
        if (body === undefined) return Response.json({ error: "invalid action" }, { status: 400 });
        const [extensionId, pageId] = splitPage(body.page);
        const page = findPage(extensionId, pageId);
        const route = page === undefined ? undefined : declaredRoute(page.library, body.action);
        if (page === undefined || route === undefined) {
            return Response.json({ error: "unknown library action" }, { status: 404 });
        }
        try {
            await withTimeout(invoke(page, route, body), LIBRARY_PAGE_TIMEOUT_MS);
            return Response.json({ ok: true });
        } catch (error) {
            log(`${extensionId}/${pageId}: ${error instanceof Error ? error.message : String(error)}`);
            if (error instanceof LibraryTimeoutError) {
                return Response.json({ error: "library action timed out; its outcome is unknown" }, { status: 504 });
            }
            return Response.json({ error: "library action failed" }, { status: 502 });
        }
    };
}

// The page's route answers in-process, with the same origin rule the browser follows.
async function invoke(page: LibraryActionPage, route: string, body: ActionRequest): Promise<void> {
    const handler = page.handlers.get(route);
    if (handler === undefined) throw new Error(`library route ${route} is not registered`);
    const url = new URL(
        `http://localhost/x/${encodeURIComponent(page.extensionId)}/${page.pageId}/api/${route}`,
    );
    const request = new Request(url.href, {
        method: "POST",
        headers: { "content-type": "application/json", origin: url.origin },
        body: JSON.stringify(payloadFor(body)),
    });
    const response = await handler(request, url);
    if (!response.ok) throw new Error(`library route answered ${response.status}`);
}

function payloadFor(body: ActionRequest): Record<string, unknown> {
    if (body.action === "delete") return { id: body.id };
    return { id: body.id, starred: body.action === "star" };
}

function declaredRoute(library: PageLibraryContribution | undefined, action: LibraryAction): string | undefined {
    return action === "delete" ? library?.delete : library?.star;
}

function splitPage(page: string): [string, string] {
    const slash = page.indexOf("/");
    return [page.slice(0, slash), page.slice(slash + 1)];
}

function parseActionRequest(value: unknown): ActionRequest | undefined {
    if (!isRecord(value)) return undefined;
    const { page, id, action } = value;
    if (typeof page !== "string" || page.indexOf("/") < 1) return undefined;
    if (typeof id !== "string" || id.length < 1 || id.length > MAX_ID_CHARS) return undefined;
    if (typeof action !== "string" || !ACTIONS.has(action)) return undefined;
    return { page, id, action: action as LibraryAction };
}

async function readJson(request: Request): Promise<unknown> {
    try {
        return await request.json();
    } catch {
        return undefined;
    }
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

import { userInfo } from "node:os";
import { join } from "node:path";

import { CONTEXT_ITEM_SIZE_LIMIT } from "../../src/attachments/file-limits.ts";
import type { VeraPageApi, VeraMarkdownBlock } from "../../src/sdk/pages.ts";
import {
    ARTIFACT_LIST_LIMIT,
    ARTIFACT_PAGE_SIZE,
    addComment,
    deleteComment,
    artifactTitle,
    artifactDirectory,
    isArtifactName,
    isOutdated,
    isSessionId,
    listComments,
    listArtifacts,
    markCommentSent,
    readArtifact,
    setCommentStatus,
    SessionArtifactTabCache,
    type ArtifactComment,
    type ArtifactRef,
} from "./artifact-store.ts";
import { libraryItems } from "./library-items.ts";

const MAX_COMMENT_LENGTH = 4000;

export interface PlacedComment extends ArtifactComment {
    readonly outdated: boolean;
    readonly blockIndex: number;
}

export function activatePage(page: VeraPageApi): void {
    const root = (): string => page.storage.profile;
    const viewer = viewerName();
    const tabCache = new SessionArtifactTabCache();

    page.route("session-tabs", (_request, url) => {
        const session = url.searchParams.get("session");
        if (!isSessionId(session)) return json({ error: "unknown session" }, 400);
        const selected = url.searchParams.get("artifact");
        if (selected !== null && !isArtifactName(selected)) return json({ error: "unknown artifact" }, 400);
        return json(tabCache.tabs(root(), session, selected ?? undefined, url.searchParams.get("newest") === "1"));
    });

    page.route("artifacts", (_request, url) => {
        const limit = Number(url.searchParams.get("limit") ?? ARTIFACT_PAGE_SIZE);
        return json({ ...listArtifacts(root(), limit), limit: ARTIFACT_LIST_LIMIT });
    });

    page.route("library-items", (_request, url) => {
        const limit = Number(url.searchParams.get("limit") ?? ARTIFACT_PAGE_SIZE);
        return json(libraryItems(root(), limit));
    });

    page.route("artifact", (_request, url) => {
        const ref = artifactRef(url.searchParams.get("session"), url.searchParams.get("artifact"));
        if (ref === undefined) return json({ error: "unknown artifact" }, 400);
        const artifact = readArtifact(root(), ref);
        const blocks = artifact === undefined ? [] : page.markdownBlocks(artifact.markdown);
        const comments = placeComments(listComments(root(), ref), artifact?.markdown ?? "", blocks);
        const state = {
            ...ref,
            title: artifact === undefined ? ref.name : artifactTitle(artifact.markdown, ref.name),
            viewer,
            exists: artifact !== undefined,
            updatedAt: artifact?.updatedAt,
            blocks,
            comments,
        };
        return json({ ...state, version: String(Bun.hash(JSON.stringify(state))) });
    });

    page.route("snapshot", async (_request, url) => {
        const ref = artifactRef(url.searchParams.get("session"), url.searchParams.get("artifact"));
        if (ref === undefined) return json({ error: "unknown artifact" }, 400);
        try {
            const file = Bun.file(join(artifactDirectory(root(), ref), "artifact.md"));
            const buffer = Buffer.from(await file.slice(0, CONTEXT_ITEM_SIZE_LIMIT + 1).arrayBuffer());
            if (buffer.length > CONTEXT_ITEM_SIZE_LIMIT) return json({ error: "artifact is too large" }, 413);
            return json({ ...ref, markdown: buffer.toString("utf8") });
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") return json({ error: "not found" }, 404);
            throw error;
        }
    });

    page.route("comments", async (request) => {
        if (request.method !== "POST") return json({ error: "use POST" }, 405);
        const body = await request.json() as Record<string, unknown>;
        const { session, artifact, quote, index, text, send } = body;
        const ref = artifactRef(session, artifact);
        if (
            ref === undefined
            || typeof quote !== "string"
            || typeof index !== "number"
            || typeof text !== "string"
            || text.trim().length === 0
            || text.length > MAX_COMMENT_LENGTH
            || (send !== undefined && typeof send !== "boolean")
        ) {
            return json({ error: "invalid comment" }, 400);
        }
        const comment = addComment(root(), ref, { quote, index, body: text.trim() });
        if (send !== true) return json({ comment });
        const sent = await sendComment(page, ref, comment.id);
        const stored = sent === "queued" ? markCommentSent(root(), ref, comment.id) : undefined;
        return json({ comment: stored ?? comment, sent });
    });

    page.route("comment", async (request) => {
        if (request.method !== "POST") return json({ error: "use POST" }, 405);
        const body = await request.json() as Record<string, unknown>;
        const { session, artifact, id, action } = body;
        const ref = artifactRef(session, artifact);
        if (ref === undefined || typeof id !== "string") {
            return json({ error: "invalid request" }, 400);
        }
        if (action === "delete") {
            return deleteComment(root(), ref, id) ? json({ ok: true }) : json({ error: "not found" }, 404);
        }
        if (action === "close" || action === "reopen") {
            const updated = setCommentStatus(root(), ref, id, action === "close" ? "closed" : "open", "user");
            return updated === undefined ? json({ error: "not found" }, 404) : json({ comment: updated });
        }
        return json({ error: "unknown action" }, 400);
    });
}

export type SendResult = "queued" | "not_found" | "failed";

// The comment is saved either way; only the inbox copy can fail.
async function sendComment(page: VeraPageApi, ref: ArtifactRef, id: string): Promise<SendResult> {
    try {
        const outcome = await page.host.request("send-comment", { session: ref.sessionId, artifact: ref.name, id });
        return outcome === "queued" || outcome === "not_found" ? outcome : "failed";
    } catch {
        return "failed";
    }
}

// A live comment sits under the block it quotes, picking the match nearest
// where it was left. An outdated one keeps its old position.
export function placeComments(
    comments: readonly ArtifactComment[],
    markdown: string,
    blocks: readonly VeraMarkdownBlock[],
): readonly PlacedComment[] {
    const last = Math.max(0, blocks.length - 1);
    return comments.map((comment) => {
        const outdated = isOutdated(comment, markdown);
        const quote = comment.quote.trim();
        const exact = nearest(blocks, comment.index, (block) => block.text === quote);
        const containing = exact ?? nearest(blocks, comment.index, (block) => block.text.includes(quote));
        const blockIndex = outdated || containing === undefined
            ? Math.min(comment.index, last)
            : containing;
        return { ...comment, outdated, blockIndex };
    });
}

function nearest(
    blocks: readonly VeraMarkdownBlock[],
    target: number,
    matches: (block: VeraMarkdownBlock) => boolean,
): number | undefined {
    let best: number | undefined;
    blocks.forEach((block, index) => {
        if (!matches(block)) return;
        if (best === undefined || Math.abs(index - target) < Math.abs(best - target)) {
            best = index;
        }
    });
    return best;
}

function viewerName(): string {
    try {
        return userInfo().username || "You";
    } catch {
        return "You";
    }
}

function artifactRef(session: unknown, artifact: unknown): ArtifactRef | undefined {
    return isSessionId(session) && isArtifactName(artifact) ? { sessionId: session, name: artifact } : undefined;
}

function json(body: unknown, status = 200): Response {
    return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

import { ArcStoreError } from "./errors.ts";
import type { Author, AuthorInput, AuthorKind } from "./types.ts";

export function writeAuthor(input?: AuthorInput): Author {
    if (input === undefined) return { kind: "user", sessionId: null };
    if (!input || typeof input !== "object") throw new ArcStoreError("invalid_request", "Invalid author");
    const kind = input.kind;
    const sessionId = (input as { sessionId?: unknown }).sessionId;
    if (kind === "session") {
        if (typeof sessionId !== "string" || !sessionId.trim()) throw new ArcStoreError("invalid_request", "Invalid author session ID");
        return { kind, sessionId };
    }
    if ((kind !== "user" && kind !== "import") || sessionId != null) throw new ArcStoreError("invalid_request", "Invalid author");
    return { kind, sessionId: null };
}

export function readAuthor(kind: AuthorKind | null, sessionId: string | null): Author | null {
    return kind === null ? null : { kind, sessionId };
}

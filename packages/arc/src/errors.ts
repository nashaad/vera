export type ArcStoreErrorCode = "invalid_request" | "not_found" | "conflict" | "too_large";

export class ArcStoreError extends Error {
    constructor(public readonly code: ArcStoreErrorCode, message: string) {
        super(message);
        this.name = "ArcStoreError";
    }
}

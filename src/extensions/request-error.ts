export type ExtensionRequestErrorCode =
    | "credential_invalid"
    | "extension_not_found"
    | "extension_not_running"
    | "host_process_only"
    | "request_not_open"
    | "request_not_registered";

export function isExtensionRequestErrorCode(value: unknown): value is ExtensionRequestErrorCode {
    return value === "credential_invalid"
        || value === "extension_not_found"
        || value === "extension_not_running"
        || value === "host_process_only"
        || value === "request_not_open"
        || value === "request_not_registered";
}

export class ExtensionRequestError extends Error {
    constructor(readonly code: ExtensionRequestErrorCode, message: string) {
        super(message);
        this.name = "ExtensionRequestError";
    }
}

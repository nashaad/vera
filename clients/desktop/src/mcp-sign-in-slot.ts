/** Holds the one sign-in that may be open, so Cancel always reaches it. */
export interface SignInSlot {
    /** Opens a sign-in, or returns undefined while another one is open. */
    open(): AbortController | undefined;
    close(controller: AbortController): void;
    cancel(): void;
}

export function createSignInSlot(): SignInSlot {
    let current: AbortController | undefined;
    return {
        open() {
            if (current !== undefined) return undefined;
            current = new AbortController();
            return current;
        },
        close(controller) {
            if (current === controller) current = undefined;
        },
        cancel() {
            current?.abort();
        },
    };
}

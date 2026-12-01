interface ResolvedPath {
    readonly kind: "resolved";
    readonly path: string;
}

interface AbortedPath {
    readonly kind: "aborted";
}

interface TimedOutPath {
    readonly kind: "timeout";
}

type InterruptedPath = AbortedPath | TimedOutPath;

export async function waitForReadPath(
    pending: Promise<string>,
    signal: AbortSignal,
    timeoutMs?: number,
): Promise<ResolvedPath | InterruptedPath> {
    let onAbort!: () => void;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const interrupted = new Promise<InterruptedPath>((resolve) => {
        onAbort = () => resolve({ kind: "aborted" });
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) onAbort();
        if (timeoutMs !== undefined) {
            timer = setTimeout(() => resolve({ kind: "timeout" }), timeoutMs);
        }
    });
    try {
        return await Promise.race([
            pending.then((path): ResolvedPath => ({ kind: "resolved", path })),
            interrupted,
        ]);
    } finally {
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
    }
}

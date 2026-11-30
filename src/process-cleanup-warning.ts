export function formatProcessCleanupWarning(pids: readonly number[] | undefined): string {
    return (pids ?? []).map((pid) => `PID ${pid}: Vera no longer manages it and it may still be running.`).join("\n");
}

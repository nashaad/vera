import { createConnection, type Socket } from "node:net";
import { parseHostCapabilities } from "./capabilities.ts";

export function requestArcHostCapabilities(socketPath: string, signal?: AbortSignal): Promise<readonly string[] | undefined | null> {
    return new Promise((resolve) => {
        if (signal?.aborted) return resolve(undefined);
        let socket: Socket;
        try {
            socket = createConnection(socketPath);
        } catch {
            resolve(undefined);
            return;
        }
        let finished = false;
        let buffered = "";
        const deadline = setTimeout(() => finish(undefined), 250);
        const finish = (capabilities: readonly string[] | undefined | null): void => {
            if (finished) return;
            finished = true;
            clearTimeout(deadline);
            signal?.removeEventListener("abort", onAbort);
            socket.destroy();
            resolve(capabilities);
        };
        const onAbort = (): void => finish(undefined);
        signal?.addEventListener("abort", onAbort, { once: true });
        if (signal?.aborted) onAbort();
        socket.setEncoding("utf8");
        socket.once("connect", () => socket.write(`${JSON.stringify({ type: "host_identity" })}\n`));
        socket.on("data", (chunk: string) => {
            buffered += chunk;
            if (buffered.length > 4_096) return finish(undefined);
            const newline = buffered.indexOf("\n");
            if (newline < 0) return;
            try {
                const value: unknown = JSON.parse(buffered.slice(0, newline));
                if (typeof value !== "object" || value === null || Array.isArray(value)) return finish(undefined);
                const response = value as Record<string, unknown>;
                if (response.type !== "host_identity" || !Number.isInteger(response.pid) || (response.pid as number) <= 0
                    || typeof response.started_at !== "string" || Number.isNaN(Date.parse(response.started_at))
                    || (response.worker_generation !== undefined
                        && (!Number.isSafeInteger(response.worker_generation) || (response.worker_generation as number) <= 0))) {
                    return finish(undefined);
                }
                finish(parseHostCapabilities(response.capabilities) ?? null);
            } catch {
                finish(undefined);
            }
        });
        socket.once("error", () => finish(undefined));
        socket.once("end", () => finish(undefined));
        socket.once("close", () => finish(undefined));
    });
}

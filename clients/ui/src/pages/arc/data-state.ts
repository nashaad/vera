import type { ArcData } from "./types.ts";

export function arcDataMessage<T>(data: ArcData<T>, label: string): string | undefined {
    if (data.state === "unknown") return `${label} not loaded.`;
    if (data.state === "failed") {
        const reason = data.reason.trim();
        return reason ? `${label} could not be loaded: ${reason}` : `${label} could not be loaded.`;
    }
    return undefined;
}

export function arcColumnMessage<T>(values: readonly ArcData<T>[], label: string): string | undefined {
    const failed = values.find((value) => value.state === "failed");
    if (failed !== undefined) return arcDataMessage(failed, label);
    const unknown = values.find((value) => value.state === "unknown");
    return unknown === undefined ? undefined : arcDataMessage(unknown, label);
}

export interface WaitPosition {
    account: string;
    place: string;
    sequence: number;
}

const shortName = /^[a-z][a-z0-9]{0,15}$/;

export function encodeWaitCursor(position: WaitPosition): string {
    return Buffer.from(JSON.stringify([1, position.account, position.place, position.sequence])).toString("base64url");
}

export function decodeWaitCursor(value: string): WaitPosition {
    if (value.length === 0 || value.length > 128 || !/^[A-Za-z0-9_-]+$/.test(value)) {
        throw new Error("invalid wait cursor");
    }
    try {
        const bytes = Buffer.from(value, "base64url");
        if (bytes.toString("base64url") !== value) throw new Error("invalid encoding");
        const item: unknown = JSON.parse(bytes.toString("utf8"));
        if (!Array.isArray(item) || item.length !== 4 || item[0] !== 1
            || typeof item[1] !== "string" || !shortName.test(item[1])
            || typeof item[2] !== "string" || !shortName.test(item[2])
            || !Number.isSafeInteger(item[3]) || item[3] < 0) {
            throw new Error("invalid contents");
        }
        return { account: item[1], place: item[2], sequence: item[3] };
    } catch {
        throw new Error("invalid wait cursor");
    }
}

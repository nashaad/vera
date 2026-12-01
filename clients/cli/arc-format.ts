export function plainField(value: unknown, multiline = false): string {
    const text = value === null || value === undefined ? ""
        : typeof value === "object" ? JSON.stringify(value)
        : String(value);
    return text.replace(/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g, (character) => {
        if (multiline && (character === "\n" || character === "\t")) return character;
        if (character === "\n") return "\\n";
        if (character === "\t") return "\\t";
        if (character === "\r") return "\\r";
        const code = character.charCodeAt(0);
        return code <= 0xff ? `\\x${code.toString(16).padStart(2, "0")}` : `\\u${code.toString(16).padStart(4, "0")}`;
    });
}

export function arcErrorMessage(value: unknown): string {
    const detail = plainField(value);
    return detail.endsWith(".") ? detail : `${detail}.`;
}

export const arcStoreUnavailable = "Arc store is unavailable";

export function handleArcPipeErrors(): void {
    process.stdout.on("error", (error: NodeJS.ErrnoException) => {
        if (error.code === "EPIPE") process.exit(0);
        throw error;
    });
}

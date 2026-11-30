export function decodeTablePipes(value: string): string {
    return value.replace(/\\+\|/g, (run) => {
        const count = run.length - 1;
        return count % 2 === 1 ? "\\".repeat((count - 1) / 2) + "|" : run;
    });
}

export function encodeTablePipes(value: string): string {
    return value.replace(/\\*\|/g, (run) => "\\".repeat((run.length - 1) * 2 + 1) + "|");
}

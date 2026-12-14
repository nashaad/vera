export function standingPermissionNote(when: Readonly<Record<string, unknown>>): string | undefined {
    const broadUnknownBash = (when.tool === undefined || when.tool === "bash")
        && (when.verb === undefined || when.verb === "unknown")
        && when.operation === undefined && when.path === undefined
        && when.pathGlob === undefined && when.host === undefined
        && when.scope === undefined && when.executable === undefined
        && (when.otherWorktree === undefined || when.otherWorktree === false)
        && (when.writeRoot === undefined || when.writeRoot === false);
    return broadUnknownBash
        ? "This entry no longer allows anything. Unidentified bash commands ask each time."
        : undefined;
}

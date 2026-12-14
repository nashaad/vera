export function isDirectAsyncChild(parentId: string, kind: string | undefined, ownerId: string | undefined): boolean {
    return kind === "background" && ownerId === parentId;
}

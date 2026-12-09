export const CORE_PERMISSION_OPERATIONS = new Set([
    "agent.close",
    "agent.inbox",
    "agent.message",
    "agent.roster",
    "agent.spawn",
    "data.read",
    "data.write",
    "extension.storage.read",
    "extension.storage.write",
    "function.call",
    "git.clone",
    "git.commit",
    "git.fetch",
    "git.ls_remote",
    "git.pull",
    "git.push",
    "git.remote_update",
    "memory.write",
    "process.kill",
    "process.read",
    "web.download",
    "web.fetch",
    "web.search",
]);

// Core operations any extension tool listed in unreviewed_tools may declare.
export const UNREVIEWED_OPERATIONS: ReadonlySet<string> = new Set([
    "extension.storage.read",
    "extension.storage.write",
]);

export function isReservedOperation(operation: string): boolean {
    return CORE_PERMISSION_OPERATIONS.has(operation) && !UNREVIEWED_OPERATIONS.has(operation);
}

import { open, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";

const MAX_GIT_FILE_BYTES = 4_096;

async function readGitFile(path: string): Promise<string | undefined> {
    const file = await open(path, "r");
    try {
        const buffer = Buffer.alloc(MAX_GIT_FILE_BYTES + 1);
        const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
        return bytesRead > MAX_GIT_FILE_BYTES ? undefined : buffer.subarray(0, bytesRead).toString("utf8");
    } finally {
        await file.close();
    }
}

interface CachedBranch {
    readonly gitMtime: number;
    readonly headPath: string;
    readonly headMtime: number;
    readonly branch: string | undefined;
}

export class WorkRowBranchCache {
    private readonly entries = new Map<string, CachedBranch>();
    private readonly pending = new Map<string, Promise<string | undefined>>();

    async read(workspace: string): Promise<string | undefined> {
        const pending = this.pending.get(workspace);
        if (pending !== undefined) return pending;
        const reading = this.readBranch(workspace);
        this.pending.set(workspace, reading);
        try {
            return await reading;
        } finally {
            this.pending.delete(workspace);
        }
    }

    private async readBranch(workspace: string): Promise<string | undefined> {
        try {
            const gitPath = join(workspace, ".git");
            const gitStat = await stat(gitPath);
            const cached = this.entries.get(workspace);
            let headPath: string;
            if (cached !== undefined && cached.gitMtime === gitStat.mtimeMs) {
                headPath = cached.headPath;
            } else if (gitStat.isDirectory()) {
                headPath = join(gitPath, "HEAD");
            } else {
                const pointer = (await readGitFile(gitPath))?.trim();
                if (pointer === undefined || !pointer.startsWith("gitdir: ")) return undefined;
                const target = pointer.slice(8);
                headPath = join(isAbsolute(target) ? target : resolve(dirname(gitPath), target), "HEAD");
            }
            const headStat = await stat(headPath);
            if (cached !== undefined && cached.gitMtime === gitStat.mtimeMs
                && cached.headPath === headPath && cached.headMtime === headStat.mtimeMs) {
                this.entries.delete(workspace);
                this.entries.set(workspace, cached);
                return cached.branch;
            }
            const head = (await readGitFile(headPath))?.trim();
            if (head === undefined) return undefined;
            const branch = head.startsWith("ref: refs/heads/")
                ? head.slice("ref: refs/heads/".length) || undefined
                : /^[0-9a-f]{40,64}$/i.test(head) ? head.slice(0, 7) : undefined;
            this.entries.delete(workspace);
            this.entries.set(workspace, { gitMtime: gitStat.mtimeMs, headPath, headMtime: headStat.mtimeMs, branch });
            if (this.entries.size > 256) this.entries.delete(this.entries.keys().next().value!);
            return branch;
        } catch {
            this.entries.delete(workspace);
            return undefined;
        }
    }
}

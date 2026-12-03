import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkRowBranchCache } from "../../src/host/work-row-branch.ts";

test("work row branch cache reads HEAD in a real temporary repository", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-work-row-repo-"));
    try {
        const workspace = join(root, "workspace");
        await mkdir(workspace);
        execFileSync("git", ["init", "-q", "-b", "initial", workspace]);
        const cache = new WorkRowBranchCache();
        expect(await cache.read(workspace)).toBe("initial");
        execFileSync("git", ["-C", workspace, "symbolic-ref", "HEAD", "refs/heads/updated"]);
        await utimes(join(workspace, ".git", "HEAD"), 2_000_000_000, 2_000_000_000);
        expect(await cache.read(workspace)).toBe("updated");
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("work row branch cache reads gitdir and invalidates HEAD", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-work-row-"));
    try {
        const workspace = join(root, "workspace");
        const gitdir = join(root, "gitdir");
        await mkdir(workspace);
        await mkdir(gitdir);
        await writeFile(join(workspace, ".git"), "gitdir: ../gitdir\n");
        const head = join(gitdir, "HEAD");
        await writeFile(head, "ref: refs/heads/main\n");
        const cache = new WorkRowBranchCache();
        expect(await cache.read(workspace)).toBe("main");
        await writeFile(head, "1234567890123456789012345678901234567890\n");
        await utimes(head, 2_000_000_000, 2_000_000_000);
        expect(await cache.read(workspace)).toBe("1234567");
        expect(await cache.read(root)).toBeUndefined();
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

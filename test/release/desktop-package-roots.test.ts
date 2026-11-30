import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { desktopSandboxRoots } from "../../scripts/check-desktop-package.ts";

test("desktop sandbox denies the checkout and common checkout, not their parent", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-crow-roots-"));
    try {
        const main = join(root, "projects", "crow");
        const worktree = join(main, ".worktrees", "nest");
        const common = join(main, ".git");
        mkdirSync(worktree, { recursive: true });
        mkdirSync(common, { recursive: true });
        const mainRoots = desktopSandboxRoots(main, ".git");
        expect(mainRoots).toContain(main);
        expect(mainRoots).not.toContain(root);
        expect(mainRoots).not.toContain(join(root, "projects"));
        const worktreeRoots = desktopSandboxRoots(worktree, relative(worktree, common));
        expect(worktreeRoots).toContain(worktree);
        expect(worktreeRoots).toContain(main);
        expect(worktreeRoots).not.toContain(root);
        expect(worktreeRoots).not.toContain(join(root, "projects"));
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test.skipIf(process.platform !== "darwin" || !existsSync("/usr/bin/sandbox-exec"))(
    "desktop sandbox blocks repository files but allows unrelated projects",
    () => {
        const root = mkdtempSync(join(tmpdir(), "vera-crow-fence-"));
        try {
            const main = join(root, "projects", "crow");
            const other = join(root, "projects", "roost");
            const worktree = join(main, ".worktrees", "nest");
            mkdirSync(worktree, { recursive: true });
            mkdirSync(other, { recursive: true });
            mkdirSync(join(main, ".git"));
            writeFileSync(join(main, "secret"), "private");
            writeFileSync(join(other, "public"), "allowed");
            const roots = desktopSandboxRoots(worktree, relative(worktree, join(main, ".git")));
            const rules = roots.map((path) => `(deny file-read* file-write* (subpath ${JSON.stringify(path)}))`).join("\n");
            const profile = `(version 1)\n(allow default)\n${rules}`;
            const denied = spawnSync("/usr/bin/sandbox-exec", ["-p", profile, "/bin/cat", join(main, "secret")]);
            expect(denied.status).not.toBe(0);
            const allowed = spawnSync("/usr/bin/sandbox-exec", ["-p", profile, "/bin/cat", join(other, "public")]);
            expect(allowed.status).toBe(0);
            expect(allowed.stdout.toString()).toBe("allowed");
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    },
);

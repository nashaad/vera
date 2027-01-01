import { describe, expect, test } from "bun:test";

import type { GitFileList, GitState } from "../../../shared/git-wire.ts";
import type { DesktopBridge } from "../protocol/bridge.ts";
import { CORE_CONTAINERS } from "../registry/core.ts";
import type { SessionRow } from "../protocol/sessions.ts";
import type { Block } from "./model.ts";
import {
    changesTabFolder,
    changesTabId,
    editedPaths,
    MAX_OVERVIEW_REPOS,
    readRepoChanges,
    recordedPath,
    sentImages,
    sessionChangesTabId,
    resolveEditedPaths,
    sourcePageCount,
    subagentOverview,
    parentFolder,
    subagentSummary,
} from "./overview.ts";

const bridge = {} as DesktopBridge;

function diffBlock(path: string, key: string): Block {
    return {
        kind: "tools",
        key,
        active: false,
        calls: [{
            tool: "write",
            title: `Write ${path}`,
            args: { path },
            state: "done",
            presentation: {
                kind: "diff",
                diff: { path, patch: "", added: 1, removed: 0, scratch: false },
            },
        }],
    };
}

function gitState(folder: string, root: string | null, overrides: Partial<GitState> = {}): GitState {
    return {
        folder,
        repo: root !== null,
        root,
        branch: root === null ? null : "main",
        detached: false,
        head: root === null ? null : "0123456789abcdef",
        hasCommits: root !== null,
        branches: [],
        branchesPartial: false,
        upstream: null,
        defaultDestination: root === null ? null : "main",
        ...overrides,
    };
}

function fileList(added: number, removed: number, totalsPartial = false, noMergeBase = false): GitFileList {
    return { base: "0123456", destination: "main", files: [], total: 0, added, removed, totalsPartial, noMergeBase };
}

function row(id: string, parentId: string | undefined, status: SessionRow["status"]): SessionRow {
    return { id, name: id, workspace: "", status, live: true, chat: false, parentId };
}

describe("recorded paths", () => {
    test("resolves relative paths against the session folder and keeps absolute paths", () => {
        expect(recordedPath("/work/repo", "src/a.ts")).toBe("/work/repo/src/a.ts");
        expect(recordedPath("/work/repo/", "/work/other/b.ts")).toBe("/work/other/b.ts");
        expect(recordedPath("C:\\work\\repo", "src\\a.ts")).toBe("C:\\work\\repo\\src\\a.ts");
        expect(recordedPath(undefined, "src/a.ts")).toBe("src/a.ts");
        expect(parentFolder("/a.ts")).toBe("/");
        expect(parentFolder("C:\\a.ts")).toBe("C:\\");
    });

    test("collects one path per changed file in first-touched order", () => {
        const blocks = [diffBlock("src/a.ts", "one"), diffBlock("/work/other/b.ts", "two"), diffBlock("src/a.ts", "three")];
        expect(editedPaths(blocks, "/work/repo")).toEqual(["/work/repo/src/a.ts", "/work/other/b.ts"]);
    });

    test("dedupes after resolving against the session folder", () => {
        expect(resolveEditedPaths(["src/a.ts", "/work/repo/src/a.ts", "/work/other/c.ts"], "/work/repo"))
            .toEqual(["/work/repo/src/a.ts", "/work/other/c.ts"]);
    });
});

describe("changes tab ids", () => {
    test("round trips the repository root", () => {
        const tab = changesTabId("/work/repo");
        expect(tab).toBe("changes:/work/repo");
        expect(changesTabFolder(tab)).toBe("/work/repo");
    });

    test("ignores tabs that are not changes tabs", () => {
        expect(changesTabFolder("core.changes")).toBeUndefined();
        expect(changesTabFolder(undefined)).toBeUndefined();
    });

    test("finds the session tab and ignores repository tabs", () => {
        const tabs = [
            { id: "core.context", container: "context" },
            { id: "changes:/work/repo", container: "changes" },
            { id: "changes", container: "changes" },
        ];
        expect(sessionChangesTabId(tabs, "changes")).toBe("changes");
        expect(sessionChangesTabId(tabs.slice(0, 2), "changes")).toBeUndefined();
    });

    test("matches the production container id", () => {
        const tabs = [
            { id: CORE_CONTAINERS.context, container: CORE_CONTAINERS.context },
            { id: "changes:/work/repo", container: CORE_CONTAINERS.changes },
            { id: "changes", container: CORE_CONTAINERS.changes },
        ];
        expect(sessionChangesTabId(tabs, CORE_CONTAINERS.changes)).toBe("changes");
    });
});

describe("readRepoChanges", () => {
    test("groups folders in one repository without probing a folder twice", async () => {
        const reads: string[] = [];
        const { repos } = await readRepoChanges(
            bridge,
            "/work/repo",
            ["/work/repo/src/a.ts", "/work/repo/docs/b.ts"],
            async (_bridge, folder) => {
                reads.push(folder);
                return { ok: true as const, value: gitState(folder, "/work/repo", { branch: "feat" }) };
            },
            async () => ({ ok: true as const, value: fileList(5, 1) }),
        );
        expect(reads).toEqual(["/work/repo", "/work/repo/src", "/work/repo/docs"]);
        expect(repos).toEqual([{ root: "/work/repo", name: "repo", branch: "feat", added: 5, removed: 1, partial: false }]);
    });

    test("finds a repository nested inside the session repository", async () => {
        const { repos } = await readRepoChanges(
            bridge,
            "/work/outer",
            ["/work/outer/a.ts", "/work/outer/inner/b.ts"],
            async (_bridge, folder) => ({
                ok: true as const,
                value: gitState(folder, folder === "/work/outer/inner" ? "/work/outer/inner" : "/work/outer"),
            }),
            async (_bridge, folder) => ({
                ok: true as const,
                value: folder === "/work/outer/inner" ? fileList(3, 4) : fileList(2, 1),
            }),
        );
        expect(repos.map((repo) => ({ name: repo.name, root: repo.root, added: repo.added, removed: repo.removed }))).toEqual([
            { name: "outer", root: "/work/outer", added: 2, removed: 1 },
            { name: "inner", root: "/work/outer/inner", added: 3, removed: 4 },
        ]);
    });

    test("uses the branch comparison the Changes view shows", async () => {
        const calls: unknown[][] = [];
        await readRepoChanges(
            bridge,
            "/work/repo",
            ["/work/repo/a.ts"],
            async (_bridge, folder) => ({ ok: true as const, value: gitState(folder, "/work/repo", { defaultDestination: "trunk" }) }),
            async (...args) => {
                calls.push(args.slice(1));
                return { ok: true as const, value: fileList(3, 2, true) };
            },
        );
        expect(calls).toEqual([["/work/repo", "branch", "trunk"]]);
    });

    test("finds a repository edited outside the session folder", async () => {
        const { repos } = await readRepoChanges(
            bridge,
            "/work/notes",
            ["/work/other/a.ts"],
            async (_bridge, folder) => ({ ok: true as const, value: gitState(folder, folder === "/work/other" ? "/work/other" : null) }),
            async () => ({ ok: true as const, value: fileList(1, 0) }),
        );
        expect(repos.map((repo) => repo.name)).toEqual(["other"]);
    });

    test("skips repositories the Changes view cannot compare", async () => {
        let reads = 0;
        const { repos } = await readRepoChanges(
            bridge,
            "/work/repo",
            ["/work/repo/a.ts", "/work/fresh/b.ts"],
            async (_bridge, folder) => {
                reads += 1;
                return { ok: true as const, value: folder === "/work/repo" ? gitState(folder, "/work/repo") : gitState(folder, "/work/fresh", { hasCommits: false, defaultDestination: null }) };
            },
            async (_bridge, folder) => {
                if (folder !== "/work/repo") throw new Error("a repository without a destination must not read files");
                return { ok: true as const, value: fileList(1, 0) };
            },
        );
        expect(reads).toBe(2);
        expect(repos.map((repo) => repo.name)).toEqual(["repo"]);
    });

    test("uses a short head when the branch is detached", async () => {
        const { repos } = await readRepoChanges(
            bridge,
            "/work/repo",
            ["/work/repo/a.ts"],
            async (_bridge, folder) => ({ ok: true as const, value: gitState(folder, "/work/repo", { branch: null, detached: true }) }),
            async () => ({ ok: true as const, value: fileList(1, 1) }),
        );
        expect(repos[0]?.branch).toBe("01234567");
    });

    test("lists a repository whose diff is refused, with the reason", async () => {
        const reason = "Diff unavailable: Airlock's VM can edit this repo's git config.";
        const { repos } = await readRepoChanges(
            bridge,
            "/work/repo",
            ["/work/repo/a.ts"],
            async (_bridge, folder) => ({ ok: true as const, value: gitState(folder, "/work/repo", { branch: "feat" }) }),
            async () => ({ ok: false as const, reason }),
        );
        expect(repos).toEqual([{ root: "/work/repo", name: "repo", branch: "feat", added: 0, removed: 0, partial: false, unavailable: reason }]);
    });

    test("omits a repository whose branches have no merge base", async () => {
        const { repos } = await readRepoChanges(
            bridge,
            "/work/repo",
            ["/work/repo/a.ts"],
            async (_bridge, folder) => ({ ok: true as const, value: gitState(folder, "/work/repo") }),
            async () => ({ ok: true as const, value: fileList(0, 0, false, true) }),
        );
        expect(repos).toEqual([]);
    });

    test("bounds distinct repositories, not parent folders", async () => {
        const paths = [
            ...Array.from({ length: 30 }, (_, index) => `/work/big/src-${index}/a.ts`),
            "/work/old/z.ts",
        ];
        let reads = 0;
        const { repos, truncated } = await readRepoChanges(
            bridge,
            "/work/none",
            paths,
            async (_bridge, folder) => {
                reads += 1;
                return { ok: true as const, value: gitState(folder, folder.startsWith("/work/big") ? "/work/big" : "/work/old") };
            },
            async () => ({ ok: true as const, value: fileList(1, 0) }),
        );
        expect(reads).toBe(31);
        expect(repos.map((repo) => repo.name)).toEqual(["big", "old"]);
        expect(truncated).toBe(false);
    });

    test("bounds repository reads at the repo cap", async () => {
        const paths = Array.from({ length: MAX_OVERVIEW_REPOS + 6 }, (_, index) => `/work/repo-${index}/a.ts`);
        let reads = 0;
        const { repos, truncated } = await readRepoChanges(
            bridge,
            "/work/none",
            paths,
            async (_bridge, folder) => {
                reads += 1;
                return { ok: true as const, value: gitState(folder, folder) };
            },
            async () => ({ ok: true as const, value: fileList(1, 0) }),
        );
        expect(reads).toBe(MAX_OVERVIEW_REPOS);
        expect(repos).toHaveLength(MAX_OVERVIEW_REPOS);
        expect(truncated).toBe(true);
    });
});

describe("sent images", () => {
    test("lists attachments newest first across blocks and within one block", () => {
        const blocks: Block[] = [
            { kind: "user", key: "one", text: "", attachments: [{ id: "a", name: "a.png" }, { id: "b", name: "b.png" }] },
            { kind: "text", key: "reply", text: "done" },
            { kind: "user", key: "two", text: "", attachments: [{ id: "c", name: "c.png" }] },
        ];
        expect(sentImages(blocks).newest.map((image) => image.id)).toEqual(["c", "b", "a"]);
        expect(sentImages(blocks).total).toBe(3);
    });

    test("ignores blocks without attachments", () => {
        const blocks: Block[] = [{ kind: "user", key: "one", text: "hello" }];
        expect(sentImages(blocks)).toEqual({ total: 0, newest: [] });
    });

    test("pages by the host total", () => {
        expect(sourcePageCount(10_000)).toBe(1_250);
        expect(sourcePageCount(0)).toBe(1);
    });
});

describe("subagent overview", () => {
    test("counts running, done, failed, and stopped children apart", () => {
        const rows = [
            row("active", "parent", "working"),
            row("done-1", "parent", "completed"),
            row("done-2", "parent", "completed"),
            row("failed", "parent", "failed"),
            row("stopped", "parent", "closed"),
            row("other", "elsewhere", "completed"),
        ];
        const overview = subagentOverview(rows, "parent", { running: 1, children: ["ghost"], hasParent: true }, false);
        expect(overview.rows.map((entry) => entry.id)).toEqual(["active", "done-1", "done-2"]);
        expect(overview.active).toBe(2);
        expect(overview.done).toBe(2);
        expect(overview.failed).toBe(1);
        expect(overview.stopped).toBe(1);
        expect(overview.partial).toBe(true);
        expect(subagentSummary(overview)).toBe("2+ running · 2 done · 1 failed · 1 stopped");
    });

    test("keeps completed, failed, and stopped apart without a running part", () => {
        const rows = [row("done", "parent", "completed"), row("failed", "parent", "failed"), row("stopped", "parent", "closed")];
        const overview = subagentOverview(rows, "parent", undefined, false);
        expect(subagentSummary(overview)).toBe("1 done · 1 failed · 1 stopped");
    });

    test("shows the full done count while capping the icons", () => {
        const rows = Array.from({ length: 5 }, (_, index) => row(`done-${index}`, "parent", "completed"));
        const overview = subagentOverview(rows, "parent", undefined, false);
        expect(overview.rows).toHaveLength(3);
        expect(subagentSummary(overview)).toBe("5 done");
    });
});

describe("overview at ten times a long session", () => {
    test("scans two thousand edits and ten thousand images within a bounded time", () => {
        const blocks: Block[] = [];
        for (let index = 0; index < 2000; index += 1) {
            blocks.push(diffBlock(`src/file-${index}.ts`, `edit-${index}`));
            blocks.push({ kind: "user", key: `user-${index}`, text: "", attachments: Array.from({ length: 5 }, (_, image) => ({ id: `${index}-${image}`, name: `image-${image}.png` })) });
        }
        const started = performance.now();
        const paths = editedPaths(blocks, "/work/repo");
        const sources = sentImages(blocks);
        const elapsed = performance.now() - started;
        expect(paths).toHaveLength(200);
        expect(sources.total).toBe(10000);
        expect(elapsed).toBeLessThan(2_000);
    });

    test("reads each repository once even when two thousand paths point into it", async () => {
        const paths = Array.from({ length: 2000 }, (_, index) => `/work/repo/src/file-${index}.ts`);
        let reads = 0;
        const started = performance.now();
        const { repos } = await readRepoChanges(
            bridge,
            "/work/repo",
            paths,
            async (_bridge, folder) => {
                reads += 1;
                return { ok: true as const, value: gitState(folder, "/work/repo") };
            },
            async () => ({ ok: true as const, value: fileList(2000, 0) }),
        );
        const elapsed = performance.now() - started;
        expect(reads).toBe(2);
        expect(repos[0]?.added).toBe(2000);
        expect(elapsed).toBeLessThan(2_000);
    });
});

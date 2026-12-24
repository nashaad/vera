import { execFileSync } from "node:child_process";
import { afterEach, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { parsePermissionRules } from "../../src/config/permission-rules.ts";
import {
    BUILT_IN_PERMISSION_MODES,
    decideToolPermission,
    extractPermissionActions,
    inspectPermissions,
    isPermissionInspection,
    type PermissionOutcome,
    type PermissionPreference,
    type PermissionRule,
} from "../../src/engine/permissions.ts";
import { collectReviewerPathFacts } from "../../src/engine/reviewer-path-facts.ts";
import {
    linkedWorktreeSharedDirectory,
    otherCheckoutRoots,
    placeInWorkspace,
    workspaceScope,
} from "../../src/engine/workspace-scope.ts";
import type { HookToolCall } from "../../src/sdk/hooks.ts";
import { initBashParser } from "../../src/tools/bash-parser.ts";
import {
    addSubmodule,
    addWorktree,
    addWorktreeAt,
    git,
    removeGitRepositories,
    repository,
} from "../support/git-repositories.ts";

type Mode = "ask" | "auto" | "full_access" | "readonly";

beforeAll(async () => {
    await initBashParser();
});

afterEach(removeGitRepositories);

test("@core auto sends a write from a worktree session into the main checkout to the reviewer", () => {
    const repo = repository();
    const session = addWorktree(repo, "a");
    const sibling = addWorktree(repo, "b");
    const outside = addWorktreeAt(
        repo,
        "outside",
        join(dirname(repo), "outside-worktree"),
    );

    expect(write("auto", session, join(session, "src", "new.ts"))).toBe("allow");
    expect(write("auto", session, join(repo, "src", "new.ts"))).toBe("review");
    expect(write("auto", session, join(sibling, "src", "new.ts"))).toBe("review");
    expect(write("auto", repo, join(repo, "src", "new.ts"))).toBe("allow");
    expect(write("auto", repo, join(sibling, "src", "new.ts"))).toBe("allow");
    expect(write("auto", repo, join(outside, "src", "new.ts"))).toBe("review");
    expect(write("auto", session, join(outside, "src", "new.ts"))).toBe("review");
    expect(write("auto", session, join(repo, "src", "a.ts"), "edit")).toBe("review");
});

test("@core a write into another worktree asks under ask and is still allowed in full_access", () => {
    const repo = repository();
    const session = addWorktree(repo, "a");
    const target = join(repo, "src", "new.ts");

    expect(write("ask", session, target)).toBe("ask");
    expect(write("ask", session, join(session, "src", "new.ts"))).toBe("allow");
    expect(write("full_access", session, target)).toBe("allow");
    expect(write("readonly", session, target)).toBe("deny");
});

test("auto still sends other outside-workspace writes to the reviewer", () => {
    const repo = repository();
    const session = addWorktree(repo, "a");
    const elsewhere = join(repo, "..", "elsewhere");

    expect(write("auto", session, join(elsewhere, "new.ts"))).toBe("review");
    expect(write("ask", session, join(elsewhere, "new.ts"))).toBe("ask");
    expect(write("auto", repo, join(elsewhere, "new.ts"))).toBe("review");
});

test("@core a write into a worktree nested under the workspace is a workspace write", () => {
    const repo = repository();
    const nested = addWorktree(repo, "nested");
    const target = join(nested, "src", "new.ts");

    expect(write("auto", repo, target)).toBe("allow");
    expect(write("ask", repo, target)).toBe("allow");
    expect(write("full_access", repo, target)).toBe("allow");
    expect(write("readonly", repo, target)).toBe("deny");
    expect(write("auto", nested, target)).toBe("allow");
    expect(write("auto", nested, join(repo, "src", "a.ts"))).toBe("review");
});

test("@core a shell write into another worktree follows the same rule as a file write", () => {
    const repo = repository();
    const session = addWorktree(repo, "a");
    const sibling = addWorktree(repo, "b");
    const nested = join(repo, ".worktrees", "b");
    const outside = addWorktreeAt(
        repo,
        "outside",
        join(dirname(repo), "outside-worktree"),
    );
    const redirect = (mode: Mode, workspace: string, target: string) =>
        shell(mode, workspace, `printf x > ${target}`);

    expect(redirect("auto", session, join(repo, "out.txt"))).toBe("review");
    expect(redirect("auto", session, join(sibling, "out.txt"))).toBe("review");
    expect(redirect("auto", repo, join(nested, "out.txt"))).toBe("allow");
    expect(redirect("auto", repo, join(outside, "out.txt"))).toBe("review");
    expect(redirect("auto", session, join(session, "out.txt"))).toBe("allow");
    expect(redirect("auto", session, join(repo, "..", "elsewhere", "out.txt"))).toBe("review");
    expect(redirect("ask", session, join(repo, "out.txt"))).toBe("ask");
    expect(redirect("full_access", session, join(repo, "out.txt"))).toBe("allow");
    expect(shell("auto", session, "printf x > out.txt")).toBe("allow");
    expect(shell("auto", session, `rm ${join(repo, "src", "a.ts")}`)).toBe("review");
    expect(shell("auto", repo, `rm ${join(nested, "src", "a.ts")}`)).toBe("review");
    expect(shell("auto", repo, `rm ${join(outside, "src", "a.ts")}`)).toBe("review");
    expect(shell("auto", session, `rm ${join(repo, "..", "elsewhere", "a.ts")}`)).toBe("review");
    expect(shell("auto", session, `cat ${join(repo, "src", "a.ts")}`)).toBe("allow");
});

test("a read from another worktree is not asked about", () => {
    const repo = repository();
    const session = addWorktree(repo, "a");
    const read = decideToolPermission(
        "auto",
        toolCall("read", { path: join(repo, "src", "a.ts") }),
        session,
        [],
        { homeDirectory: repo },
    );

    expect(read.behavior).toBe("allow");
});

test("a worktree of a different repository is not another worktree of this one", () => {
    const repo = repository();
    const other = repository();
    const foreign = addWorktree(other, "foreign");

    expect(write("auto", repo, join(other, "src", "new.ts"))).toBe("review");
    expect(write("auto", repo, join(foreign, "src", "new.ts"))).toBe("review");
    expect(workspaceScope(join(foreign, "src", "a.ts"), repo)).toBe("outside_workspace");
});

test("@core workspaceScope marks a worktree nested under the workspace inside", () => {
    const repo = repository();
    const nested = addWorktree(repo, "nested");
    const outside = addWorktreeAt(
        repo,
        "outside",
        join(dirname(repo), "outside-worktree"),
    );
    const submodule = addSubmodule(repo, "vendor");
    const clone = join(repo, "clone");
    git(repo, ["init", "-q", clone]);
    const unrelated = repository();
    const foreignNested = join(repo, "foreign");
    git(unrelated, ["worktree", "add", "-q", "-b", "foreign", foreignNested]);

    expect(workspaceScope(join(nested, "src", "a.ts"), repo)).toBe("workspace");
    expect(workspaceScope(nested, repo)).toBe("workspace");
    expect(workspaceScope(join(nested, "missing", "dir", "a.ts"), repo)).toBe("workspace");
    expect(workspaceScope(join(repo, "src", "a.ts"), repo)).toBe("workspace");
    expect(workspaceScope(repo, repo)).toBe("workspace");
    expect(workspaceScope(join(submodule, "a.txt"), repo)).toBe("workspace");
    expect(workspaceScope(join(clone, "a.txt"), repo)).toBe("workspace");
    expect(workspaceScope(join(foreignNested, "a.ts"), repo)).toBe("workspace");
    expect(workspaceScope(join(nested, "src", "a.ts"), nested)).toBe("workspace");
    expect(workspaceScope(join(outside, "src", "a.ts"), repo)).toBe("outside_workspace");
    expect(workspaceScope(join(outside, "src", "a.ts"), outside)).toBe("workspace");
    expect(workspaceScope(join(repo, "src", "a.ts"), outside)).toBe("outside_workspace");
    expect(workspaceScope(join(repo, "..", "elsewhere.txt"), repo)).toBe("outside_workspace");
});

test("@core a symlink under the workspace that points to a worktree elsewhere stays outside", () => {
    const repo = repository();
    const outside = addWorktreeAt(
        repo,
        "outside",
        join(dirname(repo), "outside-worktree"),
    );
    mkdirSync(join(repo, ".worktrees"), { recursive: true });
    symlinkSync(outside, join(repo, ".worktrees", "escape"));
    const target = join(repo, ".worktrees", "escape", "src", "a.ts");

    expect(workspaceScope(target, repo)).toBe("outside_workspace");
    expect(write("auto", repo, join(dirname(target), "new.ts"))).toBe("review");
});

test("@core a path in a nested worktree through .. follows its resolved location", () => {
    const repo = repository();
    const nested = addWorktree(repo, "nested");
    const inside = `${join(nested, "src")}/../a.ts`;
    const escaped = `${join(nested, "src")}/../../../../outside/a.ts`;

    expect(workspaceScope(inside, repo)).toBe("workspace");
    expect(workspaceScope(escaped, repo)).toBe("outside_workspace");
});

test("@core otherCheckoutRoots holds every other checkout of the repository", () => {
    const repo = repository();
    const nested = addWorktree(repo, "nested");
    const outside = addWorktreeAt(
        repo,
        "outside",
        join(dirname(repo), "outside-worktree"),
    );

    expect(otherCheckoutRoots(repo)).toContain(nested);
    expect(otherCheckoutRoots(repo)).toContain(outside);
    expect(otherCheckoutRoots(nested)).toContain(repo);
    expect(otherCheckoutRoots(nested)).toContain(outside);
    expect(otherCheckoutRoots(nested)).not.toContain(nested);
});

test("@core worktree names that share a prefix are separate checkouts", () => {
    const repo = repository();
    const fix = addWorktreeAt(repo, "fix", join(repo, ".worktrees", "fix"));
    const fix2 = addWorktreeAt(repo, "fix2", join(repo, ".worktrees", "fix2"));

    expect(workspaceScope(fix2, fix)).toBe("outside_workspace");
    expect(write("auto", fix, join(fix2, "src", "new.ts"))).toBe("review");
    expect(write("auto", repo, join(fix, "src", "new.ts"))).toBe("allow");
    expect(write("auto", repo, join(fix2, "src", "new.ts"))).toBe("allow");
});

test("@core a worktree nested inside a linked worktree is inside from that worktree and above", () => {
    const repo = repository();
    const outer = addWorktree(repo, "outer");
    const inner = addWorktreeAt(repo, "inner", join(outer, "inner-wt"));
    const sibling = addWorktree(repo, "sibling");
    const target = join(inner, "src", "new.ts");

    expect(workspaceScope(inner, repo)).toBe("workspace");
    expect(workspaceScope(inner, outer)).toBe("workspace");
    expect(workspaceScope(inner, sibling)).toBe("outside_workspace");
    expect(write("auto", repo, target)).toBe("allow");
    expect(write("auto", outer, target)).toBe("allow");
    expect(write("auto", sibling, target)).toBe("review");
});

test("@core a relative path resolves against the workspace root", () => {
    const repo = repository();
    const nested = addWorktree(repo, "nested");
    addWorktreeAt(
        repo,
        "outside",
        join(dirname(repo), "outside-worktree"),
    );

    expect(placeInWorkspace(".worktrees/nested/src/a.ts", repo)).toEqual({
        scope: "workspace",
        otherWorktree: false,
        writeRoot: false,
    });
    expect(placeInWorkspace("../outside-worktree/src/a.ts", repo)).toEqual({
        scope: "outside_workspace",
        otherWorktree: true,
        writeRoot: false,
    });
    expect(placeInWorkspace("../../src/a.ts", nested).scope)
        .toBe("outside_workspace");
});

test("linkedWorktreeSharedDirectory finds the shared git folder only for a linked worktree", () => {
    const repo = repository();
    const worktree = addWorktree(repo, "a");
    const submodule = addSubmodule(repo, "vendor");

    expect(linkedWorktreeSharedDirectory(repo)).toBeUndefined();
    expect(linkedWorktreeSharedDirectory(join(repo, "src"))).toBeUndefined();
    expect(linkedWorktreeSharedDirectory(submodule)).toBeUndefined();
    expect(linkedWorktreeSharedDirectory(worktree)).toBe(join(repo, ".git"));
    expect(linkedWorktreeSharedDirectory(join(worktree, "src"))).toBe(
        join(repo, ".git"),
    );
});

test("@core a workspace subfolder keeps its own checkout inside and the others outside", () => {
    const repo = repository();
    const session = addWorktree(repo, "a");
    const folder = join(session, "src");
    const nested = addWorktreeAt(
        repo,
        "nested-sub",
        join(folder, ".worktrees", "nested-sub"),
    );
    const checkoutOnly = addWorktreeAt(
        repo,
        "checkout-only",
        join(session, ".worktrees", "checkout-only"),
    );

    expect(workspaceScope(join(folder, "a.ts"), folder)).toBe("workspace");
    expect(workspaceScope(join(session, "other.ts"), folder)).toBe("outside_workspace");
    expect(write("auto", folder, join(session, "other.ts"))).toBe("review");
    expect(write("auto", folder, join(repo, "src", "new.ts"))).toBe("review");
    expect(workspaceScope(nested, folder)).toBe("workspace");
    expect(write("auto", folder, join(nested, "src", "new.ts"))).toBe("allow");
    expect(workspaceScope(checkoutOnly, folder)).toBe("outside_workspace");
    expect(write("auto", folder, join(checkoutOnly, "src", "new.ts"))).toBe("review");
});

test("@core reviewer path facts keep a worktree nested in the workspace inside", async () => {
    const repo = repository();
    const nested = addWorktree(repo, "nested");
    const path = join(nested, "src", "a.ts");

    const facts = await collectReviewerPathFacts(
        repo,
        { id: "call_1", name: "write", input: { path } },
        [{
            action: { tool: "write", verb: "write", path, scope: "outside_workspace" },
            outcome: "ask",
            rule: "default",
        }],
    );

    expect(facts[0]?.scope).toBe("workspace");
});

test("the auto inspection carries no other-worktree ask rule", () => {
    const inspection = inspectPermissions("auto");

    expect(isPermissionInspection(inspection)).toBe(true);
    expect(inspection?.selected.rules).toEqual(
        BUILT_IN_PERMISSION_MODES.auto.rules,
    );
    for (const mode of ["ask", "auto"] as const) {
        const names = BUILT_IN_PERMISSION_MODES[mode].rules.map((rule) => rule.name);
        expect(names).not.toContain("routine.other_worktree_write");
        expect(names).not.toContain("routine.other_worktree_delete");
    }
});

test("a broad rule allow does not skip the other-worktree review in auto and ask still asks", () => {
    const repo = repository();
    const session = addWorktree(repo, "a");
    const sibling = addWorktree(repo, "b");
    const target = join(sibling, "src", "new.ts");
    const broad: readonly PermissionRule[] = [{
        name: "permission_rules.0",
        when: { verb: "write", path: join(repo, "..") },
        then: "allow",
    }];

    expect(decideWithRules("ask", session, target, broad)).toBe("ask");
    expect(decideWithRules("auto", session, target, broad)).toBe("review");

    // Always on that prompt still covers the path it named.
    const always: readonly PermissionPreference[] = [{
        id: "preference-1",
        when: { verb: "write", path: join(sibling, "src") },
        createdAt: "2026-11-14T00:00:00.000Z",
    }];
    expect(decideWithRules("auto", session, target, broad, always)).toBe("allow");
    expect(decideWithRules("ask", session, target, broad, always)).toBe("allow");
});

test("a rule allow does not skip the other-worktree review in auto and ask still asks", () => {
    const repo = repository();
    const session = addWorktree(repo, "a");
    const sibling = addWorktree(repo, "b");
    const target = join(sibling, "src", "new.ts");
    const exact: readonly PermissionRule[] = [{
        name: "permission_rules.0",
        when: { verb: "write", path: target },
        then: "allow",
    }];

    expect(write("auto", session, target)).toBe("review");
    expect(decideWithRules("ask", session, target, exact)).toBe("ask");
    expect(decideWithRules("auto", session, target, exact)).toBe("review");

    // Always on that prompt still covers the path it named.
    const always: readonly PermissionPreference[] = [{
        id: "preference-1",
        when: { verb: "write", path: target },
        createdAt: "2026-11-14T00:00:00.000Z",
    }];
    expect(decideWithRules("auto", session, target, exact, always)).toBe("allow");
});

test("@core a declared write root lifts a file-tool write from review and ask but never a shell write", () => {
    const repo = repository();
    const session = addWorktree(repo, "a");
    const root = join(dirname(repo), "shared-root");
    mkdirSync(root);
    const target = join(root, "notes.txt");

    expect(write("auto", session, target)).toBe("review");
    expect(write("auto", session, target, "write", [root])).toBe("allow");
    expect(write("ask", session, target)).toBe("ask");
    expect(write("ask", session, target, "write", [root])).toBe("allow");
    expect(write("readonly", session, target, "write", [root])).toBe("deny");
    expect(write("auto", session, target, "edit", [root])).toBe("allow");
    expect(write("auto", session, join(root, "other.txt"), "write", [root]))
        .toBe("allow");
    expect(write("auto", session, join(root, "..", "outside.txt"), "write", [root]))
        .toBe("review");

    expect(shell("auto", session, `printf x > ${target}`)).toBe("review");
    expect(shellWithRoots("auto", session, `printf x > ${target}`, [root]))
        .toBe("review");
    expect(shellWithRoots("ask", session, `printf x > ${target}`, [root]))
        .toBe("ask");
});

test("@core explicit deny and ask rules win over a write root", () => {
    const repo = repository();
    const session = addWorktree(repo, "a");
    const root = join(dirname(repo), "shared-root");
    mkdirSync(root);
    const target = join(root, "notes.txt");
    const deny: readonly PermissionRule[] = [{
        name: "permission_rules.0",
        when: { verb: "write", path: target },
        then: "deny",
    }];
    const ask: readonly PermissionRule[] = [{
        name: "permission_rules.1",
        when: { verb: "write", path: target },
        then: "ask",
    }];

    expect(decideWithRules("auto", session, target, [], [], [root]))
        .toBe("allow");
    expect(decideWithRules("auto", session, target, deny, [], [root]))
        .toBe("deny");
    expect(decideWithRules("auto", session, target, ask, [], [root]))
        .toBe("ask");
    expect(decideWithRules("ask", session, target, deny, [], [root]))
        .toBe("deny");
});

test("a write root inside another worktree goes to review in auto and still asks in ask", () => {
    const repo = repository();
    const session = addWorktree(repo, "a");
    const sibling = addWorktree(repo, "b");
    const target = join(sibling, "src", "new.ts");

    expect(write("auto", session, target, "write", [sibling])).toBe("review");
    expect(write("ask", session, target, "write", [sibling])).toBe("ask");
});

test("a symlink under a write root does not borrow its authority", () => {
    const repo = repository();
    const session = addWorktree(repo, "a");
    const root = join(dirname(repo), "shared-root");
    const outside = join(dirname(repo), "outside-root");
    mkdirSync(root);
    mkdirSync(outside);
    symlinkSync(outside, join(root, "escape"));

    expect(write("auto", session, join(root, "escape", "new.ts"), "write", [root]))
        .toBe("review");
});

test("reviewer path facts mark a rooted write as authorized_root", async () => {
    const repo = repository();
    const session = addWorktree(repo, "a");
    const root = join(dirname(repo), "shared-root");
    mkdirSync(root);
    const path = join(root, "notes.txt");
    const call = { id: "call_1", name: "write", input: { path, content: "x" } };
    const actions = extractPermissionActions({
        toolCall: call,
        workspace: session,
        homeDirectory: session,
        writeRoots: [root],
    });
    const facts = await collectReviewerPathFacts(
        session,
        call,
        actions.map((action) => ({
            action,
            outcome: "allow" as const,
            rule: "routine.write_root_write",
        })),
    );
    const plainFacts = await collectReviewerPathFacts(
        session,
        call,
        extractPermissionActions({
            toolCall: call,
            workspace: session,
            homeDirectory: session,
        }).map((action) => ({
            action,
            outcome: "review" as const,
            rule: "auto.default",
        })),
    );

    expect(facts[0]?.scope).toBe("authorized_root");
    expect(plainFacts[0]?.scope).toBe("outside_workspace");
});

test("the ask and auto inspections list the write-root rule", () => {
    for (const mode of ["ask", "auto"] as const) {
        const inspection = inspectPermissions(mode);
        expect(isPermissionInspection(inspection)).toBe(true);
        expect(inspection?.selected.rules).toContainEqual({
            name: "routine.write_root_write",
            when: { verb: "write", writeRoot: true },
            then: "allow",
        });
    }
});

const readOutsideAsks = parsePermissionRules([
    { when: { verb: "read", path_scope: "outside_workspace" }, then: "ask" },
])!;

test("@core a read root counts as inside the workspace for reads, under a rule that asks about outside reads", () => {
    const repo = repository();
    const session = addWorktree(repo, "a");
    const root = join(dirname(repo), "reference-root");
    const elsewhere = join(dirname(repo), "elsewhere");
    mkdirSync(root);
    mkdirSync(elsewhere);
    const mode: Mode = "auto";

    expect(read(mode, session, join(session, "src", "a.ts"), readOutsideAsks, [root]))
        .toBe("allow");
    expect(read(mode, session, join(root, "doc.md"), readOutsideAsks, [root]))
        .toBe("allow");
    expect(read(mode, session, join(root, "deep", "doc.md"), readOutsideAsks, [root]))
        .toBe("allow");
    expect(read(mode, session, join(elsewhere, "doc.md"), readOutsideAsks, [root]))
        .toBe("ask");
    expect(read(mode, session, join(root, "..", "elsewhere", "doc.md"), readOutsideAsks, [root]))
        .toBe("ask");
    expect(read(mode, session, join(root, "doc.md"), readOutsideAsks))
        .toBe("ask");
});

test("@core an explicit deny rule that names a file under a read root still denies the read", () => {
    const repo = repository();
    const session = addWorktree(repo, "a");
    const root = join(dirname(repo), "reference-root");
    mkdirSync(root);
    const secret = join(root, "secret.txt");
    const rules = [
        ...readOutsideAsks,
        ...parsePermissionRules([{ when: { verb: "read", path: secret }, then: "deny" }])!,
    ];

    expect(read("auto", session, secret, rules, [root])).toBe("deny");
    expect(read("ask", session, secret, rules, [root])).toBe("deny");
    expect(read("auto", session, join(root, "other.txt"), rules, [root])).toBe("allow");
});

test("a read root gives a write no authority", () => {
    const repo = repository();
    const session = addWorktree(repo, "a");
    const root = join(dirname(repo), "reference-root");
    mkdirSync(root);
    const target = join(root, "notes.txt");

    for (const mode of ["auto", "ask", "readonly"] as const) {
        expect(writeWithReadRoots(mode, session, target, "write", [root]))
            .toBe(write(mode, session, target));
        expect(writeWithReadRoots(mode, session, target, "edit", [root]))
            .toBe(write(mode, session, target, "edit"));
    }
    expect(writeWithReadRoots("auto", session, target, "write", [root])).toBe("review");
    expect(writeWithReadRoots("ask", session, target, "write", [root])).toBe("ask");
    expect(shellWithReadRoots("auto", session, `printf x > ${target}`, [root]))
        .toBe("review");
});

test("a write root gives a read no outside-workspace exemption", () => {
    const repo = repository();
    const session = addWorktree(repo, "a");
    const root = join(dirname(repo), "shared-root");
    mkdirSync(root);

    expect(read("auto", session, join(root, "doc.md"), readOutsideAsks)).toBe("ask");
    expect(decideToolPermission(
        "auto",
        toolCall("read", { path: join(root, "doc.md") }),
        session,
        [],
        { homeDirectory: session, permissionRules: readOutsideAsks, writeRoots: [root] },
    ).behavior).toBe("ask");
});

test("a read root inside another worktree counts as inside, a read already did", () => {
    const repo = repository();
    const session = addWorktree(repo, "a");
    const sibling = addWorktree(repo, "b");
    const target = join(sibling, "src", "doc.ts");

    expect(read("auto", session, target, readOutsideAsks, [sibling])).toBe("allow");
    expect(read("auto", session, target, readOutsideAsks)).toBe("ask");
});

test("a symlink under a read root does not borrow its authority", () => {
    const repo = repository();
    const session = addWorktree(repo, "a");
    const root = join(dirname(repo), "reference-root");
    const outside = join(dirname(repo), "outside-root");
    mkdirSync(root);
    mkdirSync(outside);
    symlinkSync(outside, join(root, "escape"));

    expect(read("auto", session, join(root, "escape", "doc.md"), readOutsideAsks, [root]))
        .toBe("ask");
    expect(read("auto", session, join(root, "real.md"), readOutsideAsks, [root]))
        .toBe("allow");
});

test("a shell read of a path under a read root keeps the decision it had without the root", () => {
    const repo = repository();
    const session = addWorktree(repo, "a");
    const root = join(dirname(repo), "reference-root");
    mkdirSync(root);
    const command = `cat ${join(root, "doc.md")}`;

    expect(shellWithReadRoots("auto", session, command, [root]))
        .toBe(shell("auto", session, command));
    expect(shellWithReadRoots("ask", session, command, [root]))
        .toBe(shell("ask", session, command));
});

test("reviewer path facts for a read under a read root are unchanged", async () => {
    const repo = repository();
    const session = addWorktree(repo, "a");
    const root = join(dirname(repo), "reference-root");
    mkdirSync(root);
    const call = { id: "call_1", name: "read", input: { path: join(root, "doc.md") } };
    const facts = await collectReviewerPathFacts(
        session,
        call,
        extractPermissionActions({
            toolCall: call,
            workspace: session,
            homeDirectory: session,
            readRoots: [root],
        }).map((action) => ({
            action,
            outcome: "allow" as const,
            rule: "routine.read",
        })),
    );

    expect(facts[0]?.scope).toBe("outside_workspace");
});

function read(
    mode: Mode,
    workspace: string,
    path: string,
    rules: readonly PermissionRule[],
    readRoots: readonly string[] = [],
): PermissionOutcome {
    return decideToolPermission(
        mode,
        toolCall("read", { path }),
        workspace,
        [],
        {
            homeDirectory: workspace,
            permissionRules: rules,
            ...(readRoots.length === 0 ? {} : { readRoots }),
        },
    ).behavior;
}

function writeWithReadRoots(
    mode: Mode,
    workspace: string,
    path: string,
    tool: "write" | "edit",
    readRoots: readonly string[],
): PermissionOutcome {
    const input: HookToolCall["input"] = tool === "write"
        ? { path, content: "x" }
        : { path, old_string: "a", new_string: "b" };
    return decideToolPermission(
        mode,
        toolCall(tool, input),
        workspace,
        [],
        { homeDirectory: workspace, readRoots },
    ).behavior;
}

function shellWithReadRoots(
    mode: Mode,
    workspace: string,
    command: string,
    readRoots: readonly string[],
): PermissionOutcome {
    return decideToolPermission(
        mode,
        toolCall("bash", { command }),
        workspace,
        [],
        { homeDirectory: workspace, readRoots },
    ).behavior;
}

function decideWithRules(
    mode: Mode,
    workspace: string,
    path: string,
    rules: readonly PermissionRule[],
    preferences: readonly PermissionPreference[] = [],
    writeRoots: readonly string[] = [],
): PermissionOutcome {
    return decideToolPermission(
        mode,
        toolCall("write", { path, content: "x" }),
        workspace,
        [],
        {
            homeDirectory: workspace,
            permissionRules: rules,
            permissionPreferences: preferences,
            ...(writeRoots.length === 0 ? {} : { writeRoots }),
        },
    ).behavior;
}

function write(
    mode: Mode,
    workspace: string,
    path: string,
    tool: "write" | "edit" = "write",
    writeRoots: readonly string[] = [],
): PermissionOutcome {
    const input: HookToolCall["input"] = tool === "write"
        ? { path, content: "x" }
        : { path, old_string: "a", new_string: "b" };
    return decideToolPermission(
        mode,
        toolCall(tool, input),
        workspace,
        [],
        {
            homeDirectory: workspace,
            ...(writeRoots.length === 0 ? {} : { writeRoots }),
        },
    ).behavior;
}

function shellWithRoots(
    mode: Mode,
    workspace: string,
    command: string,
    writeRoots: readonly string[],
): PermissionOutcome {
    return decideToolPermission(
        mode,
        toolCall("bash", { command }),
        workspace,
        [],
        { homeDirectory: workspace, writeRoots },
    ).behavior;
}

function shell(mode: Mode, workspace: string, command: string): PermissionOutcome {
    return decideToolPermission(
        mode,
        toolCall("bash", { command }),
        workspace,
        [],
        { homeDirectory: workspace },
    ).behavior;
}

function toolCall(name: string, input: HookToolCall["input"]): HookToolCall {
    return { id: "call_1", name, input };
}

test("@core a repo whose git files are pipes does not hold up a permission check", () => {
    if (process.platform === "win32") return;
    const root = mkdtempSync(join(tmpdir(), "vera-git-pipe-"));
    try {
        const gitDirectory = join(root, "locker");
        const ship = join(root, "ship");
        mkdirSync(gitDirectory);
        mkdirSync(ship);
        writeFileSync(join(ship, ".git"), `gitdir: ${gitDirectory}\n`);
        execFileSync("mkfifo", [join(gitDirectory, "commondir")]);
        const module = join(import.meta.dir, "../../src/engine/workspace-scope.ts");
        const script = `import { linkedWorktreeSharedDirectory } from ${JSON.stringify(module)};`
            + `console.log(String(linkedWorktreeSharedDirectory(${JSON.stringify(ship)})));`;
        const output = execFileSync(process.execPath, ["-e", script], {
            encoding: "utf8",
            timeout: 8_000,
        });
        expect(output.trim()).toBe("undefined");
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
}, 10_000);

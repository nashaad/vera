import { DIFF_UNAVAILABLE_PREFIX, type GitState } from "../../../shared/git-wire.ts";
import { isAbsolutePath } from "../platform-paths.ts";
import type { DesktopBridge } from "../protocol/bridge.ts";
import { collectChanges } from "./changes.ts";
import { readGitFiles, readGitState } from "./gitChanges.ts";
import type { BackgroundAgents, Block, SentImage } from "./model.ts";
import type { SessionRow } from "../protocol/sessions.ts";
import { splitChildren, unlistedChildTitles } from "./subagents.ts";
import { uiPlatform } from "./windows-paths.ts";

export const MAX_OVERVIEW_CHANGE_ROWS = 4;
export const MAX_OVERVIEW_SOURCE_ROWS = 3;
export const OVERVIEW_SOURCE_PAGE = 8;
export const MAX_OVERVIEW_REPOS = 24;
// A repo may span many parent folders; this bounds the git reads that find its root.
export const MAX_OVERVIEW_REPO_READS = 96;

export const CHANGES_TAB_PREFIX = "changes:";

export function changesTabId(root: string): string {
    return `${CHANGES_TAB_PREFIX}${root}`;
}

export function changesTabFolder(tab: string | undefined): string | undefined {
    return tab?.startsWith(CHANGES_TAB_PREFIX) === true ? tab.slice(CHANGES_TAB_PREFIX.length) : undefined;
}

function containerId(container: string | { readonly id: string }): string {
    return typeof container === "string" ? container : container.id;
}

// The session Changes tab has no repository suffix; any other Changes tab is derived.
export function sessionChangesTabId(tabs: readonly { readonly id: string; readonly container: string | { readonly id: string } }[], container: string): string | undefined {
    return tabs.find((tab) => containerId(tab.container) === container && changesTabFolder(tab.id) === undefined)?.id;
}

export interface RepoChanges {
    readonly root: string;
    readonly name: string;
    readonly branch: string;
    readonly added: number;
    readonly removed: number;
    readonly partial: boolean;
    // Why there are no counts. The totals mean nothing when this is set.
    readonly unavailable?: string;
}

interface RepoGroup {
    readonly state: GitState;
    readonly order: number;
}

type ReadState = (bridge: DesktopBridge, folder: string) => Promise<{ readonly ok: true; readonly value: GitState } | { readonly ok: false; readonly reason: string }>;
type ReadFiles = typeof readGitFiles;

export function parentFolder(path: string): string {
    const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
    if (cut < 0) return path;
    if (cut === 0) return path.slice(0, 1);
    if (cut === 2 && /^[A-Za-z]:[\\/]/.test(path)) return path.slice(0, 3);
    return path.slice(0, cut);
}

export function repoName(root: string): string {
    const parts = root.split(/[\\/]/).filter((part) => part.length > 0);
    return parts[parts.length - 1] ?? root;
}

// Recorded diffs carry the path the tool call used, which can be relative to the session folder.
export function recordedPath(folder: string | undefined, path: string): string {
    if (folder === undefined || folder === "" || isAbsolutePath(path)) return path;
    const separator = folder.includes("\\") && !folder.includes("/") ? "\\" : "/";
    return `${folder.replace(/[\\/]+$/, "")}${separator}${path.replace(/^[\\/]+/, "")}`;
}

export function editedPaths(blocks: readonly Block[], folder: string | undefined): string[] {
    return collectChanges(blocks).map((change) => recordedPath(folder, change.path));
}

export function resolveEditedPaths(recorded: readonly string[], folder: string | undefined): string[] {
    const paths = new Set<string>();
    for (const path of recorded) paths.add(recordedPath(folder, path));
    return [...paths];
}

function comparable(path: string): string {
    const slashed = path.replaceAll("\\", "/").replace(/\/+$/, "");
    return uiPlatform() === "win32" ? slashed.toLowerCase() : slashed;
}

function underRoot(folder: string, roots: Iterable<string>): boolean {
    const target = comparable(folder);
    for (const root of roots) {
        const base = comparable(root);
        if (target === base || target.startsWith(`${base}/`)) return true;
    }
    return false;
}

function branchLabel(state: GitState): string {
    if (state.branch !== null) return state.branch;
    if (state.head !== null) return state.head.slice(0, 8);
    return "detached";
}

export interface RepoChangesResult {
    readonly repos: readonly RepoChanges[];
    // Some edited paths were not probed because a cap was reached; more repos may exist.
    readonly truncated: boolean;
}

export async function readRepoChanges(
    bridge: DesktopBridge,
    sessionFolder: string | undefined,
    paths: readonly string[],
    readState: ReadState = readGitState,
    readFiles: ReadFiles = readGitFiles,
): Promise<RepoChangesResult> {
    const folders: string[] = [];
    const seen = new Set<string>();
    const consider = (folder: string | undefined): void => {
        if (folder === undefined || folder === "") return;
        const key = comparable(folder);
        if (seen.has(key)) return;
        seen.add(key);
        folders.push(folder);
    };
    if (sessionFolder !== undefined && paths.some((path) => underRoot(path, [sessionFolder]))) consider(sessionFolder);
    for (const path of paths) consider(parentFolder(path));
    const groups = new Map<string, RepoGroup>();
    let reads = 0;
    let truncated = false;
    for (const folder of folders) {
        // The cap counts distinct roots, so many folders in one repo cannot hide another repo.
        if (groups.size >= MAX_OVERVIEW_REPOS || reads >= MAX_OVERVIEW_REPO_READS) {
            truncated = true;
            break;
        }
        reads += 1;
        const read = await readState(bridge, folder);
        if (!read.ok || !read.value.repo || read.value.root === null) continue;
        if (!groups.has(read.value.root)) groups.set(read.value.root, { state: read.value, order: groups.size });
    }
    const repos = await Promise.all([...groups.entries()].map(async ([root, group]) => {
        if (!group.state.hasCommits || group.state.defaultDestination === null) return undefined;
        const files = await readFiles(bridge, root, "branch", group.state.defaultDestination);
        const listed = { root, name: repoName(root), branch: branchLabel(group.state), order: group.order };
        if (!files.ok && files.reason.startsWith(DIFF_UNAVAILABLE_PREFIX)) {
            return { ...listed, added: 0, removed: 0, partial: false, unavailable: files.reason };
        }
        if (!files.ok || files.value.noMergeBase) return undefined;
        return {
            ...listed,
            added: files.value.added,
            removed: files.value.removed,
            partial: files.value.totalsPartial,
        };
    }));
    const ordered = repos
        .filter((repo): repo is RepoChanges & { readonly order: number } => repo !== undefined)
        .sort((left, right) => left.order - right.order)
        .map(({ order: _order, ...repo }) => repo);
    return { repos: ordered, truncated };
}

export interface OverviewSources {
    readonly total: number;
    readonly newest: readonly SentImage[];
}

export function sentImages(blocks: readonly Block[]): OverviewSources {
    const newest: SentImage[] = [];
    for (let index = blocks.length - 1; index >= 0; index -= 1) {
        const block = blocks[index];
        if (block?.kind !== "user" || block.attachments === undefined) continue;
        for (let attachment = block.attachments.length - 1; attachment >= 0; attachment -= 1) {
            const image = block.attachments[attachment];
            if (image !== undefined) newest.push(image);
        }
    }
    return { total: newest.length, newest };
}

export function sourcePageCount(total: number): number {
    return Math.max(1, Math.ceil(total / OVERVIEW_SOURCE_PAGE));
}

export interface SubagentOverview {
    readonly rows: readonly SessionRow[];
    readonly active: number;
    readonly done: number;
    readonly failed: number;
    readonly stopped: number;
    readonly partial: boolean;
}

export function subagentOverview(rows: readonly SessionRow[], agentId: string, background: BackgroundAgents | undefined, rowsStale: boolean): SubagentOverview {
    const children = splitChildren(rows, agentId);
    const unlisted = unlistedChildTitles(background, rows);
    const failed = children.done.filter((row) => row.status === "failed").length;
    const stopped = children.done.filter((row) => row.status === "closed").length;
    return {
        rows: [...children.active, ...children.done].slice(0, 3),
        active: children.active.length + unlisted.length,
        done: children.done.length - failed - stopped,
        failed,
        stopped,
        partial: rowsStale || unlisted.length > 0,
    };
}

export function subagentSummary(overview: SubagentOverview): string | undefined {
    const parts: string[] = [];
    if (overview.active > 0) parts.push(`${overview.active}${overview.partial ? "+" : ""} running`);
    if (overview.done > 0) parts.push(`${overview.done} done`);
    if (overview.failed > 0) parts.push(`${overview.failed} failed`);
    if (overview.stopped > 0) parts.push(`${overview.stopped} stopped`);
    return parts.length === 0 ? undefined : parts.join(" · ");
}

import { sessionRootIds } from "../../../../src/session-roots.ts";

import { CHATS_TITLE, folderName } from "../protocol/sessionGroups.ts";
import type { WorkGrouping } from "../protocol/sidebarSettings.ts";
import { relativeTime, type SessionRow, type SessionStatus } from "../protocol/sessions.ts";
import type { FinishedEntry } from "../state/finished.ts";

export type WorkState = "needs-you" | "running" | "finished";

export interface WorkRowView {
    readonly id: string;
    readonly name: string;
    readonly workspace: string;
    readonly chat: boolean;
    readonly parentId?: string;
    readonly status: SessionStatus;
    readonly state: WorkState;
    readonly detail: string;
    readonly depth: number;
    readonly continuationDepths: readonly number[];
    readonly hasNextSibling: boolean;
}

export interface WorkBucket {
    readonly id: string;
    readonly title: string;
    readonly note: string;
    readonly warn: boolean;
    readonly workspace?: string;
    readonly rows: readonly WorkRowView[];
}

export function runningDetail(startedAt: number | undefined, now: number): string {
    const age = relativeTime(startedAt, now);
    if (age === "") return "Running";
    return age === "now" ? "Running · just now" : `Running · ${age}`;
}

export function waitingDetail(startedAt: number | undefined, now: number): string {
    const age = relativeTime(startedAt, now);
    if (age === "") return "Waiting on you";
    return age === "now" ? "Waiting on you · just now" : `Waiting on you · ${age}`;
}

export function finishedDetail(finishedAt: number, now: number): string {
    const age = relativeTime(finishedAt, now);
    return age === "now" ? "Finished just now" : `Finished ${age} ago`;
}

function activeRow(row: SessionRow): WorkRowView {
    const state = row.status === "waiting" ? "needs-you" : "running";
    return {
        id: row.id,
        name: row.name,
        workspace: row.workspace,
        chat: row.chat,
        ...(row.parentId === undefined ? {} : { parentId: row.parentId }),
        status: row.status,
        state,
        detail: state === "needs-you" ? "Waiting on you" : "Running",
        depth: 0,
        continuationDepths: [],
        hasNextSibling: false,
    };
}

const PRIORITY: Readonly<Record<WorkState, number>> = { "needs-you": 0, running: 1, finished: 2 };

interface Family {
    readonly root: WorkRowView;
    readonly state: WorkState;
    readonly rows: readonly WorkRowView[];
}

function workFamilies(rows: readonly WorkRowView[]): readonly Family[] {
    const roots = sessionRootIds(rows, (row) => row.parentId);
    const children = new Map<string, WorkRowView[]>();
    const members = new Map<string, WorkRowView[]>();
    for (const row of rows) {
        const root = roots.get(row.id) ?? row.id;
        const family = members.get(root);
        if (family === undefined) members.set(root, [row]);
        else family.push(row);
        if (root !== row.id && row.parentId !== undefined) {
            const siblings = children.get(row.parentId);
            if (siblings === undefined) children.set(row.parentId, [row]);
            else siblings.push(row);
        }
    }
    const families: Family[] = [];
    for (const root of rows) {
        if (roots.get(root.id) !== root.id) continue;
        const family = members.get(root.id) ?? [root];
        const state = family.reduce((most, row) => PRIORITY[row.state] < PRIORITY[most] ? row.state : most, root.state);
        const nested: WorkRowView[] = [];
        const pending: WorkRowView[] = [root];
        while (pending.length > 0) {
            const current = pending.pop();
            if (current === undefined) break;
            nested.push(current);
            const descendants = children.get(current.id) ?? [];
            const continuationDepths = current.hasNextSibling
                ? [...current.continuationDepths, current.depth] : current.continuationDepths;
            for (let index = descendants.length - 1; index >= 0; index -= 1) {
                const child = descendants[index];
                if (child !== undefined) pending.push({
                    ...child,
                    depth: current.depth + 1,
                    continuationDepths,
                    hasNextSibling: index < descendants.length - 1,
                });
            }
        }
        families.push({ root, state, rows: nested });
    }
    return families.sort((left, right) => PRIORITY[left.state] - PRIORITY[right.state]);
}

export function workBuckets(
    rows: readonly SessionRow[],
    finished: readonly FinishedEntry[],
    now: number,
    grouping: WorkGrouping = "state",
): readonly WorkBucket[] {
    const active = rows.filter((row) => row.status === "waiting" || row.status === "working").map(activeRow);
    const claimed = new Set(active.map((row) => row.id));
    const settled = finished.filter((entry) => !claimed.has(entry.agentId)).map((entry): WorkRowView => ({
        id: entry.agentId,
        name: entry.name,
        workspace: entry.workspace,
        chat: entry.chat,
        ...(entry.parentId === undefined ? {} : { parentId: entry.parentId }),
        status: entry.status,
        state: "finished",
        detail: finishedDetail(entry.finishedAt, now),
        depth: 0,
        continuationDepths: [],
        hasNextSibling: false,
    }));
    const families = workFamilies([...active, ...settled]);
    const buckets: WorkBucket[] = [];
    if (grouping === "state") {
        const sections: ReadonlyArray<Omit<WorkBucket, "rows"> & { readonly id: WorkState }> = [
            { id: "needs-you", title: "Needs you", note: "Stopped at an approval or a question.", warn: true },
            { id: "running", title: "Running", note: "Working now. Nothing to do but let them finish.", warn: false },
            { id: "finished", title: "Finished since you last looked", note: "Settled in the last hour while this window was open, and not opened since.", warn: false },
        ];
        for (const section of sections) {
            const sectionRows = families.filter((family) => family.state === section.id).flatMap((family) => family.rows);
            if (sectionRows.length > 0) buckets.push({ ...section, rows: sectionRows });
        }
        return buckets;
    }
    const folders = new Map<string, { readonly title: string; readonly workspace?: string; readonly rows: WorkRowView[] }>();
    for (const family of families) {
        const key = family.root.chat ? "chats" : `folder:${family.root.workspace}`;
        let folder = folders.get(key);
        if (folder === undefined) {
            folder = family.root.chat
                ? { title: CHATS_TITLE, rows: [] }
                : { title: folderName(family.root.workspace), workspace: family.root.workspace, rows: [] };
            folders.set(key, folder);
        }
        folder.rows.push(...family.rows);
    }
    for (const [id, folder] of folders) {
        buckets.push({ id, title: folder.title, note: "", warn: false, workspace: folder.workspace, rows: folder.rows });
    }
    return buckets;
}

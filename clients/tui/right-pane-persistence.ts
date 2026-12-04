import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, opendirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";

import { veraMachineDirectoryIn, veraProfileDirectory } from "../../src/profile-paths.ts";
import { readRegularFileTextSync } from "../../src/store/regular-file.ts";
import { MAX_RIGHT_PANE_TABS, type TuiRightPaneState } from "./right-pane-state.ts";
import { INCLUDED_SIDEBAR_CHAT, isIncludedSidebarChat } from "../../src/extensions/included-sidebar-chat.ts";

interface TuiPersistedRightPaneChat {
    readonly kind: "chat";
    readonly agentId: string;
    readonly owner: string;
    readonly mention?: string;
    readonly statusLabel?: string;
    readonly attachmentLifetime?: "ephemeral";
}

interface TuiPersistedRightPaneDocument {
    readonly kind: "document" | "image";
    readonly path: string;
}

export type TuiPersistedRightPaneTab = TuiPersistedRightPaneChat | TuiPersistedRightPaneDocument;

export interface TuiPersistedRightPaneLayout {
    readonly tabs: readonly TuiPersistedRightPaneTab[];
    readonly selectedId?: string;
}

const MAX_STRING_BYTES = 4096;
const MAX_LAYOUT_BYTES = 256 * 1024;

export function persistedRightPaneTabId(tab: TuiPersistedRightPaneTab): string {
    return tab.kind === "chat" ? `chat:${tab.agentId}` : `${tab.kind}:${tab.path}`;
}

function stringValue(value: unknown): value is string {
    return typeof value === "string" && value.length > 0
        && !value.includes("\0") && Buffer.byteLength(value, "utf8") <= MAX_STRING_BYTES;
}

function record(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function onlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
    return Object.keys(value).every((key) => keys.includes(key));
}

function validateLayout(value: unknown): TuiPersistedRightPaneLayout {
    if (!record(value) || !onlyKeys(value, ["tabs", "selectedId"])
        || !Array.isArray(value.tabs) || value.tabs.length > MAX_RIGHT_PANE_TABS) {
        throw new Error("Invalid right pane layout");
    }
    const ids = new Set<string>();
    for (const tab of value.tabs) {
        if (!record(tab)) throw new Error("Invalid right pane tab");
        if (tab.kind === "chat") {
            if (!onlyKeys(tab, ["kind", "agentId", "owner", "mention", "statusLabel", "attachmentLifetime"])
                || !stringValue(tab.agentId) || !stringValue(tab.owner)
                || (tab.mention !== undefined && !stringValue(tab.mention))
                || (tab.statusLabel !== undefined && !stringValue(tab.statusLabel))
                || (tab.attachmentLifetime !== undefined && tab.attachmentLifetime !== "ephemeral")) {
                throw new Error("Invalid right pane chat");
            }
        } else if (tab.kind === "document" || tab.kind === "image") {
            if (!onlyKeys(tab, ["kind", "path"]) || !stringValue(tab.path) || !isAbsolute(tab.path)) {
                throw new Error("Invalid right pane document");
            }
        } else {
            throw new Error("Invalid right pane tab kind");
        }
        const id = persistedRightPaneTabId(tab as unknown as TuiPersistedRightPaneTab);
        if (ids.has(id)) throw new Error("Duplicate right pane tab");
        ids.add(id);
    }
    if (value.selectedId !== undefined
        && (typeof value.selectedId !== "string" || !ids.has(value.selectedId))) {
        throw new Error("Invalid right pane selection");
    }
    return value as unknown as TuiPersistedRightPaneLayout;
}

export function snapshotTuiRightPane(state: TuiRightPaneState): TuiPersistedRightPaneLayout {
    const tabs: TuiPersistedRightPaneTab[] = [];
    for (const tab of state.tabs) {
        if (tab.kind === "chat") {
            tabs.push({
                kind: "chat",
                agentId: tab.agentId,
                owner: tab.owner,
                ...(tab.mention === undefined ? {} : { mention: tab.mention }),
                ...(tab.statusLabel === undefined ? {} : { statusLabel: tab.statusLabel }),
                ...(tab.attachmentLifetime === "ephemeral" ? { attachmentLifetime: "ephemeral" as const } : {}),
            });
        } else {
            tabs.push({ kind: tab.kind, path: tab.path });
        }
    }
    const selectedId = tabs.some((tab) => persistedRightPaneTabId(tab) === state.selectedId)
        ? state.selectedId
        : tabs.length === 0 ? undefined : persistedRightPaneTabId(tabs[tabs.length - 1]!);
    return { tabs, ...(selectedId === undefined ? {} : { selectedId }) };
}

export function restoreTuiRightPaneState(state: TuiRightPaneState, layout: TuiPersistedRightPaneLayout): void {
    validateLayout(layout);
    for (const tab of layout.tabs) {
        if (tab.kind === "chat") {
            const metadata = {
                owner: tab.owner,
                attachmentLifetime: tab.attachmentLifetime ?? "durable" as const,
                mention: tab.mention,
                statusLabel: tab.statusLabel,
            };
            state.openChat(tab.agentId, isIncludedSidebarChat(metadata) ? INCLUDED_SIDEBAR_CHAT.emptyTitle : tab.statusLabel ?? tab.mention ?? tab.agentId, metadata);
        } else if (tab.kind === "document") {
            state.openDocument(tab.path);
        } else {
            state.openImage(tab.path);
        }
    }
    if (layout.selectedId !== undefined) state.select(layout.selectedId);
}

function layoutPath(mainAgentId: string, directory: string): string {
    if (!stringValue(mainAgentId)) throw new Error("Invalid main agent ID");
    const hash = createHash("sha256").update(mainAgentId, "utf8").digest("hex");
    return join(directory, "tui", "right-pane", `${hash}.json`);
}

export function loadTuiRightPaneLayout(
    mainAgentId: string,
    directory = veraProfileDirectory(),
): TuiPersistedRightPaneLayout | undefined {
    const machine = veraMachineDirectoryIn(directory);
    const relative = layoutPath(mainAgentId, "");
    const current = readLayout(join(machine, relative)) ?? readLayout(join(directory, relative));
    if (current !== undefined) return current;
    const leftover = join(machine, "leftover");
    let entries;
    try {
        entries = opendirSync(leftover);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw error;
    }
    let latest = 0;
    let saved: TuiPersistedRightPaneLayout | undefined;
    try {
        for (let entry = entries.readSync(); entry; entry = entries.readSync()) {
            const match = /^tui(?:-([0-9]+))?$/.exec(entry.name);
            if (!match || !entry.isDirectory()) continue;
            const version = Number(match[1] ?? 1);
            if (version <= latest || !Number.isSafeInteger(version)) continue;
            const candidate = readLayout(join(leftover, entry.name, "right-pane", basename(relative)));
            if (candidate !== undefined) { latest = version; saved = candidate; }
        }
    } finally {
        entries.closeSync();
    }
    return saved;
}

function readLayout(path: string): TuiPersistedRightPaneLayout | undefined {
    try {
        return validateLayout(JSON.parse(readRegularFileTextSync(path, MAX_LAYOUT_BYTES)));
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw error;
    }
}

export function saveTuiRightPaneLayout(
    mainAgentId: string,
    layout: TuiPersistedRightPaneLayout,
    directory = veraProfileDirectory(),
): void {
    const path = layoutPath(mainAgentId, veraMachineDirectoryIn(directory));
    const text = JSON.stringify(validateLayout(layout));
    if (Buffer.byteLength(text, "utf8") > MAX_LAYOUT_BYTES) {
        throw new Error("Right pane layout exceeds size limit");
    }
    const parent = dirname(path);
    mkdirSync(parent, { recursive: true, mode: 0o700 });
    const temporary = join(parent, `.${randomUUID()}.tmp`);
    try {
        writeFileSync(temporary, text, { mode: 0o600, flag: "wx" });
        renameSync(temporary, path);
    } finally {
        try {
            unlinkSync(temporary);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
    }
}

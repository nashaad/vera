import { useEffect, useRef, useState } from "react";

import type { DesktopBridge } from "../protocol/bridge.ts";
import type { AgentListFacts, ListAgentsOptions } from "../protocol/client.ts";
import { MESSAGE_SESSIONS_MAX_IDS, type MessageSessionsOrigin } from "../protocol/message-sessions.ts";
import { sessionPageOptions, sessionRows, type SessionRow } from "../protocol/sessions.ts";
import { messageAllRecipients, sendMessageAll } from "./messageAll.ts";

export const MESSAGE_ALL_LIST_FAILED = "Couldn't list open sessions. Nothing was sent.";
const MAX_LIST_PAGES = 10_000;

export type ListMessageAllPage = (options?: ListAgentsOptions) => Promise<AgentListFacts>;

function checkListingActive(signal: AbortSignal | undefined): void {
    if (signal?.aborted === true) throw new Error("Session listing cancelled.");
}

export async function listMessageAllRecipients(
    listAgents: ListMessageAllPage,
    signal?: AbortSignal,
): Promise<readonly SessionRow[]> {
    const recipients: SessionRow[] = [];
    const ids = new Set<string>();
    const cursors = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < MAX_LIST_PAGES; page += 1) {
        checkListingActive(signal);
        const result = await listAgents({ ...sessionPageOptions(cursor), order: "id", live: true });
        checkListingActive(signal);
        for (const row of messageAllRecipients(sessionRows(result))) {
            if (ids.has(row.id)) continue;
            ids.add(row.id);
            recipients.push(row);
            if (recipients.length > MESSAGE_SESSIONS_MAX_IDS) return recipients;
        }
        cursor = result.next_cursor;
        if (cursor === undefined) return recipients;
        if (cursor.length === 0 || cursors.has(cursor)) throw new Error("Invalid session list cursor.");
        cursors.add(cursor);
    }
    throw new Error("Session listing exceeded its page limit.");
}

export async function sendMessageAllToOpen(
    listAgents: ListMessageAllPage,
    bridge: Pick<DesktopBridge, "messageSessions">,
    text: string,
    origin: MessageSessionsOrigin,
): ReturnType<typeof sendMessageAll> {
    let recipients: readonly SessionRow[];
    try {
        recipients = await listMessageAllRecipients(listAgents);
    } catch {
        return { kind: "refused", reason: MESSAGE_ALL_LIST_FAILED };
    }
    return sendMessageAll(bridge, recipients, text, origin);
}

interface CountRequest {
    readonly rows: readonly SessionRow[] | undefined;
    readonly controller: AbortController;
}

function sameRows(left: readonly SessionRow[] | undefined, right: readonly SessionRow[] | undefined): boolean {
    if (left === right) return true;
    if (left === undefined || right === undefined || left.length !== right.length) return false;
    return left.every((row, index) => {
        const other = right[index];
        return other !== undefined && (row === other || (
            row.id === other.id && row.name === other.name && row.workspace === other.workspace
            && row.status === other.status && row.updatedAt === other.updatedAt && row.live === other.live
            && row.kind === other.kind && row.chat === other.chat && row.archived === other.archived
            && row.parentId === other.parentId && row.hasUserContent === other.hasUserContent
            && row.backgroundCommands === other.backgroundCommands
        ));
    });
}

export class MessageAllCountLoader {
    private pending: CountRequest | undefined;

    constructor(
        private readonly listAgents: ListMessageAllPage,
        private readonly publish: (count: number | undefined) => void,
    ) {}

    update(active: boolean, rows: readonly SessionRow[] | undefined): void {
        if (!active) {
            this.dispose();
            this.publish(undefined);
            return;
        }
        if (this.pending !== undefined && sameRows(this.pending.rows, rows)) return;
        this.pending?.controller.abort();
        const controller = new AbortController();
        this.pending = { rows, controller };
        void listMessageAllRecipients(this.listAgents, controller.signal).then(
            (recipients) => { if (!controller.signal.aborted) this.publish(recipients.length); },
            () => {
                if (!controller.signal.aborted && this.pending?.controller === controller) {
                    this.pending = undefined;
                    this.publish(undefined);
                }
            },
        );
    }

    dispose(): void {
        this.pending?.controller.abort();
        this.pending = undefined;
    }
}

export function useMessageAllCount(
    active: boolean,
    rows: readonly SessionRow[] | undefined,
    listAgents: ListMessageAllPage,
): number | undefined {
    const [count, setCount] = useState<number>();
    const latestListAgents = useRef(listAgents);
    latestListAgents.current = listAgents;
    const loader = useRef<MessageAllCountLoader | undefined>(undefined);
    if (loader.current === undefined) {
        loader.current = new MessageAllCountLoader((options) => latestListAgents.current(options), setCount);
    }

    useEffect(() => { loader.current?.update(active, rows); }, [active, rows]);
    useEffect(() => () => { loader.current?.dispose(); }, []);

    return active ? count : undefined;
}

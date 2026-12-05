import { useEffect, useRef, useState } from "react";

import type { CutShortRecord, DesktopBridge } from "../protocol/bridge.ts";
import { sessionRows } from "../protocol/sessions.ts";
import type { HostConnection } from "./useHostConnection.ts";
import { HOST_POLL_MS } from "./frameBudget.ts";
import { reportEvidence } from "./useSurfaces.ts";

export interface CutShortState {
    readonly records: readonly CutShortRecord[];
    readonly busy: boolean;
    readonly failed: boolean;
    readonly dismiss: () => Promise<void>;
}

export function useCutShort(attached: boolean, bridge: DesktopBridge | undefined, listAgents: HostConnection["listAgents"]): CutShortState {
    const [records, setRecords] = useState<readonly CutShortRecord[]>([]);
    const [busy, setBusy] = useState(false);
    const [failed, setFailed] = useState(false);
    const generation = useRef(0);
    const hasCutShort = attached && records.length > 0;
    useEffect(() => { reportEvidence({ cutShort: hasCutShort }); }, [hasCutShort]);
    useEffect(() => {
        let active = true;
        let loading = false;
        if (!attached || bridge === undefined) {
            setRecords([]);
            return;
        }
        const refresh = async () => {
            if (loading) return;
            loading = true;
            const version = generation.current;
            try {
                const result = await bridge.listCutShort();
                const missing = new Set(result.map((row) => row.session_id));
                let cursor: string | undefined;
                while (active && version === generation.current && missing.size > 0) {
                    const page = await listAgents({ limit: 100, order: "id", ...(cursor ? { cursor } : {}) });
                    for (const row of sessionRows(page)) missing.delete(row.id);
                    cursor = page.next_cursor;
                    if (!cursor) break;
                }
                if (active && version === generation.current) {
                    const seen = new Set<string>();
                    const sorted = [...result].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
                    setRecords(sorted.filter((record) => {
                        if (missing.has(record.session_id) || seen.has(record.session_id)) return false;
                        seen.add(record.session_id);
                        return true;
                    }));
                }
            } catch {
                // Retain the last confirmed list until a later refresh succeeds.
            } finally {
                loading = false;
            }
        };
        void refresh();
        const timer = window.setInterval(() => void refresh(), HOST_POLL_MS);
        return () => { active = false; window.clearInterval(timer); };
    }, [attached, bridge, listAgents]);
    const dismiss = async () => {
        if (bridge === undefined) return;
        setBusy(true);
        setFailed(false);
        generation.current += 1;
        try {
            if (await bridge.dismissAllCutShort()) {
                generation.current += 1;
                setRecords([]);
            } else setFailed(true);
        } catch {
            setFailed(true);
        } finally {
            setBusy(false);
        }
    };
    return { records, busy, failed, dismiss };
}

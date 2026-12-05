import { useEffect, useRef, useState } from "react";
import type { ArcEpicSummary } from "../../../../../packages/arc/src/types.ts";
import { usePaneTab } from "../../workbench/tab-context.tsx";
import { ArcDocument } from "./ArcDocument.tsx";
import type { ProjectEpicsSource } from "./ProjectEpics.tsx";
import { notifyArcDraft, registerArcDraft } from "./draft-guard.ts";

export function EpicDescription({ epic, source, refresh }: { epic: ArcEpicSummary; source: ProjectEpicsSource; refresh: () => void }) {
    const tab = usePaneTab();
    const [body, setBody] = useState<string>();
    const [original, setOriginal] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [loaded, setLoaded] = useState<{ brief: string; updatedAt: string }>();
    const current = useRef({ dirty: false, busy: false });
    current.current = { dirty: body !== undefined && body !== original, busy };
    useEffect(() => registerArcDraft({
        tab,
        isDirty: () => current.current.dirty,
        isSaving: () => current.current.busy && current.current.dirty,
        discard: () => setBody(undefined),
    }), [tab]);
    useEffect(() => { notifyArcDraft(); }, [body, original, busy]);
    async function load(edit: boolean) {
        if (busy) return;
        setError("");
        setBusy(true);
        try {
            const full = await source.getEpic(epic.key);
            if (!full) throw new Error("Epic not found.");
            setLoaded(full);
            if (edit && !full.archivedAt) { setOriginal(full.brief); setBody(full.brief); }
        } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not load the epic."); }
        finally { setBusy(false); }
    }
    async function save() {
        if (body === undefined || busy) return;
        setBusy(true);
        setError("");
        try {
            const full = await source.getEpic(epic.key);
            if (!full || full.archivedAt) throw new Error("This epic is unavailable for editing.");
            if (full.brief !== original) throw new Error("The summary changed. Your draft is preserved. Cancel to reload it.");
            setLoaded(await source.updateEpic(epic.key, { brief: body }));
            setBody(undefined);
            refresh();
        } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not save the epic."); }
        finally { setBusy(false); }
    }
    const full = loaded?.updatedAt === epic.updatedAt ? loaded.brief : undefined;
    return <ArcDocument label="Summary" inputLabel="Epic summary" editing={body !== undefined} value={body ?? full ?? epic.brief}
        onEdit={!busy && !epic.archivedAt ? () => void load(true) : undefined} onChange={setBody} disabled={busy}>
        {epic.briefTruncated && full === undefined && body === undefined ? <button type="button" className="ghost-btn" disabled={busy} onClick={() => void load(false)}>Read full summary</button> : null}
        {body !== undefined ? <div className="arc-create-actions">
            <button type="button" className="solid-btn" disabled={busy || body === original} onClick={() => void save()}>Save summary</button>
            <button type="button" className="ghost-btn" disabled={busy} onClick={() => { setBody(undefined); setError(""); refresh(); }}>Cancel</button>
        </div> : null}
        {error ? <p role="alert">{error}</p> : null}
    </ArcDocument>;
}

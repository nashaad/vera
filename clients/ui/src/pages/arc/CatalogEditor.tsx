import { FolderIcon } from "../../components/Icons.tsx";
import { RecordStatusPicker } from "./RecordStatusPicker.tsx";
import { useEffect, useRef, useState } from "react";
import type { Project, ProjectStatus } from "../../../../../packages/arc/src/types.ts";
import type { ArcSource } from "./arc-source.ts";
import type { ArcTaskCreateSource } from "./create-source.ts";
import { ArcProjectPicker, type ArcProjectPickerChoice } from "./ProjectPicker.tsx";
import { ArcSourceError } from "./arc-source-operations.ts";
import { ArcDocument } from "./ArcDocument.tsx";
import { ArcRecordSheet } from "./ArcRecordSheet.tsx";
import { prepareArcProjectCreate } from "./create-validation.ts";

function requireEpicProject(key: number | undefined): number {
    if (key === undefined) throw new Error("Choose a project for this epic.");
    return key;
}

interface CatalogEditorProps {
    source: ArcSource;
    kind: "project" | "epic";
    item?: Project;
    project?: number;
    // An epic created without a project picks one from here.
    chooseProject?: ArcTaskCreateSource;
    projectName?: string;
    place: string;
    close: () => void;
    saved: (item: Project) => void;
}

export function CatalogEditor({ source, kind, item, project, chooseProject, projectName, place, close, saved }: CatalogEditorProps) {
    const [name, setName] = useState(item?.name ?? "");
    const [brief, setBrief] = useState(item?.brief ?? "");
    const [status, setStatus] = useState<ProjectStatus>(item?.status ?? "planned");
    const [targetDate, setTargetDate] = useState(item?.targetDate ?? "");
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const [uncertain, setUncertain] = useState(false);
    const [chosen, setChosen] = useState<ArcProjectPickerChoice | null>(null);
    const active = useRef(false);
    const mounted = useRef(true);
    useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
    const title = (item ? "Edit " : "New ") + kind;
    async function submit() {
        if (active.current || uncertain) return;
        const data = prepareArcProjectCreate({ name, brief, targetDate });
        if (data.error !== null) { setError(data.error); return; }
        active.current = true;
        setBusy(true);
        setError("");
        try {
            const input = { ...data.input, status };
            if (item) {
                const current = await (kind === "project" ? source.getProject(item.key) : source.getEpic(item.key));
                if (!current || current.updatedAt !== item.updatedAt) throw new Error("This record changed. Reopen it to edit the latest version.");
            }
            const epicProject = project ?? chosen?.key;
            const result = kind === "project"
                ? item ? await source.updateProject(item.key, input) : await source.createProject(input)
                : item ? await source.updateEpic(item.key, input) : await source.createEpic({ ...input, project: requireEpicProject(epicProject) });
            if (mounted.current) saved(result);
        } catch (cause) {
            if (mounted.current) {
                const unknown = cause instanceof ArcSourceError && cause.outcomeUnknown;
                setUncertain(unknown);
                setError(unknown ? "The write outcome is unknown. Close and check the list before trying again." : cause instanceof Error ? cause.message : "Could not save.");
            }
        } finally {
            active.current = false;
            if (mounted.current) setBusy(false);
        }
    }
    return <ArcRecordSheet compact={kind === "project"} context={projectName} title={title} close={() => { if (!active.current) close(); }}>
        <form className="arc-create-form arc-catalog-editor" aria-label={title} onSubmit={(event) => { event.preventDefault(); void submit(); }}>
            <div className="arc-record-grid"><div className="arc-form-document">
            <label>Name<input placeholder={kind === "project" ? "Project name" : "Epic name"} autoFocus required maxLength={500} value={name} disabled={busy} onChange={(event) => setName(event.target.value)} /></label>
            <ArcDocument label="Summary" inputLabel={kind === "project" ? "Project summary" : "Epic summary"} editing value={brief} onChange={setBrief} disabled={busy} />
            </div><aside className="arc-form-properties" aria-label={kind + " properties"}>
                <h3>Properties</h3>
            {kind === "epic" ? <RecordStatusPicker value={status}
                statuses={["planned", "in_progress", "completed"] as const} disabled={busy} change={(next) => setStatus(next as ProjectStatus)} /> : <label>Status<select value={status} disabled={busy} onChange={(event) => setStatus(event.target.value as ProjectStatus)}>
                    <option value="planned">Planned</option><option value="in_progress">In progress</option><option value="completed">Done</option>
                </select></label>}
            <label><span>Target date <small className="arc-meta">Optional</small></span><input aria-label="Target date" type="date" value={targetDate} disabled={busy} onChange={(event) => setTargetDate(event.target.value)} /></label>
            {kind === "project" && <label>Stored on<input readOnly value={place} /></label>}
            {projectName && <div className="arc-create-field"><span>Project</span><span className="arc-epic-parent"><FolderIcon />{projectName}</span></div>}
            {kind === "epic" && !item && project === undefined && chooseProject && <ArcProjectPicker source={chooseProject} value={chosen} onChange={setChosen} onlyProjects disabled={busy} />}
            </aside></div>
            {error && <p role="alert">{error}</p>}
            <div className="arc-create-actions"><button type="button" className="ghost-btn" disabled={busy} onClick={close}>Cancel</button>
                <button type="submit" className="solid-btn" disabled={busy || uncertain}>{item ? "Save" : "Create " + kind}</button></div>
        </form>
    </ArcRecordSheet>;
}

import { ArcRecordContext } from "./ArcRecordSheet.tsx";
import { Suspense, lazy, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { Markdown } from "../../session/Markdown.tsx";
import { ArcImageLoaderContext } from "../../session/arc-image.tsx";
import { imageFailureMessage, insertReferences, insertionRange, pickImageFiles, pickedNotice, uploadArcImage, type PickedImages } from "./arc-image-upload.ts";
import type { ArcFieldHandle } from "./ArcMarkdownField.tsx";
import { useArcSources } from "./sources.tsx";

// The editor and its CodeMirror code load on first edit, so windows that only read tasks never pay for them.
const ArcMarkdownField = lazy(() => import("./ArcMarkdownField.tsx"));

interface ArcDocumentProps {
    label: string;
    inputLabel: string;
    value: string;
    editing: boolean;
    disabled?: boolean;
    maxLength?: number;
    inputRef?: RefObject<ArcFieldHandle | null>;
    autoFocus?: boolean;
    onEdit?: () => void;
    onChange: (value: string) => void;
    children?: ReactNode;
}

// Gives Markdown under it the image loader for this Arc source, so stored images render outside the editor too.
export function ArcImageScope({ children }: { children: ReactNode }) {
    const arc = useArcSources().arc;
    const loadImage = useMemo(() => arc ? (name: string) => arc.getImage(name) : null, [arc]);
    return <ArcImageLoaderContext.Provider value={loadImage}>{children}</ArcImageLoaderContext.Provider>;
}

export function ArcDocument({ label, inputLabel, value, editing, disabled, maxLength, inputRef, autoFocus, onEdit, onChange, children }: ArcDocumentProps) {
    const record = useContext(ArcRecordContext);
    const arc = useArcSources().arc;
    const loadImage = useMemo(() => arc ? (name: string) => arc.getImage(name) : null, [arc]);
    const [fieldNotice, setFieldNotice] = useState<string>();
    const [adding, setAdding] = useState(false);
    // Expand and Restore remount the field, so its mode lives here. Each edit opens on Formatted.
    const [sourceMode, setSourceMode] = useState(false);
    useEffect(() => {
        if (!editing) setSourceMode(false);
    }, [editing]);
    const valueRef = useRef(value);
    valueRef.current = value;
    const mounted = useRef(false);
    useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);
    async function insertImages(picked: PickedImages, start: number, end: number) {
        if (!arc) { setFieldNotice("Images need Arc to be ready."); return; }
        const captured = { value: valueRef.current, range: { start, end } };
        setAdding(true);
        setFieldNotice(undefined);
        try {
            const references: string[] = [];
            let failure: string | undefined;
            for (const file of picked.images) {
                if (!mounted.current) return;
                try {
                    references.push(await uploadArcImage(file, arc));
                } catch (error) {
                    failure = imageFailureMessage(error);
                    break;
                }
            }
            if (!mounted.current) return;
            const notice = [failure, pickedNotice(picked)].filter(Boolean).join(" ") || undefined;
            if (references.length === 0) {
                setFieldNotice(notice);
                return;
            }
            const current = valueRef.current;
            const at = insertionRange(captured, current, input.current?.selection());
            const inserted = insertReferences(current, at.start, at.end, references);
            if (maxLength !== undefined && inserted.text.length > maxLength) { setFieldNotice("The description is full."); return; }
            // The editor can close while the upload runs; the draft still gets the reference.
            if (input.current) input.current.setText(inserted.text, inserted.caret);
            else onChange(inserted.text);
            setFieldNotice(notice);
        } catch (error) {
            if (mounted.current) setFieldNotice(imageFailureMessage(error));
        } finally {
            if (mounted.current) setAdding(false);
        }
    }
    const [localExpanded, setExpanded] = useState(false);
    const dialog = useRef<HTMLDialogElement>(null);
    const expand = useRef<HTMLButtonElement>(null);
    const local = useRef<ArcFieldHandle>(null);
    const input = inputRef ?? local;
    const restore = useRef(false);
    const editButton = useRef<HTMLButtonElement>(null);
    const wasEditing = useRef(editing);
    useLayoutEffect(() => {
        if (!editing && wasEditing.current && document.activeElement === document.body) editButton.current?.focus();
        wasEditing.current = editing;
    }, [editing]);
    useLayoutEffect(() => {
        if (localExpanded) { dialog.current?.showModal(); expand.current?.focus(); }
        else if (restore.current) {
            restore.current = false;
            expand.current?.focus();
        }
    }, [localExpanded]);
    function closeExpanded() {
        restore.current = true;
        setExpanded(false);
    }
    const contents = <ArcImageLoaderContext.Provider value={loadImage}>
        <div className="arc-body-heading"><h2>{label}</h2>
            {!editing && onEdit && <button ref={editButton} type="button" className="ghost-btn arc-edit-description" onClick={onEdit}>Edit description</button>}
            {!record && <button ref={expand} type="button" className="ghost-btn" aria-label={localExpanded ? "Restore editor size" : "Expand to fill"}
                onClick={() => localExpanded ? closeExpanded() : setExpanded(true)}>{localExpanded ? "Restore" : "Expand"}</button>}
        </div>
        <div className={editing ? "arc-md-editor" : undefined}>
            {editing ? <Suspense fallback={<div className="arc-md-loading" role="status">Loading editor</div>}>
                <ArcMarkdownField handleRef={input} value={value} inputLabel={inputLabel} disabled={disabled} maxLength={maxLength}
                    autoFocus={autoFocus} sourceMode={sourceMode} onSourceModeChange={setSourceMode} loadImage={loadImage} onImages={insertImages}
                    onChange={(text) => { setFieldNotice(undefined); onChange(text); }}
                    onFull={() => setFieldNotice("The description is full.")}
                    placeholder={label === "Summary" ? "Outline the outcome, scope, and milestones" : "Describe the work and what done looks like"} />
            </Suspense> : <div className="arc-document-read arc-read-tables" onClick={(event) => {
            if (onEdit && !(event.target as HTMLElement).closest("a,button") && !window.getSelection()?.toString()) onEdit();
        }}>
            {value ? <Markdown text={value} document /> : <p className="arc-meta">No description yet.</p>}
        </div>}
        {adding && <p className="arc-meta">Adding image</p>}
        {fieldNotice && <p role="alert" className="arc-meta">{fieldNotice}</p>}</div>
        {children}
    </ArcImageLoaderContext.Provider>;
    return localExpanded ? <dialog ref={dialog} className="arc-document arc-document-expanded" aria-label={label}
        onKeyDown={(event) => { if (event.key === "Escape") event.stopPropagation(); }} onCancel={(event) => { event.preventDefault(); closeExpanded(); }}>{contents}</dialog>
        : <section className="arc-document" aria-label={label}>{contents}</section>;
}

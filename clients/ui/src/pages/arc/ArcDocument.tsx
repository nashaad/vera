import { ArcRecordContext } from "./ArcRecordSheet.tsx";
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { Markdown } from "../../session/Markdown.tsx";
import { ArcImageLoaderContext } from "../../session/arc-image.tsx";
import { imageFailureMessage, insertReferences, insertionRange, pickImageFiles, pickedNotice, uploadArcImage, type PickedImages } from "./arc-image-upload.ts";
import { useArcSources } from "./sources.tsx";

interface ArcDocumentProps {
    label: string;
    inputLabel: string;
    value: string;
    editing: boolean;
    disabled?: boolean;
    maxLength?: number;
    inputRef?: RefObject<HTMLTextAreaElement | null>;
    onEdit?: () => void;
    onChange: (value: string) => void;
    children?: ReactNode;
}

const formats = [
    { name: "Heading", before: "## ", after: "", path: "M4 5v14 M16 5v14 M4 12h12" },
    { name: "Bold", before: "**", after: "**", path: "M6 4h7a4 4 0 0 1 0 8H6z M6 12h8a4 4 0 0 1 0 8H6z" },
    { name: "Italic", before: "_", after: "_", path: "M11 4h8 M5 20h8 M15 4 9 20" },
    { name: "Bullet list", before: "- ", after: "", path: "M3 6h1 M8 6h13 M3 12h1 M8 12h13 M3 18h1 M8 18h13" },
    { name: "Checklist", before: "- [ ] ", after: "", path: "m2 7 2 2 4-5 M11 7h10 M3 17h4 M11 17h10" },
    { name: "Code", before: "`", after: "`", path: "m8 6-6 6 6 6 M16 6l6 6-6 6" },
    { name: "Link", before: "[", after: "](https://)", path: "m10 14 4-4 M8 16l-1 1a4 4 0 0 1-6-6l5-5a4 4 0 0 1 6 0 M16 8l1-1a4 4 0 0 1 6 6l-5 5a4 4 0 0 1-6 0" },
];

// Gives Markdown under it the image loader for this Arc source, so stored images render outside the editor too.
export function ArcImageScope({ children }: { children: ReactNode }) {
    const arc = useArcSources().arc;
    const loadImage = useMemo(() => arc ? (name: string) => arc.getImage(name) : null, [arc]);
    return <ArcImageLoaderContext.Provider value={loadImage}>{children}</ArcImageLoaderContext.Provider>;
}

export function ArcDocument({ label, inputLabel, value, editing, disabled, maxLength, inputRef, onEdit, onChange, children }: ArcDocumentProps) {
    const record = useContext(ArcRecordContext);
    const arc = useArcSources().arc;
    const loadImage = useMemo(() => arc ? (name: string) => arc.getImage(name) : null, [arc]);
    const [imageError, setImageError] = useState<string>();
    const [adding, setAdding] = useState(false);
    const valueRef = useRef(value);
    valueRef.current = value;
    const mounted = useRef(false);
    useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);
    async function insertImages(picked: PickedImages, start: number, end: number) {
        if (!arc) { setImageError("Images need Arc to be ready."); return; }
        const captured = { value: valueRef.current, range: { start, end } };
        setAdding(true);
        setImageError(undefined);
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
                setImageError(notice);
                return;
            }
            const current = valueRef.current;
            const field = input.current;
            const live = field?.isConnected ? { start: field.selectionStart, end: field.selectionEnd } : undefined;
            const at = insertionRange(captured, current, live);
            const inserted = insertReferences(current, at.start, at.end, references);
            if (maxLength !== undefined && inserted.text.length > maxLength) { setImageError("The description is full."); return; }
            onChange(inserted.text);
            setImageError(notice);
            requestAnimationFrame(() => {
                const target = input.current;
                if (!target?.isConnected) return;
                target.focus();
                target.setSelectionRange(inserted.caret, inserted.caret);
            });
        } catch (error) {
            if (mounted.current) setImageError(imageFailureMessage(error));
        } finally {
            if (mounted.current) setAdding(false);
        }
    }
    const [localExpanded, setExpanded] = useState(false);
    const [preview, setPreview] = useState(false);
    const dialog = useRef<HTMLDialogElement>(null);
    const expand = useRef<HTMLButtonElement>(null);
    const local = useRef<HTMLTextAreaElement>(null);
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
    useEffect(() => { if (!editing) setPreview(false); }, [editing]);
    function closeExpanded() {
        restore.current = true;
        setExpanded(false);
    }
    const modes = <div className="arc-md-modes" role="group" aria-label="Markdown view">{["Write", "Preview"].map((mode) =>
        <button key={mode} type="button" className="ghost-btn" aria-pressed={preview === (mode === "Preview")}
            onClick={() => setPreview(mode === "Preview")}>{mode}</button>)}</div>;
    const contents = <ArcImageLoaderContext.Provider value={loadImage}>
        <div className="arc-body-heading"><h2>{label}</h2>
            {!editing && onEdit && <button ref={editButton} type="button" className="ghost-btn arc-edit-description" onClick={onEdit}>Edit description</button>}
            {!record && <button ref={expand} type="button" className="ghost-btn" aria-label={localExpanded ? "Restore editor size" : "Expand to fill"}
                onClick={() => localExpanded ? closeExpanded() : setExpanded(true)}>{localExpanded ? "Restore" : "Expand"}</button>}
        </div>
        <div className={editing ? "arc-md-editor" : undefined}>
            {editing && <div className="arc-md-toolbar"><div className="arc-format-tools" role="group" aria-label="Markdown formatting">
                {formats.map(({ name, before, after, path }) => <button key={name} type="button" className="ghost-btn" aria-label={name} title={name} disabled={disabled || preview}
                    onClick={() => {
                        const field = input.current;
                        if (!field) return;
                        const start = field.selectionStart;
                        const end = field.selectionEnd;
                        const left = after ? start : start ? value.lastIndexOf("\n", start - 1) + 1 : 0;
                        const newline = value.indexOf("\n", end);
                        const right = after || newline < 0 ? (after ? end : value.length) : newline;
                        const inner = value.slice(left, right) || (after ? name === "Link" ? "Link text" : "text" : "");
                        const inserted = after ? before + inner + after : inner.split("\n").map((line) => before + line).join("\n");
                        const next = value.slice(0, left) + inserted + value.slice(right);
                        let selectionStart = start + before.length;
                        let selectionEnd = after ? selectionStart + inner.length : selectionStart;
                        if (!after && start !== end) { selectionStart = left; selectionEnd = left + inserted.length; }
                        if (name === "Link" && start !== end) { selectionStart = end + 3; selectionEnd = selectionStart + 8; }
                        if (maxLength !== undefined && next.length > maxLength) return;
                        onChange(next);
                        requestAnimationFrame(() => {
                            if (!field.isConnected) return;
                            field.focus();
                            field.setSelectionRange(selectionStart, selectionEnd);
                        });
                    }}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={path} /></svg></button>)}
            </div>{modes}</div>}
            {editing && !preview ? <textarea ref={input} aria-label={inputLabel} disabled={disabled} maxLength={maxLength}
                placeholder={label === "Summary" ? "Outline the outcome, scope, and milestones" : "Describe the work and what done looks like"}
                value={value} onChange={(event) => onChange(event.target.value)}
                onPaste={(event) => {
                    const picked = pickImageFiles(Array.from(event.clipboardData.files));
                    if (picked.images.length === 0 || disabled) return;
                    event.preventDefault();
                    void insertImages(picked, event.currentTarget.selectionStart, event.currentTarget.selectionEnd);
                }}
                onDragOver={(event) => { if (Array.from(event.dataTransfer.types).includes("Files")) event.preventDefault(); }}
                onDrop={(event) => {
                    if (!Array.from(event.dataTransfer.types).includes("Files")) return;
                    event.preventDefault();
                    if (disabled) return;
                    void insertImages(pickImageFiles(Array.from(event.dataTransfer.files)), event.currentTarget.selectionStart, event.currentTarget.selectionEnd);
                }} /> : <div className="arc-document-read" onClick={(event) => {
            if (!editing && onEdit && !(event.target as HTMLElement).closest("a,button") && !window.getSelection()?.toString()) onEdit();
        }}>
            {value ? <Markdown text={value} document /> : <p className="arc-meta">{editing ? "Nothing to preview." : "No description yet."}</p>}
        </div>}
        {editing && <div className="arc-md-foot">Markdown</div>}
        {adding && <p className="arc-meta">Adding image</p>}
        {imageError && <p role="alert" className="arc-meta">{imageError}</p>}</div>
        {children}
    </ArcImageLoaderContext.Provider>;
    return localExpanded ? <dialog ref={dialog} className="arc-document arc-document-expanded" aria-label={label}
        onKeyDown={(event) => { if (event.key === "Escape") event.stopPropagation(); }} onCancel={(event) => { event.preventDefault(); closeExpanded(); }}>{contents}</dialog>
        : <section className="arc-document" aria-label={label}>{contents}</section>;
}

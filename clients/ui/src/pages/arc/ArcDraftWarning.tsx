import { useLayoutEffect, useRef, useSyncExternalStore, type KeyboardEvent } from "react";

import { OverlaySheet } from "../../overlays/OverlaySheet.tsx";
import { arcDraftIsSaving, subscribeArcDraft } from "./draft-guard.ts";

export interface ArcDraftWarningProps {
    readonly title: string;
    readonly tabs?: ReadonlySet<string>;
    readonly onCancel: () => void;
    readonly onDiscard: () => void;
}

export function ArcDraftWarning({ title, tabs, onCancel, onDiscard }: ArcDraftWarningProps) {
    const saving = useSyncExternalStore(subscribeArcDraft, () => arcDraftIsSaving(tabs), () => arcDraftIsSaving(tabs));
    const wrapper = useRef<HTMLDivElement>(null);
    const keepButton = useRef<HTMLButtonElement>(null);
    const opener = useRef<HTMLElement | null>(typeof document === "undefined" ? null : document.activeElement as HTMLElement | null);
    const returnTo = useRef(opener.current);

    useLayoutEffect(() => {
        keepButton.current?.focus();
        return () => {
            const root = wrapper.current;
            const doc = root?.ownerDocument;
            const target = returnTo.current;
            if (doc && target?.isConnected && !target.matches(":disabled")
                && (doc.activeElement === doc.body || root.contains(doc.activeElement))) {
                target.focus();
            }
        };
    }, []);

    const keepEditing = () => {
        const editor = wrapper.current?.ownerDocument.querySelector<HTMLElement>('textarea[aria-label="Task body"]:not([readonly]), [role="textbox"][aria-label="Task body"][contenteditable="true"]');
        returnTo.current = editor && !editor.closest("[hidden]") ? editor : opener.current;
        onCancel();
    };
    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            keepEditing();
            return;
        }
        if (event.key !== "Tab") return;
        const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
            'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [contenteditable="true"], a[href], [tabindex]:not([tabindex="-1"])',
        )).filter((element) => !element.closest("[hidden]"));
        if (controls.length === 0) return;
        const active = event.currentTarget.ownerDocument.activeElement;
        const first = controls[0]!;
        const last = controls[controls.length - 1]!;
        if (event.shiftKey && (active === first || !event.currentTarget.contains(active))) {
            event.preventDefault();
            last.focus();
        } else if (!event.shiftKey && (active === last || !event.currentTarget.contains(active))) {
            event.preventDefault();
            first.focus();
        }
    };
    return <div ref={wrapper} onKeyDown={onKeyDown}><OverlaySheet title={title} name="arc-dirty-draft" prompt onClose={onCancel} onEscape={keepEditing} foot={<div className="session-sheet-foot-row">
        <button ref={keepButton} type="button" className="session-button" autoFocus onClick={keepEditing}>Keep editing</button>
        <button type="button" className="session-button" disabled={saving} onClick={onDiscard}>Discard changes</button>
    </div>}>
        <p>The task has unsaved changes. Save them before leaving, or discard them.</p>
        {saving ? <p role="status">Wait for the save to finish before leaving.</p> : null}
    </OverlaySheet></div>;
}

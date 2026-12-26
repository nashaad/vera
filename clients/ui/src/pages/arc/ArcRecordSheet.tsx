import { createContext, useEffect, useRef, useState, type ReactNode } from "react";
import { ExpandIcon, RestoreIcon, LayersIcon, ListIcon } from "../../components/Icons.tsx";
import { OverlaySheet } from "../../overlays/OverlaySheet.tsx";
import { useTabShown } from "../../workbench/tab-context.tsx";

export const ArcRecordHeader = createContext<HTMLElement | null>(null);
export const ArcRecordContext = createContext(false);

export function ArcRecordSheet({ title, close, children, context, compact = false }: { context?: string; compact?: boolean; title: string; close: () => void; children: ReactNode }) {
    const [header, setHeader] = useState<HTMLDivElement | null>(null);
    const [expanded, setExpanded] = useState(false);
    const root = useRef<HTMLDivElement>(null);
    const shown = useTabShown();
    // The rest of the window is inert only while this sheet is on screen.
    useEffect(() => {
        if (!shown) return undefined;
        const affected: HTMLElement[] = [];
        let layer = root.current?.closest<HTMLElement>(".sheet-scrim");
        while (layer && layer !== document.body) {
            for (const sibling of Array.from(layer.parentElement?.children ?? [])) {
                if (sibling instanceof HTMLElement && sibling !== layer && !sibling.inert && !sibling.contains(layer)) {
                    sibling.inert = true;
                    affected.push(sibling);
                }
            }
            layer = layer.parentElement;
        }
        return () => { for (const sibling of affected) sibling.inert = false; };
    }, [shown]);
    useEffect(() => {
        if (!shown) return;
        const first = root.current?.querySelector<HTMLElement>("input:not(:disabled), h1, h2");
        if (first && !root.current?.contains(document.activeElement)) {
            first.tabIndex = -1;
            first.focus();
        }
    }, [shown]);
    return <OverlaySheet Icon={compact || title === "Task" ? undefined : title.endsWith("epic") ? LayersIcon : ListIcon} title={title} name="arc-record" wide className={compact ? "arc-record-sheet arc-compact-sheet" : expanded ? "arc-record-sheet is-expanded" : "arc-record-sheet"}
        onClose={close} onEscape={() => { if (!document.querySelector("dialog[open]")) close(); }}
        head={<>{title === "Task" && <div className="arc-record-header-slot" ref={setHeader} />}{context && <span className="arc-meta">{context}</span>}{!compact && <button type="button" className="ghost-btn arc-sheet-expand" aria-label={expanded ? "Restore record size" : "Expand record"} onClick={() => setExpanded(!expanded)}>
            {expanded ? <RestoreIcon /> : <ExpandIcon />}<span>{expanded ? "Restore" : "Expand"}</span>
        </button>}</>}>
        <div className="arc-record-content" ref={root}><ArcRecordHeader.Provider value={header}><ArcRecordContext.Provider value>{children}</ArcRecordContext.Provider></ArcRecordHeader.Provider></div>
    </OverlaySheet>;
}

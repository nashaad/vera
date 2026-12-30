import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { ExpandIcon, RestoreIcon, LayersIcon, ListIcon } from "../../components/Icons.tsx";
import { OverlaySheet } from "../../overlays/OverlaySheet.tsx";
import { useTabShown } from "../../workbench/tab-context.tsx";

export const ArcRecordHeader = createContext<HTMLElement | null>(null);
export const ArcRecordContext = createContext(false);

// Asks about typed text and returns true, or returns false when there is nothing to lose.
type AskFirst = () => boolean;
const ArcSheetAskFirst = createContext<RefObject<AskFirst | null> | null>(null);

// The form inside a record sheet has its say before the sheet closes or another one replaces it.
export function useAskBeforeSheetCloses(askFirst: AskFirst): void {
    const sheet = useContext(ArcSheetAskFirst);
    useLayoutEffect(() => {
        if (sheet) sheet.current = askFirst;
        return () => { if (sheet) sheet.current = null; };
    });
}

export function ArcRecordSheet({ title, close, children, context, compact = false }: { context?: string; compact?: boolean; title: string; close: () => void; children: ReactNode }) {
    const [header, setHeader] = useState<HTMLDivElement | null>(null);
    const [expanded, setExpanded] = useState(false);
    const root = useRef<HTMLDivElement>(null);
    const shown = useTabShown();
    const askFirst = useRef<AskFirst>(null);
    const asked = () => askFirst.current?.() ?? false;
    const closeOrAsk = () => { if (!asked()) close(); };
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
        onClose={closeOrAsk} beforeReplaced={asked} onEscape={() => { if (!document.querySelector("dialog[open]")) closeOrAsk(); }}
        head={<>{title === "Task" && <div className="arc-record-header-slot" ref={setHeader} />}{context && <span className="arc-meta">{context}</span>}{!compact && <button type="button" className="ghost-btn arc-sheet-expand" aria-label={expanded ? "Restore record size" : "Expand record"} onClick={() => setExpanded(!expanded)}>
            {expanded ? <RestoreIcon /> : <ExpandIcon />}<span>{expanded ? "Restore" : "Expand"}</span>
        </button>}</>}>
        <div className="arc-record-content" ref={root}><ArcSheetAskFirst.Provider value={askFirst}><ArcRecordHeader.Provider value={header}><ArcRecordContext.Provider value>{children}</ArcRecordContext.Provider></ArcRecordHeader.Provider></ArcSheetAskFirst.Provider></div>
    </OverlaySheet>;
}

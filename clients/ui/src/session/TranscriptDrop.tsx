import { useEffect, useRef, useState, type DragEvent, type ReactNode } from "react";
import { transcriptDropLabel } from "./transcript-drop-label.ts";

interface TranscriptDropProps {
    readonly agentId: string;
    readonly enabled: boolean;
    readonly children: ReactNode;
}

export function TranscriptDrop({ agentId, enabled, children }: TranscriptDropProps) {
    const [label, setLabel] = useState<string>();
    const wrapper = useRef<HTMLDivElement>(null);
    const clear = () => { setLabel(undefined); };

    useEffect(() => {
        clear();
    }, [enabled, agentId]);

    useEffect(() => {
        const outside = (event: globalThis.DragEvent) => {
            if (!(event.target instanceof Node) || !wrapper.current?.contains(event.target)) clear();
        };
        const cancel = (event: globalThis.KeyboardEvent) => { if (event.key === "Escape") clear(); };
        window.addEventListener("dragend", clear);
        window.addEventListener("drop", clear);
        window.addEventListener("blur", clear);
        window.addEventListener("dragover", outside);
        window.addEventListener("keydown", cancel);
        return () => {
            window.removeEventListener("dragend", clear);
            window.removeEventListener("drop", clear);
            window.removeEventListener("blur", clear);
            window.removeEventListener("dragover", outside);
            window.removeEventListener("keydown", cancel);
        };
    }, []);

    const enter = (event: DragEvent<HTMLDivElement>) => {
        if (!enabled) return;
        const next = transcriptDropLabel(event.dataTransfer);
        if (next === undefined) return;
        setLabel(next);
    };
    const leave = (event: DragEvent<HTMLDivElement>) => {
        if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
        clear();
    };
    const over = (event: DragEvent<HTMLDivElement>) => {
        if (!enabled) return;
        const next = transcriptDropLabel(event.dataTransfer);
        if (next === undefined) return;
        event.preventDefault();
        setLabel(next);
    };
    const drop = (event: DragEvent<HTMLDivElement>) => {
        clear();
        if (event.dataTransfer.files.length === 0) return;
        event.preventDefault();
        if (!enabled) return;
        window.dispatchEvent(new CustomEvent("vera-composer-drop", { detail: { agentId, files: [...event.dataTransfer.files] } }));
    };

    return (
        <div ref={wrapper} className="transcript-drop" onDragEnter={enter} onDragLeave={leave} onDragOver={over} onDrop={drop}>
            {children}
            <div className="transcript-drop-overlay" data-active={enabled && label !== undefined} aria-hidden="true">{label}</div>
        </div>
    );
}

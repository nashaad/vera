import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { Sash } from "../../workbench/Sash.tsx";
import { readSize, storeSize } from "./stored-size.ts";

const storageKey = "vera.arc.projects.listHeight";
const MIN_PROJECTS = 24;
const MIN_EPICS = 48;

interface Measured {
    // The full height of the project rows, scrolled or not.
    content: number;
    // The height the project list and the Epics section divide between them.
    shared: number;
    // The height the project list has now.
    shown: number;
    // One --vera-space unit.
    space: number;
}

// The list never grows past its last row, and Epics always keeps room for its heading and a row or two.
export function projectListBounds({ content, shared, space }: Measured) {
    const min = Math.min(content, space * MIN_PROJECTS);
    const max = Math.max(min, Math.min(content, shared - space * MIN_EPICS));
    return { min, max };
}

// The project list above Epics. Dragging its bottom edge divides the height between the two.
export function ProjectResults({ children }: { children: ReactNode }) {
    const list = useRef<HTMLDivElement>(null);
    const content = useRef<HTMLDivElement>(null);
    const [preferred, setPreferred] = useState(() => readSize(storageKey));
    const pending = useRef(preferred);
    const [measured, setMeasured] = useState<Measured>();

    useLayoutEffect(() => {
        const rows = content.current;
        const region = list.current;
        const epics = region?.closest(".arc-catalog")?.querySelector<HTMLElement>(".arc-epic-directory");
        if (!rows || !region || !epics) return;
        const measure = () => setMeasured({
            content: Math.ceil(rows.getBoundingClientRect().height),
            shared: region.offsetHeight + epics.offsetHeight,
            shown: region.offsetHeight,
            space: parseFloat(getComputedStyle(region).getPropertyValue("--vera-space")) || 4,
        });
        measure();
        const observer = new ResizeObserver(measure);
        for (const node of [rows, region, epics]) observer.observe(node);
        return () => observer.disconnect();
    }, []);

    const { min, max } = measured ? projectListBounds(measured) : { min: 0, max: 0 };
    const clamp = (height: number) => Math.min(max, Math.max(min, Math.round(height)));
    const height = measured && preferred !== null ? clamp(preferred) : undefined;
    const style = height !== undefined
        ? { height, maxHeight: "none" }
        : measured && { maxHeight: `min(var(--arc-projects-default), ${max}px)` };
    const persist = () => storeSize(storageKey, pending.current);

    return <>
        <div ref={list} className="arc-projects-scroll" role="region" aria-label="Project results" tabIndex={0} style={style}>
            <div ref={content}>{children}</div>
        </div>
        {measured && max > min && <div className="arc-projects-divider" onPointerUp={persist} onPointerCancel={persist} onKeyUp={persist}>
            <Sash orientation="horizontal" label="project list" min={min} max={max} value={height ?? measured.shown} direction={1}
                onResize={(next) => { pending.current = clamp(next); setPreferred(pending.current); }}
                onReset={() => { pending.current = null; setPreferred(null); storeSize(storageKey, null); }} />
        </div>}
    </>;
}

import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

import { Sash } from "../../workbench/Sash.tsx";
import { readSize, storeSize } from "./stored-size.ts";

const storageKey = "vera.arc.tasks.inspectorWidth";

export function InspectorSplit({ children, inspector }: { children: ReactNode; inspector?: ReactNode }) {
    const root = useRef<HTMLDivElement>(null);
    const [preferred, setPreferred] = useState(() => readSize(storageKey));
    const pending = useRef<number | null>(preferred);
    const [bounds, setBounds] = useState({ available: 0, space: 4 });
    const visible = Boolean(inspector);
    useLayoutEffect(() => {
        const node = root.current;
        if (!node || !visible) return;
        const measure = () => setBounds({
            available: node.clientWidth,
            space: parseFloat(getComputedStyle(node).getPropertyValue("--vera-space")) || 4,
        });
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(node);
        return () => observer.disconnect();
    }, [visible]);

    const min = Math.min(bounds.space * 48, Math.floor(bounds.available / 3));
    const max = Math.max(min, bounds.available - bounds.space * 55);
    const clamp = (value: number) => Math.min(max, Math.max(min, Math.round(value)));
    const width = clamp(preferred ?? Math.min(bounds.space * 84.5, Math.max(bounds.space * 69.5, bounds.available * .325)));
    const style = visible && bounds.available ? { "--arc-inspector-width": width + "px" } as CSSProperties : undefined;
    const persist = () => storeSize(storageKey, pending.current);
    return <div className="arc-results" ref={root} data-inspecting={visible} style={style}>
        {children}
        {visible && <div className="arc-inspector-divider" onPointerUp={persist} onPointerCancel={persist} onKeyUp={persist}>
            <Sash orientation="vertical" label="task details" min={min} max={max} value={width} direction={-1}
                onResize={(next) => { pending.current = clamp(next); setPreferred(pending.current); }}
                onReset={() => { pending.current = null; setPreferred(null); storeSize(storageKey, null); }} />
        </div>}
        {inspector}
    </div>;
}

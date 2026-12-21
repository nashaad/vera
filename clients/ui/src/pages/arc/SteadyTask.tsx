import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

// Longest time the earlier task stays on screen while the next one loads.
const LONGEST_WAIT_MS = 200;

export function SteadyTask({ taskId, children }: { readonly taskId: string; readonly children: (taskId: string) => ReactNode }) {
    const [shown, setShown] = useState<string | undefined>(undefined);
    const nextSlot = useRef<HTMLDivElement | null>(null);
    const slots = shown === undefined || shown === taskId ? [taskId] : [shown, taskId];

    useLayoutEffect(() => {
        const node = nextSlot.current;
        if (shown === taskId || node === null) return;
        const finish = () => setShown(taskId);
        const stillLoading = () => node.querySelector("[data-loading]") !== null;
        if (!stillLoading()) {
            finish();
            return;
        }
        const observer = new MutationObserver(() => {
            if (!stillLoading()) finish();
        });
        observer.observe(node, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-loading"] });
        const timer = setTimeout(finish, LONGEST_WAIT_MS);
        return () => {
            observer.disconnect();
            clearTimeout(timer);
        };
    }, [shown, taskId]);

    return <div className="steady-task">
        {slots.map((id) => {
            const waiting = id === taskId && shown !== taskId;
            return <div key={id} ref={id === taskId ? nextSlot : undefined} className="steady-task-slot" inert={waiting || undefined}>
                {children(id)}
            </div>;
        })}
    </div>;
}

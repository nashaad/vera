import { useEffect, useRef, useState } from "react";
import { usePopoverPlacement } from "../../../components/usePopoverPlacement.ts";
import { taskDueTimestamp } from "../NewTaskForm.tsx";

const presets = [
    { label: "Today", days: 0 }, { label: "Tomorrow", days: 1 }, { label: "In 3 days", days: 3 },
    { label: "Next week", days: 7 }, { label: "In 2 weeks", days: 14 },
];

function calendarDay(now: number, offset: number) {
    const date = new Date(now);
    date.setDate(date.getDate() + offset);
    return [String(date.getFullYear()).padStart(4, "0"), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
}

interface TodoWhenProps {
    title: string;
    dueAt: string | null;
    busy: boolean;
    save: (date: string | null) => Promise<boolean>;
}

export function TodoWhen({ title, dueAt, busy, save }: TodoWhenProps) {
    const [open, setOpen] = useState(false);
    const [custom, setCustom] = useState("");
    const root = useRef<HTMLDivElement>(null);
    const trigger = useRef<HTMLButtonElement>(null);
    const date = dueAt?.slice(0, 10) ?? "";
    const today = calendarDay(Date.now(), 0);
    const label = date === today ? "Today" : date === calendarDay(Date.now(), 1) ? "Tomorrow"
        : date ? new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", ...(date.slice(0, 4) !== today.slice(0, 4) && { year: "numeric" }), timeZone: "UTC" }).format(new Date(dueAt!)) : "+ When";
    const position = usePopoverPlacement(open, root);
    useEffect(() => {
        if (!open) return;
        root.current?.querySelector<HTMLButtonElement>('[role="dialog"] button')?.focus();
        const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
        document.addEventListener("pointerdown", outside);
        return () => document.removeEventListener("pointerdown", outside);
    }, [open]);
    async function choose(value: string) {
        if (await save(taskDueTimestamp(value))) {
            if (root.current?.contains(document.activeElement) || document.activeElement === document.body) trigger.current?.focus();
            setOpen(false);
        }
    }
    return <div className="arc-todo-when" ref={root} onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node)) setOpen(false);
    }} onKeyDown={(event) => {
        if (event.key === "Escape" && open) { event.stopPropagation(); setOpen(false); trigger.current?.focus(); }
    }}>
        <button type="button" className="arc-todo-date" ref={trigger} aria-label={`When for ${title}`} aria-expanded={open}
            aria-haspopup="dialog" data-dated={!!date} aria-disabled={busy}
            onClick={() => { if (!busy) { setCustom(date); setOpen(!open); } }}>{label}</button>
        {open && <div className="folder-menu arc-when-menu" role="dialog" aria-label="Schedule todo" data-popover="below-end" style={position}>
            {presets.map(({label, days}) => <button key={days} className="folder-item" type="button" disabled={busy}
                onClick={() => void choose(calendarDay(Date.now(), days))}>{label}</button>)}
            <form onSubmit={(event) => { event.preventDefault(); if (custom && !busy) void choose(custom); }}>
                <input type="date" required aria-label="Custom date" value={custom} onChange={(event) => setCustom(event.target.value)} />
                <button type="submit" className="ghost-btn" disabled={!custom || busy}>Set date</button>
            </form>
            {date && <button className="folder-item" type="button" disabled={busy} onClick={() => void choose("")}>Clear date</button>}
        </div>}
    </div>;
}

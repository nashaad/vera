import { useLayoutEffect, useRef, useState } from "react";

interface TodoTitleProps {
    title: string;
    done: boolean;
    busy: boolean;
    save: (value: string) => Promise<boolean>;
}

export function TodoTitle({ title, done, busy, save }: TodoTitleProps) {
    const [draft, setDraft] = useState<string | null>(null);
    const button = useRef<HTMLButtonElement>(null);
    const restore = useRef(false);
    useLayoutEffect(() => {
        if (draft === null && restore.current) { restore.current = false; button.current?.focus(); }
    }, [draft]);
    if (draft === null) return <button ref={button} type="button" className={done ? "arc-todo-title is-done" : "arc-todo-title"} aria-label={`Edit ${title}`}
        disabled={busy} onClick={() => setDraft(title)}>{title}</button>;
    return <form className="arc-todo-rename" onSubmit={async (event) => {
        event.preventDefault();
        const next = draft.trim();
        if (next && (next === title || await save(next))) { restore.current = true; setDraft(null); }
    }}>
        <input autoFocus aria-label="Todo title" value={draft} required maxLength={500} readOnly={busy}
            onFocus={(event) => event.target.select()} onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); restore.current = true; setDraft(null); } }} />
        <button className="ghost-btn" type="submit" disabled={busy || !draft.trim()}>Save</button>
        <button className="ghost-btn" type="button" disabled={busy} onClick={() => { restore.current = true; setDraft(null); }}>Cancel</button>
    </form>;
}

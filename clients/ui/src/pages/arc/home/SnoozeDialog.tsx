import { useState } from "react";

import { OverlaySheet } from "../../../overlays/OverlaySheet.tsx";
import { useReturnFocus } from "./dialog-focus.ts";
import { hideUntil } from "./home-lists.ts";

export interface SnoozeDialogProps {
    readonly kind: "task" | "warning";
    readonly title: string;
    readonly disabled: boolean;
    cancel(): void;
    // Gets the time the item returns, or null until someone restores it.
    pick(until: string | null): void;
}

type Choice = "tomorrow" | "week" | "month" | "date" | "restore";

const CHOICES: ReadonlyArray<readonly [Choice, string]> = [
    ["tomorrow", "Tomorrow"],
    ["week", "In a week"],
    ["month", "In 30 days"],
    ["date", "Pick a date"],
    ["restore", "Until I restore it"],
];

export function SnoozeDialog({ kind, title, disabled, cancel, pick }: SnoozeDialogProps) {
    useReturnFocus();
    const [choice, setChoice] = useState<Choice>("week");
    const [day, setDay] = useState("");
    const now = new Date();
    const earliest = localDay(addDays(now, 1));
    const dayValid = day >= earliest;
    const valid = choice !== "date" || dayValid;
    const heading = kind === "task" ? "Move to Later" : "Snooze warning";

    return <OverlaySheet title={heading} name="arc-snooze" className="arc-home-sheet" onClose={cancel} foot={<>
        <button type="button" className="session-button" onClick={cancel}>Cancel</button>
        <button type="button" className="session-button session-button-primary" disabled={disabled || !valid}
            onClick={() => pick(holdUntil(choice, day, new Date()))}>Move to Later</button>
    </>}>
        <div className="arc-home-dialog-body">
            <p className="arc-home-dialog-item">{title}</p>
            <select aria-label="Return" autoFocus value={choice} onChange={(event) => setChoice(event.target.value as Choice)}>
                {CHOICES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
            {choice === "date" ? <input type="date" aria-label="Return date" min={earliest} value={day}
                onChange={(event) => setDay(event.target.value)} /> : null}
            {choice === "date" && day !== "" && !dayValid ? <p className="arc-home-error" role="alert">Choose a later day.</p> : null}
            <p className="arc-home-muted">Restore anytime from Later. Active work will still show what it depends on.</p>
        </div>
    </OverlaySheet>;
}

// The time a hold ends. A picked day ends at its start in local time.
function holdUntil(choice: Choice, day: string, now: Date): string | null {
    switch (choice) {
        case "restore": return null;
        case "date": return new Date(`${day}T00:00:00`).toISOString();
        case "tomorrow": return hideUntil(1, now);
        case "week": return hideUntil(7, now);
        case "month": return hideUntil(30, now);
    }
}

function addDays(date: Date, days: number): Date {
    const next = new Date(date);
    next.setDate(next.getDate() + days);
    return next;
}

// The local calendar day as YYYY-MM-DD, which compares correctly as text.
function localDay(date: Date): string {
    const pad = (value: number) => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

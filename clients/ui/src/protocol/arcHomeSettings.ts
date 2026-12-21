import { NOTE_LIMIT } from "../../../../src/page-server/note-limit.ts";

// The desktop keeps this in its own file under the home.
export const ARC_HOME_SECTIONS = ["warnings", "dependencies", "suggested", "priorities"] as const;

export type ArcHomeSection = (typeof ARC_HOME_SECTIONS)[number];

// The title is kept only for display; the note's text is never stored here.
export interface ArcHomeNote {
    readonly id: string;
    readonly title: string;
}

export interface ArcHomeSettings {
    readonly order: readonly ArcHomeSection[];
    readonly open: readonly ArcHomeSection[];
    // Opens a task from Home in a temporary right-pane tab instead of the center.
    readonly openInRightPane: boolean;
    // Notes an assessment reads, in order. Empty means none.
    readonly notes: readonly ArcHomeNote[];
}

export const DEFAULT_ARC_HOME_SETTINGS: ArcHomeSettings = {
    order: ARC_HOME_SECTIONS,
    open: ["warnings"],
    openInRightPane: true,
    notes: [],
};

const NOTE_TITLE_LIMIT = 300;

// Any other shape is damage, not a guess: the caller falls back to the default.
export function parseArcHomeSettings(value: unknown): ArcHomeSettings | undefined {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
    const { order, open, openInRightPane, notes } = value as Record<string, unknown>;
    if (!Array.isArray(order) || !Array.isArray(open)) return undefined;
    return {
        order: completeOrder(knownSections(order)),
        open: knownSections(open),
        openInRightPane: parseOpenInRightPane(openInRightPane),
        notes: parseNotes(notes),
    };
}

// A saved false stays off; anything that is not a boolean gets the default.
function parseOpenInRightPane(value: unknown): boolean {
    return typeof value === "boolean" ? value : DEFAULT_ARC_HOME_SETTINGS.openInRightPane;
}

function knownSections(values: readonly unknown[]): ArcHomeSection[] {
    return ARC_HOME_SECTIONS.filter((section) => values.includes(section))
        .sort((left, right) => values.indexOf(left) - values.indexOf(right));
}

// A section missing from the saved order goes after the section that comes before it by default.
function completeOrder(saved: readonly ArcHomeSection[]): ArcHomeSection[] {
    const order = [...saved];
    ARC_HOME_SECTIONS.forEach((section, index) => {
        if (order.includes(section)) return;
        const previous = ARC_HOME_SECTIONS[index - 1];
        order.splice(previous === undefined ? 0 : order.indexOf(previous) + 1, 0, section);
    });
    return order;
}

// Entries without an id are dropped, repeats keep their first place, and the list stops at the limit.
function parseNotes(value: unknown): ArcHomeNote[] {
    if (!Array.isArray(value)) return [];
    const seen = new Set<string>();
    const notes: ArcHomeNote[] = [];
    for (const entry of value) {
        const note = parseNote(entry);
        if (note === undefined || seen.has(note.id)) continue;
        seen.add(note.id);
        notes.push(note);
        if (notes.length === NOTE_LIMIT) break;
    }
    return notes;
}

function parseNote(entry: unknown): ArcHomeNote | undefined {
    if (typeof entry !== "object" || entry === null) return undefined;
    const { id, title } = entry as Record<string, unknown>;
    if (typeof id !== "string") return undefined;
    const shown = typeof title === "string" ? [...title].slice(0, NOTE_TITLE_LIMIT).join("") : "";
    return { id, title: shown };
}

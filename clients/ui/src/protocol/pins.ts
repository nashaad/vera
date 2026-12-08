// Pinned sessions and projects, oldest pin first. The desktop keeps them in its own file under the home.
export interface SavedPins {
    readonly sessions: readonly string[];
    readonly projects: readonly string[];
}

export const MAX_PINS = 50;
const MAX_PIN_ID_CHARS = 256;

export const NO_PINS: SavedPins = { sessions: [], projects: [] };

function isPinId(value: unknown): value is string {
    return typeof value === "string" && value.length > 0 && value.length <= MAX_PIN_ID_CHARS;
}

// Repeats are dropped and only the newest MAX_PINS are kept; any other damage rejects the whole value.
export function parsePins(value: unknown): SavedPins | undefined {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
    const fields = value as Record<string, unknown>;
    const sessions = fields.sessions;
    const projects = fields.projects;
    if (!Array.isArray(sessions) || !sessions.every(isPinId)) return undefined;
    // A file written before project pins has no projects list and stays readable.
    if (projects !== undefined && (!Array.isArray(projects) || !projects.every(isPinId))) return undefined;
    return {
        sessions: [...new Set(sessions)].slice(-MAX_PINS),
        projects: [...new Set(projects ?? [])].slice(-MAX_PINS),
    };
}

function toggled(list: readonly string[], id: string): readonly string[] {
    if (list.includes(id)) return list.filter((pinned) => pinned !== id);
    return [...list, id].slice(-MAX_PINS);
}

// A new pin goes last; past the cap the oldest pin is dropped.
export function togglePin(pins: SavedPins, id: string): SavedPins {
    return { ...pins, sessions: toggled(pins.sessions, id) };
}

export function toggleProjectPin(pins: SavedPins, id: string): SavedPins {
    return { ...pins, projects: toggled(pins.projects, id) };
}

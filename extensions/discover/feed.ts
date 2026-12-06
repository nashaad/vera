export interface DiscoverPick {
    readonly role: string;
    readonly model: string;
    readonly blurb: string;
}

export interface DiscoverPoint {
    readonly id: string;
    readonly name: string;
    readonly maker: string;
    readonly score: number;
    readonly costPerTask: number;
    readonly timePerTask: number;
    readonly note: string;
}

export interface DiscoverPost {
    readonly title: string;
    readonly date: string;
    readonly picks: readonly DiscoverPick[];
    readonly points: readonly DiscoverPoint[];
}

const MAX_TEXT = 500;
const MAX_POSTS = 100;
const MAX_POINTS = 500;

function text(value: unknown): value is string {
    return typeof value === "string" && value.length > 0 && value.length <= MAX_TEXT;
}

function record(value: unknown): Record<string, unknown> | undefined {
    return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function pick(value: unknown): DiscoverPick | undefined {
    const row = record(value);
    if (row === undefined || !text(row.role) || !text(row.model) || !text(row.blurb)) return undefined;
    return { role: row.role, model: row.model, blurb: row.blurb };
}

function point(value: unknown): DiscoverPoint | undefined {
    const row = record(value);
    if (row === undefined || !text(row.id) || !text(row.name) || !text(row.maker) || !text(row.note)
        || typeof row.score !== "number" || !Number.isFinite(row.score)
        || typeof row.costPerTask !== "number" || !Number.isFinite(row.costPerTask) || row.costPerTask < 0
        || typeof row.timePerTask !== "number" || !Number.isFinite(row.timePerTask) || row.timePerTask < 0) return undefined;
    return { id: row.id, name: row.name, maker: row.maker, score: row.score, costPerTask: row.costPerTask, timePerTask: row.timePerTask, note: row.note };
}

export function parseFeed(value: unknown): readonly DiscoverPost[] | undefined {
    const root = record(value);
    if (root === undefined || !Array.isArray(root.posts) || root.posts.length > MAX_POSTS) return undefined;
    const posts: DiscoverPost[] = [];
    for (const value of root.posts) {
        const row = record(value);
        if (row === undefined || !text(row.title) || !text(row.date) || !Array.isArray(row.picks)
            || row.picks.length > MAX_POINTS || !Array.isArray(row.points) || row.points.length > MAX_POINTS) return undefined;
        const picks = row.picks.map(pick);
        const points = row.points.map(point);
        if (picks.some((entry) => entry === undefined) || points.some((entry) => entry === undefined)) return undefined;
        posts.push({ title: row.title, date: row.date, picks: picks as DiscoverPick[], points: points as DiscoverPoint[] });
    }
    return posts;
}

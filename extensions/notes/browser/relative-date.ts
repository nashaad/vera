const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function startOfDay(time: number): number {
    const day = new Date(time);
    day.setHours(0, 0, 0, 0);
    return day.getTime();
}

export function relativeDate(time: number, now = Date.now()): string {
    const age = now - time;
    if (age < MINUTE) return "Just now";
    if (age < HOUR) return `${Math.floor(age / MINUTE)} min ago`;
    const today = startOfDay(now);
    if (time >= today) return `${Math.floor(age / HOUR)} h ago`;
    const days = Math.round((today - startOfDay(time)) / (24 * HOUR));
    if (days === 1) return "Yesterday";
    const date = new Date(time);
    if (days < 7) return date.toLocaleDateString(undefined, { weekday: "short" });
    const sameYear = date.getFullYear() === new Date(now).getFullYear();
    return date.toLocaleDateString(undefined, sameYear ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" });
}

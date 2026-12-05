import { expect, test } from "bun:test";
import { relativeDate } from "../../../extensions/notes/browser/relative-date.ts";

test("relative dates step from minutes to hours, yesterday, weekday and date", () => {
    const now = new Date(2026, 11, 4, 15, 0).getTime();
    const at = (...parts: [number, number, number, number, number]) => relativeDate(new Date(...parts).getTime(), now);
    expect(relativeDate(now - 20_000, now)).toBe("Just now");
    expect(relativeDate(now - 5 * 60_000, now)).toBe("5 min ago");
    expect(at(2026, 11, 4, 0, 30)).toBe("14 h ago");
    expect(at(2026, 11, 3, 23, 59)).toBe("Yesterday");
    expect(at(2026, 10, 30, 9, 0)).toBe(new Date(2026, 10, 30).toLocaleDateString(undefined, { weekday: "short" }));
    expect(at(2026, 10, 20, 9, 0)).toBe(new Date(2026, 10, 20).toLocaleDateString(undefined, { month: "short", day: "numeric" }));
    expect(at(2025, 10, 20, 9, 0)).toBe(new Date(2025, 10, 20).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }));
});

import { ArcStoreError } from "./errors.ts";

export interface ParseDueOptions {
    now: Date;
    timeZone: string;
}

interface WallTime {
    year: number;
    month: number;
    day: number;
    hour: number;
    minute: number;
    second: number;
    millisecond: number;
}

const weekdays: Record<string, number> = {
    sunday: 0,
    monday: 1,
    tuesday: 2,
    wednesday: 3,
    thursday: 4,
    friday: 5,
    saturday: 6,
};

function invalidDue(input: string): ArcStoreError {
    return new ArcStoreError("invalid_request", `Invalid due date: ${input}`);
}

function dueLimit(): ArcStoreError {
    return new ArcStoreError("invalid_request", "Due date exceeds the year 9999 UTC limit");
}

function utcTime(wall: WallTime): number {
    const date = new Date(0);
    date.setUTCFullYear(wall.year, wall.month - 1, wall.day);
    date.setUTCHours(wall.hour, wall.minute, wall.second, wall.millisecond);
    return date.getTime();
}

function wallAt(instant: number, formatter: Intl.DateTimeFormat): WallTime {
    const parts = formatter.formatToParts(new Date(instant));
    const part = (name: string): string => parts.find(item => item.type === name)?.value ?? "";
    const year = Number(part("year"));
    return {
        year: part("era") === "BC" ? 1 - year : year,
        month: Number(part("month")),
        day: Number(part("day")),
        hour: Number(part("hour")),
        minute: Number(part("minute")),
        second: Number(part("second")),
        millisecond: ((instant % 1000) + 1000) % 1000,
    };
}

function instantAt(wall: WallTime, formatter: Intl.DateTimeFormat): number {
    const target = utcTime(wall);
    const offsets = new Set<number>();
    for (const days of [-2, -1, 0, 1, 2]) {
        const sample = target + days * 86_400_000;
        offsets.add(utcTime(wallAt(sample, formatter)) - sample);
    }
    let earlier: number | null = null;
    let shifted: number | null = null;
    let shift = Infinity;
    for (const offset of offsets) {
        const candidate = target - offset;
        const actual = utcTime(wallAt(candidate, formatter));
        if (actual === target && (earlier === null || candidate < earlier)) {
            earlier = candidate;
        }
        if (actual > target && (actual - target < shift || (actual - target === shift && (shifted === null || candidate < shifted)))) {
            shifted = candidate;
            shift = actual - target;
        }
    }
    if (earlier !== null) return earlier;
    if (shifted !== null) return shifted;
    throw new RangeError("Local time is outside the supported range");
}

function dateYear(value: string, input: string): number {
    if (value.length > 4 && value.startsWith("0")) throw invalidDue(input);
    // The last four digits preserve the year modulo 400 for leap-year validation.
    return Number(value.length > 6 ? value.slice(-4) : value);
}

function validDate(year: number, month: number, day: number): boolean {
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    return month >= 1 && month <= 12 && day >= 1 && day <= days[month - 1]!;
}

function addCalendar(wall: WallTime, days: number, years = 0): WallTime {
    const date = new Date(utcTime(wall));
    date.setUTCFullYear(date.getUTCFullYear() + years);
    date.setUTCDate(date.getUTCDate() + days);
    return {
        year: date.getUTCFullYear(),
        month: date.getUTCMonth() + 1,
        day: date.getUTCDate(),
        hour: date.getUTCHours(),
        minute: date.getUTCMinutes(),
        second: date.getUTCSeconds(),
        millisecond: date.getUTCMilliseconds(),
    };
}

function endOfDay(wall: WallTime): WallTime {
    return { ...wall, hour: 23, minute: 59, second: 59, millisecond: 0 };
}

function iso(instant: number): string {
    const date = new Date(instant);
    if (instant < Date.parse("0000-01-01T00:00:00.000Z")) {
        throw new ArcStoreError("invalid_request", "Due date precedes the year 0000 UTC limit");
    }
    if (instant > Date.parse("9999-12-31T23:59:59.999Z")) throw dueLimit();
    return date.toISOString();
}

export function parseDue(input: string, options: ParseDueOptions): string | null {
    if (typeof input !== "string") throw invalidDue(String(input));
    if (!options || !(options.now instanceof Date) || !Number.isFinite(options.now.getTime()) || typeof options.timeZone !== "string") {
        throw new ArcStoreError("invalid_request", "Invalid due date clock or time zone");
    }
    const trimmed = input.trim();
    const value = trimmed.toLowerCase();
    try {
        const formatter = new Intl.DateTimeFormat("en-US", {
            calendar: "gregory",
            numberingSystem: "latn",
            timeZone: options.timeZone,
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
            era: "short",
            hourCycle: "h23",
        });
        if (value === "" || value === "none" || value === "clear") return null;
        const current = options.now.getTime();
        const relative = /^(?:in\s+)?(\d+)\s*(minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|wks?|w|years?|yrs?|y)(?:\s+from\s+now)?$/.exec(value);
        if (relative) {
            const amount = Number(relative[1]);
            const unit = relative[2]!;
            if (!Number.isSafeInteger(amount)) {
                if (unit.startsWith("y")) throw dueLimit();
                throw invalidDue(input);
            }
            if (unit.startsWith("m")) return iso(current + amount * 60_000);
            if (unit.startsWith("h")) return iso(current + amount * 3_600_000);
            const wall = wallAt(current, formatter);
            const years = unit.startsWith("y") ? amount : 0;
            const days = unit.startsWith("w") ? amount * 7 : unit.startsWith("d") ? amount : 0;
            const result = addCalendar(wall, days, years);
            if (!Number.isFinite(result.year)) throw dueLimit();
            return iso(instantAt(result, formatter));
        }
        const isWeekday = Object.hasOwn(weekdays, value);
        if (value === "today" || value === "tomorrow" || value === "next week" || isWeekday) {
            const wall = wallAt(current, formatter);
            let days = value === "tomorrow" ? 1 : value === "next week" ? 7 : 0;
            if (isWeekday) {
                const weekday = new Date(utcTime(wall)).getUTCDay();
                days = (weekdays[value]! - weekday + 7) % 7 || 7;
            }
            return iso(instantAt(endOfDay(addCalendar(wall, days)), formatter));
        }
        const local = /^(\d{4,})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}))?$/.exec(value);
        if (local) {
            const year = dateYear(local[1]!, input);
            const month = Number(local[2]);
            const day = Number(local[3]);
            const hour = local[4] === undefined ? 23 : Number(local[4]);
            const minute = local[5] === undefined ? 59 : Number(local[5]);
            if (!validDate(year, month, day) || hour > 23 || minute > 59) throw invalidDue(input);
            if (local[1]!.length > 6 || year >= 10001) throw dueLimit();
            const second = local[4] === undefined ? 59 : 0;
            return iso(instantAt({ year, month, day, hour, minute, second, millisecond: 0 }, formatter));
        }
        const full = /^(\d{4,})-(\d{2})-(\d{2})t(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(z|[+-]\d{2}:\d{2})?$/.exec(value);
        if (full) {
            const year = dateYear(full[1]!, input);
            const month = Number(full[2]);
            const day = Number(full[3]);
            const hour = Number(full[4]);
            const minute = Number(full[5]);
            const second = Number(full[6] ?? "0");
            if (!validDate(year, month, day) || hour > 23 || minute > 59 || second > 59) {
                throw invalidDue(input);
            }
            const offset = full[8];
            if (offset && offset !== "z" && (Number(offset.slice(1, 3)) > 23 || Number(offset.slice(4, 6)) > 59)) throw invalidDue(input);
            if (full[1]!.length > 6 || year >= 10001) throw dueLimit();
            if (offset) {
                const milliseconds = Number((full[7] ?? "").slice(0, 3).padEnd(3, "0"));
                const minutes = offset === "z" ? 0 : (Number(offset.slice(1, 3)) * 60 + Number(offset.slice(4, 6))) * (offset[0] === "+" ? 1 : -1);
                return iso(utcTime({ year, month, day, hour, minute, second, millisecond: milliseconds }) - minutes * 60_000);
            }
            const millisecond = Number((full[7] ?? "").slice(0, 3).padEnd(3, "0"));
            return iso(instantAt({ year, month, day, hour, minute, second, millisecond }, formatter));
        }
        throw invalidDue(input);
    } catch (error) {
        if (error instanceof ArcStoreError) throw error;
        if (error instanceof RangeError) throw invalidDue(input);
        throw error;
    }
}

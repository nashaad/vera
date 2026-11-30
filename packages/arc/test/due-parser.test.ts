import { expect, test } from "bun:test";
import { parseDue } from "@vera/arc/due";
import { ArcStoreError } from "../src/errors.ts";
import { parseDue as parseDueFromIndex } from "../src/index.ts";

const now = new Date("2026-03-07T17:30:00.000Z");

interface DueCase {
    input: string;
    utc: string;
    newYork: string;
}

const cases: DueCase[] = [
    { input: "1d", utc: "2026-03-08T17:30:00.000Z", newYork: "2026-03-08T16:30:00.000Z" },
    { input: "3 days", utc: "2026-03-10T17:30:00.000Z", newYork: "2026-03-10T16:30:00.000Z" },
    { input: "in 2 weeks", utc: "2026-03-21T17:30:00.000Z", newYork: "2026-03-21T16:30:00.000Z" },
    { input: "1w from now", utc: "2026-03-14T17:30:00.000Z", newYork: "2026-03-14T16:30:00.000Z" },
    { input: "4h", utc: "2026-03-07T21:30:00.000Z", newYork: "2026-03-07T21:30:00.000Z" },
    { input: "45m", utc: "2026-03-07T18:15:00.000Z", newYork: "2026-03-07T18:15:00.000Z" },
    { input: "1y", utc: "2027-03-07T17:30:00.000Z", newYork: "2027-03-07T17:30:00.000Z" },
    { input: "today", utc: "2026-03-07T23:59:59.000Z", newYork: "2026-03-08T04:59:59.000Z" },
    { input: "tomorrow", utc: "2026-03-08T23:59:59.000Z", newYork: "2026-03-09T03:59:59.000Z" },
    { input: "next week", utc: "2026-03-14T23:59:59.000Z", newYork: "2026-03-15T03:59:59.000Z" },
    { input: "sunday", utc: "2026-03-08T23:59:59.000Z", newYork: "2026-03-09T03:59:59.000Z" },
    { input: "monday", utc: "2026-03-09T23:59:59.000Z", newYork: "2026-03-10T03:59:59.000Z" },
    { input: "tuesday", utc: "2026-03-10T23:59:59.000Z", newYork: "2026-03-11T03:59:59.000Z" },
    { input: "wednesday", utc: "2026-03-11T23:59:59.000Z", newYork: "2026-03-12T03:59:59.000Z" },
    { input: "thursday", utc: "2026-03-12T23:59:59.000Z", newYork: "2026-03-13T03:59:59.000Z" },
    { input: "friday", utc: "2026-03-13T23:59:59.000Z", newYork: "2026-03-14T03:59:59.000Z" },
    { input: "saturday", utc: "2026-03-14T23:59:59.000Z", newYork: "2026-03-15T03:59:59.000Z" },
    { input: "2026-12-01", utc: "2026-12-01T23:59:59.000Z", newYork: "2026-12-02T04:59:59.000Z" },
    { input: "2026-12-01 09:15", utc: "2026-12-01T09:15:00.000Z", newYork: "2026-12-01T14:15:00.000Z" },
    { input: "2026-12-01T09:15:00", utc: "2026-12-01T09:15:00.000Z", newYork: "2026-12-01T14:15:00.000Z" },
    { input: "2026-12-01T09:15:00.125", utc: "2026-12-01T09:15:00.125Z", newYork: "2026-12-01T14:15:00.125Z" },
    { input: "2026-12-01T09:15:00Z", utc: "2026-12-01T09:15:00.000Z", newYork: "2026-12-01T09:15:00.000Z" },
    { input: "2026-12-01T09:15:00+02:00", utc: "2026-12-01T07:15:00.000Z", newYork: "2026-12-01T07:15:00.000Z" },
];

test("@core due parser interprets the supported grammar in each time zone", () => {
    for (const item of cases) {
        expect(parseDue(item.input, { now, timeZone: "UTC" })).toBe(item.utc);
        expect(parseDue(item.input, { now, timeZone: "America/New_York" })).toBe(item.newYork);
    }
});

test("@core due parser clears empty input and rejects invalid dates", () => {
    for (const timeZone of ["UTC", "America/New_York"]) {
        for (const input of ["", "  ", "none", "clear", " CLEAR "]) {
            expect(parseDue(input, { now, timeZone })).toBeNull();
        }
        for (const input of ["soon", "next quarter", "3x", "2026-13-45", "d", "2026-02-30", "2026-12-01 25:00", "2026-02-30T09:15:00Z"]) {
            try {
                parseDue(input, { now, timeZone });
                throw new Error(`Accepted invalid input: ${input}`);
            } catch (error) {
                expect(error).toBeInstanceOf(ArcStoreError);
                expect((error as ArcStoreError).code).toBe("invalid_request");
            }
        }
    }
});

test("@core due parser resolves local clock transitions", () => {
    const timeZone = "America/New_York";
    expect(parseDue("2026-03-08 02:30", { now, timeZone })).toBe("2026-03-08T07:30:00.000Z");
    expect(parseDue("2026-03-08T02:30:00", { now, timeZone })).toBe("2026-03-08T07:30:00.000Z");
    expect(parseDue("2026-11-01 01:30", { now, timeZone })).toBe("2026-11-01T05:30:00.000Z");
    expect(parseDue("1d", { now: new Date("2026-03-07T07:30:00.000Z"), timeZone }))
        .toBe("2026-03-08T07:30:00.000Z");
    expect(parseDue("1d", { now: new Date("2026-10-31T05:30:00.000Z"), timeZone }))
        .toBe("2026-11-01T05:30:00.000Z");
    expect(parseDue("2026-10-04 02:15", { now, timeZone: "Australia/Lord_Howe" }))
        .toBe("2026-10-03T15:45:00.000Z");
    const nearMidnight = new Date("2026-03-08T04:30:00.000Z");
    expect(parseDue("today", { now: nearMidnight, timeZone })).toBe("2026-03-08T04:59:59.000Z");
    expect(parseDue("today", { now: nearMidnight, timeZone: "UTC" })).toBe("2026-03-08T23:59:59.000Z");
});

test("@core due parser preserves milliseconds and handles calendar years", () => {
    const leap = new Date("2028-02-29T12:15:00.123Z");
    expect(parseDue("1y", { now: leap, timeZone: "UTC" })).toBe("2029-03-01T12:15:00.123Z");
    expect(parseDue("45m", { now: leap, timeZone: "UTC" })).toBe("2028-02-29T13:00:00.123Z");
    expect(parseDue("0000-01-01", { now, timeZone: "UTC" })).toBe("0000-01-01T23:59:59.000Z");
    expect(parseDueFromIndex).toBe(parseDue);
});

test("@core due parser rejects UTC instants beyond year 9999", () => {
    const timeZone = "UTC";
    expect(parseDue("9999-12-31T23:59:59Z", { now, timeZone })).toBe("9999-12-31T23:59:59.000Z");
    expect(parseDue("10000-01-01T00:00:00+14:00", { now, timeZone })).toBe("9999-12-31T10:00:00.000Z");
    for (const input of ["9999-12-31T23:59:59-01:00", "1h"]) {
        const clock = input === "1h" ? new Date("9999-12-31T23:30:00.000Z") : now;
        expect(() => parseDue(input, { now: clock, timeZone })).toThrow("year 9999 UTC limit");
    }
    for (const input of ["10000-01-01", "10000-01-01T00:00:00Z", "9999-12-31", "999999-01-01", "999999-01-01T00:00:00+14:00", "999999999999h"]) {
        expect(() => parseDue(input, { now, timeZone: "America/New_York" })).toThrow("year 9999 UTC limit");
    }
    expect(() => parseDue("10000-02-30", { now, timeZone })).toThrow("Invalid due date");
    expect(() => parseDue("999999-02-30", { now, timeZone })).toThrow("Invalid due date");
    expect(() => parseDue("999999-01-01T00:00:00+99:00", { now, timeZone })).toThrow("Invalid due date");
    expect(() => parseDue("1d", { now: new Date("9999-12-31T12:00:00Z"), timeZone })).toThrow("year 9999 UTC limit");
});

test("@core due parser rejects UTC instants before year 0000", () => {
    const timeZone = "UTC";
    expect(parseDue("0000-01-01T00:00:00Z", { now, timeZone })).toBe("0000-01-01T00:00:00.000Z");
    expect(parseDue("0000-01-01T01:00:00+01:00", { now, timeZone })).toBe("0000-01-01T00:00:00.000Z");
    expect(parseDue("0000-01-01 00:00", { now, timeZone })).toBe("0000-01-01T00:00:00.000Z");
    for (const input of ["0000-01-01T00:00:00+01:00", "0000-01-01T00:00:00+02:00", "0000-01-01T00:59:59.999+01:00"]) {
        expect(() => parseDue(input, { now, timeZone })).toThrow("Due date precedes the year 0000 UTC limit");
    }
    expect(() => parseDue("0000-01-01 00:00", { now, timeZone: "Asia/Tokyo" }))
        .toThrow("Due date precedes the year 0000 UTC limit");
    expect(() => parseDue("in 1 minute", { now: new Date("-000001-12-31T23:58:00.000Z"), timeZone }))
        .toThrow("Due date precedes the year 0000 UTC limit");
});

test("@core due parser rejects padded years and reports the limit for large years", () => {
    const timeZone = "UTC";
    for (const input of ["00010-06-01", "001000-06-01 12:00", "0000100-06-01T00:00:00Z"]) {
        expect(() => parseDue(input, { now, timeZone })).toThrow(`Invalid due date: ${input}`);
    }
    for (const input of ["1000000-01-01", "1000000-02-29", "999999999999999999-06-01T00:00:00Z", "in 999999999999999999 years"]) {
        expect(() => parseDue(input, { now, timeZone })).toThrow("Due date exceeds the year 9999 UTC limit");
    }
    expect(() => parseDue("1000001-02-29", { now, timeZone })).toThrow("Invalid due date");
    expect(() => parseDue("1000000-01-01T00:00:00+99:00", { now, timeZone })).toThrow("Invalid due date");
});

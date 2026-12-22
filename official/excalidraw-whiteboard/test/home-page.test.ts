import { describe, expect, test } from "bun:test";
import { madeBy, relativeTime } from "../extension/page";

const NOW = Date.UTC(2026, 11, 21, 12, 0, 0);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

describe("home page labels", () => {
  test("a change under a minute old reads just now", () => {
    expect(relativeTime(NOW, NOW)).toBe("just now");
    expect(relativeTime(NOW - 30_000, NOW)).toBe("just now");
  });

  test("minutes and hours read as short counts", () => {
    expect(relativeTime(NOW - 5 * MINUTE, NOW)).toBe("5 min ago");
    expect(relativeTime(NOW - 59 * MINUTE, NOW)).toBe("59 min ago");
    expect(relativeTime(NOW - 2 * HOUR, NOW)).toBe("2 h ago");
    expect(relativeTime(NOW - 23 * HOUR, NOW)).toBe("23 h ago");
  });

  test("a day or more reads as a date", () => {
    const old = NOW - 3 * 24 * HOUR;
    expect(relativeTime(old, NOW)).toBe(new Date(old).toLocaleDateString());
  });

  test("the author label follows created_by", () => {
    expect(madeBy("agent")).toBe("Made by the agent");
    expect(madeBy("person")).toBe("Made by you");
    expect(madeBy("Ada")).toBe("Made by Ada");
  });
});

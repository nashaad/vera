import { expect, test } from "bun:test";
import { windowsDevHostSocketMatches } from "../scripts/dev-tui.ts";

test("development host accepts only its own Windows pipe", () => {
    const socket = (_home?: string, _platform?: NodeJS.Platform): string => "pipe-for-home";
    expect(windowsDevHostSocketMatches("home", "pipe-for-home", "win32", socket)).toBe(true);
    expect(windowsDevHostSocketMatches("home", "another-pipe", "win32", socket)).toBe(false);
    expect(windowsDevHostSocketMatches("home", "pipe-for-home", "darwin", socket)).toBe(false);
    expect(windowsDevHostSocketMatches("home", "pipe-for-home", "linux", socket)).toBe(false);
});

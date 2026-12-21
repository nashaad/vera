import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// /factory-reset only shows steps. It runs nothing, because the reset stops the host this session talks to.
test("the TUI reset notice says what moves, that nothing is deleted, and to run vera reset after quitting", () => {
    const source = readFileSync(new URL("../../clients/tui/main/submit-prompt.ts", import.meta.url), "utf8");
    const notice = source.slice(source.indexOf('type === "show_reset"'), source.indexOf('type === "run_update"'));
    expect(notice).toContain("chats, settings and logins aside to <home>.reset-<date>");
    expect(notice).toContain("Nothing is deleted");
    expect(notice).toContain("quit this session, then run 'vera reset' in a terminal");
    expect(notice).not.toMatch(/spawn|execFile|Bun\.\$/);
});

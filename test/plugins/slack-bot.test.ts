import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
    clearSlackBotTokens,
    readSlackBotTokens,
    slackBotStatus,
    slackBotTokensPath,
    validateSlackBotTokens,
    writeSlackBotTokens,
} from "../../src/plugins/slack-bot.ts";

const roots: string[] = [];
afterEach(() => {
    while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

function home(): string {
    const root = mkdtempSync(join(tmpdir(), "vera-slack-bot-"));
    roots.push(root);
    return root;
}

test("Vera bot tokens are validated and stored privately under the home", () => {
    const dir = home();
    const botToken = "xoxb-1111-2222-secret";
    const appToken = "xapp-1-A123-4567-secret";

    expect(validateSlackBotTokens({ botToken: "", appToken }).ok).toBe(false);
    expect(validateSlackBotTokens({ botToken: "xoxp-user", appToken }).ok).toBe(false);
    expect(validateSlackBotTokens({ botToken, appToken: "xoxb-wrong" }).ok).toBe(false);

    const saved = writeSlackBotTokens(dir, { botToken, appToken });
    expect(saved.ok).toBe(true);
    expect(readSlackBotTokens(dir)).toMatchObject({ botToken, appToken });
    expect(slackBotStatus(dir)).toMatchObject({ configured: true, botTokenHint: "cret" });
    expect(slackBotStatus(dir).botTokenHint).not.toContain("xoxb-");

    const file = slackBotTokensPath(dir);
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ botToken, appToken });
    if (process.platform !== "win32") {
        expect(statSync(file).mode & 0o777).toBe(0o600);
    }
    expect(readdirSync(join(dir, "machine", "extension-data", "slack-bot"))
        .filter((name) => name.endsWith(".lock"))).toEqual([]);
});

test("clearing removes the tokens and a corrupt file is moved aside", () => {
    const dir = home();
    expect(clearSlackBotTokens(dir)).toBe(false);

    writeSlackBotTokens(dir, {
        botToken: "xoxb-1111-2222-secret",
        appToken: "xapp-1-A123-4567-secret",
    });
    expect(clearSlackBotTokens(dir)).toBe(true);
    expect(readSlackBotTokens(dir)).toBeUndefined();
    expect(slackBotStatus(dir)).toEqual({ configured: false });

    writeFileSync(slackBotTokensPath(dir), "{not json", "utf8");
    expect(readSlackBotTokens(dir)).toBeUndefined();
    expect(readdirSync(join(dir, "machine", "extension-data", "slack-bot"))
        .some((name) => name.includes(".corrupt-"))).toBe(true);
});

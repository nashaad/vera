import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { until } from "../faux-home.mjs";
import { activeCenter, send, startChat } from "./chat.mjs";

const run = promisify(execFile);
const uninstall = fileURLToPath(new URL("../../../../scripts/uninstall.sh", import.meta.url));

function inside(root, path) {
    const part = relative(realpathSync(root), realpathSync(path));
    assert.ok(part !== ".." && !part.startsWith("../") && !isAbsolute(part), `${path} resolves outside the trial`);
}

function paths(ctx) {
    const launcher = join(ctx.userHome, ".local/bin/vera");
    const share = join(ctx.userHome, ".local/share/vera");
    const applications = join(ctx.root, "Applications");
    const backup = join(ctx.root, "backup");
    const record = JSON.parse(readFileSync(join(share, "desktop/installed.json"), "utf8"));
    assert.equal(record.app_path, join(applications, "Vera.app"), "Installed app path differs from the trial app");
    for (const path of [launcher, share, ctx.home, record.app_path, applications, backup, ctx.userHome, ctx.root]) inside(ctx.root, path);
    for (const path of [join(ctx.userHome, ".local"), join(ctx.userHome, ".local/bin"), join(ctx.userHome, ".local/share"), join(share, "desktop"), join(share, "desktop/installed.json")]) inside(ctx.root, path);
    return { launcher, share, app: record.app_path, applications, backup };
}

export default async function journey(ctx) {
    const ci = Object.hasOwn(process.env, "CI");
    const prompt = "The crow hides a golden compass.";
    const reply = "The compass is safe beneath the deck.";
    let provider;
    try {
        provider = await startChat(ctx);
        const chatted = await ctx.step("Finish a chat", async () => {
            provider.enqueue({ userText: prompt, text: reply });
            await send(ctx.page, prompt);
            await ctx.page.getByText(reply, { exact: true }).waitFor({ timeout: 60_000 });
            await until("turn to finish", async () => await activeCenter(ctx.page).locator(".send-button").getAttribute("data-mode") === "send", 60_000);
        });
        if (!chatted) {
            for (const name of ["Stop trial processes", "Validate uninstall paths", "Uninstall", "Verify removal", "Verify backup", "Second uninstall"]) ctx.steps.push({ name, status: "skipped", reason: "The chat did not finish" });
            return;
        }
        const stopped = await ctx.step("Stop trial processes", async () => {
            await ctx.quit();
            await ctx.stopHost();
            await ctx.waitForProcessesToExit();
        });
        if (!stopped) {
            for (const name of ["Validate uninstall paths", "Uninstall", "Verify removal", "Verify backup", "Second uninstall"]) ctx.steps.push({ name, status: "skipped", reason: "Trial processes did not stop" });
            return;
        }
        const backup = join(ctx.root, "backup");
        mkdirSync(backup);
        const validated = await ctx.step("Validate uninstall paths", async () => { paths(ctx); });
        if (!validated) {
            for (const name of ["Uninstall", "Verify removal", "Verify backup", "Second uninstall"]) ctx.steps.push({ name, status: "skipped", reason: "Uninstall paths did not pass validation" });
            return;
        }
        const p = paths(ctx);
        const startup = join(ctx.userHome, ".zshrc");
        const sentinel = join(ctx.userHome, "crow-keepsake.txt");
        const before = "# crow before\n";
        const after = "# crow after\n";
        const bin = join(ctx.userHome, ".local/bin");
        const block = `# Added by the Vera installer\ncase ":$PATH:" in\n    *":${bin}:"*) ;;\n    *) export PATH="${bin}:$PATH" ;;\nesac\n# End of Vera installer PATH\n`;
        writeFileSync(startup, before + block + after);
        writeFileSync(sentinel, "The crow keeps this.\n");
        const shimDir = join(ctx.root, "shim");
        mkdirSync(shimDir);
        const shimLog = join(ctx.root, "osascript.log");
        if (!ci) {
            writeFileSync(join(shimDir, "osascript"), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${shimLog}'\n`, { mode: 0o755 });
            rmSync(p.launcher);
            writeFileSync(p.launcher, `#!/bin/sh\n[ "$#" = 3 ] && [ "$1" = host ] && [ "$2" = stop ] && [ "$3" = --yes ] && [ "$VERA_HOME" = '${ctx.home}' ] || exit 1\nprintf '%s\\n' 'No resident Vera host is running.'\n`, { mode: 0o755 });
            ctx.steps.push({ name: "Stop host through the launcher", status: "skipped", reason: "Runs only in CI" });
            ctx.steps.push({ name: "Quit through AppleScript", status: "skipped", reason: "Runs only in CI" });
        }
        const env = {
            HOME: ctx.userHome, TMPDIR: ctx.root, VERA_HOME: ctx.home, VERA_UNINSTALL: "yes",
            VERA_INSTALL_APPLICATIONS: p.applications, VERA_UNINSTALL_BACKUP_DIR: p.backup,
            PATH: `${shimDir}:/usr/bin:/bin:/usr/sbin:/sbin`,
            ...(ci ? { CI: process.env.CI } : {}),
        };
        let output = "";
        const removed = await ctx.step("Uninstall", async () => {
            paths(ctx);
            await ctx.waitForProcessesToExit();
            const result = await run("/bin/sh", [uninstall], { cwd: ctx.root, env, timeout: 60_000, maxBuffer: 1024 * 1024 });
            output = result.stdout;
            assert.match(output, /Vera was uninstalled\./);
            if (!ci) assert.ok(readFileSync(shimLog, "utf8").includes(p.app), "AppleScript stand-in did not receive the app path");
        });
        if (!removed) {
            for (const name of ["Verify removal", "Verify backup", "Second uninstall"]) ctx.steps.push({ name, status: "skipped", reason: "Uninstall did not complete" });
            return;
        }
        if (ci) {
            ctx.steps.push({ name: "Stop host through the launcher", status: "pass" });
            ctx.steps.push({ name: "Quit through AppleScript", status: "pass" });
        }
        await ctx.step("Verify removal", async () => {
            for (const path of [p.launcher, p.share, p.app, ctx.home]) {
                let present = true;
                try { lstatSync(path); } catch (error) { if (error.code === "ENOENT") present = false; else throw error; }
                assert.equal(present, false, `${path} remains`);
            }
            assert.equal(readFileSync(startup, "utf8"), before + after);
            assert.equal(readFileSync(sentinel, "utf8"), "The crow keeps this.\n");
        });
        await ctx.step("Verify backup", async () => {
            const archives = readdirSync(p.backup).filter((name) => /^vera-backup-.*\.tar\.gz$/.test(name));
            assert.equal(archives.length, 1, "Expected one backup archive");
            const archive = join(p.backup, archives[0]);
            assert.equal(statSync(archive).mode & 0o777, 0o600);
            const listing = await run("/usr/bin/tar", ["-tzf", archive], { cwd: ctx.root, env });
            for (const entry of listing.stdout.split("\n").filter(Boolean)) assert.ok(!entry.startsWith("/") && !entry.split("/").includes(".."), `Unsafe backup entry ${entry}`);
            const extracted = join(ctx.root, "extracted");
            mkdirSync(extracted);
            await run("/usr/bin/tar", ["-xzf", archive, "-C", extracted], { cwd: ctx.root, env });
            const logs = join(extracted, ".vera/runtime/sessions");
            const texts = readdirSync(logs).filter((name) => name.endsWith(".jsonl")).map((name) => readFileSync(join(logs, name), "utf8"));
            assert.ok(texts.some((text) => text.includes(prompt) && text.includes(reply)), "Backup lacks the finished chat");
        });
        await ctx.step("Second uninstall", async () => {
            const result = await run("/bin/sh", [uninstall], { cwd: ctx.root, env, timeout: 60_000, maxBuffer: 1024 * 1024 });
            assert.match(result.stdout, /Vera was uninstalled\./);
            assert.equal(readFileSync(startup, "utf8"), before + after);
            assert.equal(readFileSync(sentinel, "utf8"), "The crow keeps this.\n");
        });
    } finally {
        if (provider) await provider.close();
    }
}

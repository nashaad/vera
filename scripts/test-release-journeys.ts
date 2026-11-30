#!/usr/bin/env bun
import { appendFileSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { build, serve } from "./update-rehearsal.ts";
import { compareVersions, isReleaseVersion } from "../src/release/version.ts";
import { usableDesktopVersions } from "./journey-feed.ts";
import { j9StepNames } from "../clients/desktop/test/journeys/j9-steps.mjs";

const journeys = ["j1", "j2", "j3", "j4", "j5", "j6", "j7", "j8", "j9", "j10"];

interface Options {
    feed?: string;
    only?: string[];
    version?: string;
    report?: string;
}

function options(args: string[]): Options {
    const result: Options = {};
    for (let i = 0; i < args.length; i += 1) {
        const flag = args[i];
        const value = args[++i];
        if (!value || value.startsWith("--")) throw new Error(`Missing value for ${flag}`);
        if (flag === "--feed") result.feed = resolve(value);
        else if (flag === "--only") result.only = value.toLowerCase().split(",");
        else if (flag === "--version") result.version = value.replace(/^v/, "");
        else if (flag === "--report") {
            if (!isAbsolute(value)) throw new Error("Report directory must be an absolute path");
            result.report = resolve(value);
        }
        else throw new Error(`Unknown option: ${flag}`);
    }
    const unknown = result.only?.find((item) => !journeys.includes(item));
    if (unknown !== undefined) throw new Error(`Unknown journey ${unknown}; known journeys: ${journeys.join(", ")}`);
    return result;
}

function reportDirectory(path?: string): string {
    if (!path) return mkdtempSync(join(tmpdir(), "vera-journey-report-"));
    try {
        const stat = lstatSync(path);
        if (!stat.isDirectory()) throw new Error(`Report path is not a directory: ${path}`);
        if (readdirSync(path).length) throw new Error(`Report directory is not empty: ${path}`);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        mkdirSync(path, { recursive: true, mode: 0o700 });
    }
    return path;
}

function message(error: unknown): string {
    return error instanceof Error ? error.stack ?? error.message : String(error);
}

async function main(): Promise<void> {
    if (process.platform !== "darwin") {
        console.log("Release journeys require macOS; skipped.");
        return;
    }
    const opts = options(process.argv.slice(2));
    const reportDir = reportDirectory(opts.report);
    console.log(`Report: ${reportDir}`);
    const feedDir = opts.feed ?? join(reportDir, "feed");
    if (!opts.feed) {
        await build(feedDir, "0.9.1", "0.9.2", {
            linux: false, newerWithoutDesktop: false, noDesktop: false, newerShell: false,
        });
    }
    const versions = readdirSync(feedDir).filter((item) => item.startsWith("v") && isReleaseVersion(item.slice(1)))
        .map((item) => item.slice(1)).sort((a, b) => compareVersions(b, a));
    const version = opts.version ?? versions[0];
    if (!version || !versions.includes(version)) throw new Error(`Version not in feed: ${version ?? "none"}`);
    let server: ReturnType<typeof serve> | undefined;
    const lines: string[] = [];
    let failed = false;
    let interrupted = false;
    let notifyInterrupt: (() => void) | undefined;
    const interrupt = new Promise<never>((_, reject) => { notifyInterrupt = () => reject(new Error("Interrupted")); });
    void interrupt.catch(() => {});
    const onInterrupt = () => {
        if (interrupted) return;
        interrupted = true;
        notifyInterrupt?.();
    };
    process.on("SIGINT", onInterrupt);
    process.on("SIGTERM", onInterrupt);
    let packageChecked = false;
    let preflightSkipped = 0;
    const selectedCount = journeys.filter((id) => !opts.only || opts.only.includes(id)).length;
    function record(name: string, status: string, start: number, reason = ""): void {
        const line = `${status.toUpperCase()} ${name} ${((Date.now() - start) / 1000).toFixed(1)}s${reason ? `: ${reason.replace(/\s+/g, " ")}` : ""}`;
        lines.push(line);
        appendFileSync(join(reportDir, "report.txt"), `${line}\n`);
        console.log(line);
    }
    try {
        const { createJourney, scanPackage } = await import("../clients/desktop/test/journeys/harness.mjs");
        for (const id of journeys) {
            if (opts.only && !opts.only.includes(id)) continue;
            const start = Date.now();
            if (interrupted) {
                record(id, "skipped", start, "Interrupted");
                continue;
            }
            let ctx: Awaited<ReturnType<typeof createJourney>> | undefined;
            const errors: string[] = [];
            try {
                const desktop = id === "j9" ? usableDesktopVersions(feedDir, versions) : { versions, builds: {} };
                if (id === "j9" && desktop.versions.length < 2) {
                    const reason = "Fewer than two compatible desktop releases in the feed";
                    for (const step of j9StepNames) record(`${id} ${step}`, "skipped", start, reason);
                    record(id, "skipped", start, reason);
                    preflightSkipped += 1;
                    continue;
                }
                server ??= serve(feedDir, ["--port", "0"]);
                const feed = `http://127.0.0.1:${server.port}`;
                const selectedVersion = id === "j9" ? desktop.versions[1] : version;
                ctx = await createJourney({ feed, version: selectedVersion, versions: desktop.versions, builds: desktop.builds, reportDir, id, recordStep: (step: { name: string; status: string; start: number; reason?: string }) => {
                    if (interrupted && step.status === "fail") { step.status = "skipped"; step.reason = "Interrupted"; }
                    record(`${id} ${step.name}`, step.status, step.start, step.reason);
                } });
                await ctx.install();
                if (interrupted) throw new Error("Interrupted");
                if (!packageChecked) {
                    const packageStart = Date.now();
                    try {
                        const findings = await scanPackage(ctx);
                        if (findings.length) {
                            failed = true;
                            record("package", "fail", packageStart, findings.join("; "));
                        } else record("package", "pass", packageStart);
                    } catch (error) {
                        failed = true;
                        record("package", "fail", packageStart, message(error));
                    }
                    packageChecked = true;
                }
                const journey = await import(`../clients/desktop/test/journeys/${id}.mjs`);
                await Promise.race([journey.default(ctx), interrupt]);
            } catch (error) {
                if (!interrupted) errors.push(message(error));
            } finally {
                if (ctx) {
                    try { errors.push(...await ctx.checkWatch()); }
                    catch (error) { errors.push(`watch: ${message(error)}`); }
                    try { errors.push(...await ctx.audit()); }
                    catch (error) { errors.push(`process audit: ${message(error)}`); }
                    for (const step of ctx.steps) {
                        if (step.status === "fail") errors.push(`${step.name}: ${step.reason ?? "failed"}`);
                    }
                    for (const note of ctx.notes) {
                        const text = String(note);
                        const kind = text.startsWith("Expected:") ? "expected" : text.includes("non-loopback") ? "network" : "note";
                        record(`${id} ${kind}`, "note", start, note);
                    }
                }
                if (ctx && errors.length && ctx.page) {
                    try { writeFileSync(join(reportDir, `${id}-page.txt`), await ctx.page.locator("body").innerText()); }
                    catch (error) { errors.push(`page text: ${message(error)}`); }
                    try { await ctx.page.screenshot({ path: join(reportDir, `${id}.png`) }); }
                    catch (error) { errors.push(`screenshot: ${message(error)}`); }
                }
                if (ctx) {
                    try { await ctx.cleanup(); }
                    catch (error) { errors.push(`cleanup: ${message(error)}`); }
                }
            }
            if (interrupted && !errors.length) {
                record(id, "skipped", start, "Interrupted");
            } else if (errors.length) {
                failed = true;
                writeFileSync(join(reportDir, `${id}.log`), `${errors.join("\n\n")}\n`);
                record(id, "fail", start, errors.join("; "));
            } else if (ctx?.steps.length && ctx.steps.every((step: { status: string }) => step.status === "skipped")) {
                record(id, "skipped", start, ctx.steps[0].reason ?? "All steps skipped");
            } else record(id, "pass", start);
        }
        if (!packageChecked) {
            if (preflightSkipped === selectedCount && !failed && !interrupted) record("package", "skipped", Date.now(), "All selected journeys were skipped before installation");
            else {
                failed = true;
                record("package", "fail", Date.now(), "No installed release was available to scan");
            }
        }
    } finally {
        if (server) await server.stop(true);
        process.off("SIGINT", onInterrupt);
        process.off("SIGTERM", onInterrupt);
        writeFileSync(join(reportDir, "report.txt"), `${lines.join("\n")}\n`);
    }
    if (interrupted) process.exitCode = 130;
    else if (failed) process.exitCode = 1;
}

try {
    await main();
} catch (error) {
    console.error(message(error));
    process.exitCode = 1;
}

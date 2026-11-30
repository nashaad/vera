import { constants, existsSync } from "node:fs";
import { open, opendir, lstat } from "node:fs/promises";
import { join, relative } from "node:path";
import { StringDecoder } from "node:string_decoder";

const MAX_FILES = 100_000;
const MAX_BYTES = 512 * 1024 * 1024;
const MAX_FINDINGS = 500;
const MAX_LINE = 8192;
const BUILD_PATH = /(?:\/private\/tmp\/[^\s"'`<>\x00]*vera-rehearsal-build-[^\s"'`<>\x00]*|\/Users\/runner\/work\/[^\s"'`<>\x00]*|\/Users\/[^/\s"'`<>\x00]+\/Projects\/[^\s"'`<>\x00]*|\/(?:private\/)?tmp\/[^\s"'`<>\x00]*(?:vera-rehearsal-build-|vera-release|release-build)[^\s"'`<>\x00]*)(?:\/src\b|\/dist\b|\/build\b)/i;
const LOG_ERROR = /\b(?:error|fatal|crash(?:ed)?|uncaught|unhandled|segmentation fault)\b/i;

function add(findings, text) {
    if (findings.length < MAX_FINDINGS) findings.push(text.slice(0, 1200));
    else if (findings.length === MAX_FINDINGS) findings.push("Finding limit reached; further findings omitted");
}

export async function scanTree(root, mode) {
    const findings = [];
    let files = 0;
    let bytes = 0;
    let stopped = false;
    async function visit(path, depth, retry = 0) {
        if (stopped) return;
        if (depth > 64) {
            add(findings, `Scan depth limit reached: ${relative(root, path)}`);
            return;
        }
        let stat;
        try {
            stat = await lstat(path);
        } catch (error) {
            if (mode !== "logs" || error.code !== "ENOENT") add(findings, `Cannot inspect ${path}: ${error.message}`);
            return;
        }
        if (stat.isSymbolicLink()) {
            if (mode === "package" && path.endsWith(".cjs")) add(findings, `Cannot scan symbolic link: ${relative(root, path)}`);
            return;
        }
        if (stat.isDirectory()) {
            try {
                const dir = await opendir(path);
                for await (const entry of dir) {
                    if (stopped) break;
                    if (mode === "logs" && path === join(root, "machine") && entry.name === "env") continue;
                    await visit(join(path, entry.name), depth + 1);
                }
            } catch (error) {
                if (mode !== "logs" || error.code !== "ENOENT") add(findings, `Cannot scan ${path}: ${error.message}`);
            }
            return;
        }
        if (!stat.isFile()) return;
        if (mode === "logs" && !/(?:\.log(?:\.\d+)?|\.jsonl|\.ndjson)$/i.test(path)) return;
        if (++files > MAX_FILES) {
            add(findings, `Scan file limit reached under ${root}`);
            stopped = true;
            return;
        }
        let handle;
        try {
            handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
            const opened = await handle.stat();
            if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino) {
                const error = new Error("file changed during scan");
                error.code = "FILE_CHANGED";
                throw error;
            }
            const decoder = new StringDecoder("utf8");
            const buffer = Buffer.allocUnsafe(64 * 1024);
            let carry = "";
            let position = 0;
            while (true) {
                if (bytes >= MAX_BYTES) {
                    add(findings, `Scan byte limit reached under ${root}`);
                    stopped = true;
                    break;
                }
                const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, MAX_BYTES - bytes), position);
                if (!bytesRead) break;
                position += bytesRead;
                bytes += bytesRead;
                const text = carry + decoder.write(buffer.subarray(0, bytesRead));
                const lines = text.split(/\r?\n/);
                carry = lines.pop().slice(-MAX_LINE);
                for (const line of lines) inspect(line);
                if (mode === "package") inspect(carry);
            }
            inspect(carry + decoder.end());
        } catch (error) {
            if (mode === "logs" && error.code === "FILE_CHANGED" && retry === 0) await visit(path, depth, 1);
            else if (mode !== "logs" || error.code !== "ENOENT") add(findings, `Cannot read ${path}: ${error.message}`);
        } finally {
            await handle?.close();
        }
        function inspect(line) {
            const build = line.match(BUILD_PATH);
            if (build) add(findings, `Build path in ${relative(root, path)}: ${build[0]}${mode === "package" && existsSync(build[0]) ? " (exists on this machine)" : ""}`);
            else if (mode === "logs" && LOG_ERROR.test(line)) add(findings, `Log error in ${relative(root, path)}: ${line.trim().slice(0, 800)}`);
        }
    }
    await visit(root, 0);
    return [...new Set(findings)];
}

export async function scanPackage(ctx) {
    return scanTree(join(ctx.userHome, ".local", "share", "vera", "desktop"), "package");
}

export function createWatch(ctx) {
    const pending = [];
    const pages = new Set();
    const seenLogs = new Set();
    return {
        async attach(page) {
            if (pages.has(page)) return;
            pages.add(page);
            page.on("pageerror", (error) => add(pending, `Page error: ${error.message}`));
            page.on("crash", () => add(pending, "Page crashed"));
            page.on("console", (message) => {
                if (message.type() === "error") add(pending, `Console error: ${message.text()}`);
            });
            const install = () => {
                if (window.__veraJourneyWatch) return;
                const queue = [];
                const selector = '[role="alert"], .defaults-notice, .toast[data-tone="danger"], .toast[data-kind="error"], [data-tone="danger"], .session-notice-error, .subagent-error, .provider-wizard-error, .model-settings-error, .diff-error, .view-error';
                const seen = new WeakMap();
                const record = (element) => {
                    const text = (element.textContent || "").trim().replace(/\s+/g, " ").slice(0, 1000);
                    if (!text || seen.get(element) === text) return;
                    seen.set(element, text);
                    if (queue.length < 500) queue.push(`Notice: ${text}`);
                    else if (queue.length === 500) queue.push("Notice limit reached; further notices omitted");
                };
                const inspect = (node) => {
                    const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
                    if (!element) return;
                    const parent = element.closest(selector);
                    if (parent) record(parent);
                    if (element.matches(selector)) record(element);
                    for (const child of element.querySelectorAll(selector)) record(child);
                    if ((element.textContent || "").includes("The task stopped without answering.")) {
                        if (element.childElementCount === 0) record(element);
                    }
                };
                const observer = new MutationObserver((mutations) => {
                    for (const mutation of mutations) {
                        if (mutation.type === "childList") {
                            for (const node of mutation.addedNodes) inspect(node);
                        } else inspect(mutation.target);
                    }
                });
                observer.observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["class", "role", "data-tone", "data-kind"] });
                window.__veraJourneyWatch = { drain: () => queue.splice(0) };
                if (document.documentElement) inspect(document.documentElement);
            };
            await page.addInitScript(install);
            await page.evaluate(install);
        },
        async check() {
            for (const page of pages) {
                if (page.isClosed()) continue;
                try {
                    const notices = await page.evaluate(() => window.__veraJourneyWatch?.drain() || []);
                    for (const notice of notices) add(pending, notice);
                } catch (error) {
                    add(pending, `Cannot read page watch: ${error.message}`);
                }
            }
            const logs = await scanTree(ctx.home, "logs");
            for (const finding of logs) {
                if (!seenLogs.has(finding)) {
                    if (seenLogs.size >= 10_000) {
                        add(pending, "Log finding history limit reached; further log findings omitted");
                        break;
                    }
                    seenLogs.add(finding);
                    add(pending, finding);
                }
            }
            return pending.splice(0);
        },
    };
}

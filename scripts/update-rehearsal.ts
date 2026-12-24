#!/usr/bin/env bun
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { SHELL_API } from "../clients/desktop/shell/bootstrap.ts";
import { formatSums, SIGNED_SUMS_NAME } from "../src/release/signed-sums.ts";
import { compareVersions, isReleaseVersion, normalizeReleaseVersion } from "../src/release/version.ts";
import { installerWithKeys, readReleaseKeys, writeReleaseKeys } from "./release-keys.ts";

const root = resolve(import.meta.dir, "..");

// The port the by-hand instructions and the client script's examples use.
export const FEED_PORT = 18765;

interface BuildOptions {
    readonly linux: boolean;
    // The newer release ships without desktop assets, so an update to it is held.
    readonly newerWithoutDesktop: boolean;
    // Neither release ships desktop assets; the terminal legs need none.
    readonly noDesktop: boolean;
    // The newer desktop package needs a newer shell than the older release's app, so its update replaces Vera.app.
    readonly newerShell: boolean;
}

const SHELL_API_NEWER = SHELL_API + 1;

function run(args: string[], cwd = root): void {
    const result = Bun.spawnSync(args, { cwd, stdout: "inherit", stderr: "inherit" });
    if (result.exitCode !== 0) throw new Error(`${args[0]} exited ${result.exitCode}`);
}

function version(value: string | undefined): string {
    const normalized = normalizeReleaseVersion(value ?? "");
    if (!isReleaseVersion(normalized)) throw new Error(`Invalid release version: ${value}`);
    return normalized;
}

// A throwaway private key kept beside the feed. Builds and the served installer trust it as well as the real keys.
function rehearsalKey(out: string): string {
    const path = join(out, "rehearsal-key.pem");
    if (!existsSync(path)) {
        const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 4096 });
        writeFileSync(path, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
    }
    return readFileSync(path, "utf8");
}

function rehearsalKeys(out: string): readonly string[] {
    const publicKey = createPublicKey(rehearsalKey(out)).export({ type: "spki", format: "pem" }).toString();
    return [...readReleaseKeys(root), publicKey];
}

// The sum of each archive in one feed release, from the `.sha256` files beside them.
function feedSums(directory: string): Map<string, string> {
    const sums = new Map<string, string>();
    for (const file of readdirSync(directory).filter((name) => name.endsWith(".sha256"))) {
        const sum = readFileSync(join(directory, file), "utf8").trim().split(/\s+/)[0]!;
        sums.set(file.slice(0, -".sha256".length), sum);
    }
    return sums;
}

// What to run on a second Mac to install the older release with the desktop app into its real account and then update from the newer one.
export function otherMacCommands(out: string, older: string, newer: string, newerHasDesktop: boolean): string {
    const feed = `http://127.0.0.1:${FEED_PORT}`;
    const lines = [
        "To try the update by hand on another Mac, in its real account:",
        "",
        "1. On this Mac, serve the feed and leave it running:",
        `   bun ${join(root, "scripts/update-rehearsal.ts")} serve ${out} --port ${FEED_PORT}`,
        "",
        "2. On this Mac, in a second terminal, open the tunnel (USER and OTHER-MAC are the other Mac's login and name):",
        `   ssh -R 127.0.0.1:${FEED_PORT}:127.0.0.1:${FEED_PORT} USER@OTHER-MAC`,
        "",
        `3. On the other Mac, in that ssh session, install Vera ${older} with the desktop app (this opens Vera.app):`,
        `   export VERA_RELEASES_API=${feed}/releases VERA_RELEASES_DOWNLOAD_BASE=${feed}`,
        `   curl -fsS ${feed}/install.sh | env -u ZDOTDIR -u XDG_CONFIG_HOME SHELL=/bin/sh VERA_NO_MODIFY_PATH=1 VERA_VERSION=${older} VERA_DESKTOP=yes sh`,
        "   ~/.local/bin/vera --version",
        "",
        `4. In the same session, update to Vera ${newer}:`,
        "   ~/.local/bin/vera update",
        "   ~/.local/bin/vera --version",
        "   ls ~/.local/share/vera/desktop/*",
    ];
    if (!newerHasDesktop) {
        lines.push("", `Vera ${newer} has no desktop assets in this build, so step 4 holds the update.`);
    }
    return `${lines.join("\n")}\n`;
}

export async function build(out: string, older: string, newer: string, options: BuildOptions): Promise<void> {
    if (compareVersions(older, newer) >= 0) throw new Error("Older version must precede newer version");
    const { linux } = options;
    const desktop = !linux && process.platform === "darwin" && !options.noDesktop;
    const desktopModules = join(root, "clients/desktop/node_modules");
    if (desktop && !existsSync(desktopModules)) {
        throw new Error("clients/desktop/node_modules is missing; the desktop assets need Electron from there");
    }
    mkdirSync(out, { recursive: true });
    const work = mkdtempSync(join(tmpdir(), "vera-rehearsal-build-"));
    try {
        run(["git", "bundle", "create", join(work, "source.bundle"), "HEAD"]);
        for (const selected of [older, newer]) {
            const copy = join(work, selected);
            run(["git", "-c", "advice.detachedHead=false", "clone", "-q", join(work, "source.bundle"), copy]);
            const paths = Bun.spawnSync(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root });
            if (paths.exitCode !== 0) throw new Error("Could not list checkout files");
            for (const path of paths.stdout.toString().split("\0").filter(Boolean)) {
                const target = join(copy, path);
                try {
                    lstatSync(join(root, path));
                } catch (error) {
                    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
                    rmSync(target, { force: true, recursive: true });
                    continue;
                }
                mkdirSync(dirname(target), { recursive: true });
                rmSync(target, { recursive: true, force: true });
                cpSync(join(root, path), target, { recursive: true, verbatimSymlinks: true });
            }
            const manifest = join(copy, "src/release/manifest.ts");
            const source = readFileSync(manifest, "utf8");
            const declaration = /(export const VERA_PRODUCT_VERSION = )"[^"]+"/;
            if (!declaration.test(source)) throw new Error("Could not find copied product version");
            const changed = source.replace(declaration, `$1"${selected}"`);
            writeFileSync(manifest, changed);
            writeReleaseKeys(copy, rehearsalKeys(out));
            if (selected === newer && options.newerShell) {
                const bootstrap = join(copy, "clients/desktop/shell/bootstrap.ts");
                const shellSource = readFileSync(bootstrap, "utf8");
                const shellApi = /(export const SHELL_API = )\d+;/;
                if (!shellApi.test(shellSource)) throw new Error("Could not find copied shell API");
                writeFileSync(bootstrap, shellSource.replace(shellApi, "$1" + String(SHELL_API_NEWER) + ";"));
            }
            const tagOut = join(out, `v${selected}`);
            mkdirSync(tagOut, { recursive: true });
            const asset = `vera-${linux ? "linux" : process.platform}-${process.arch}.tar.gz`;
            if (linux) {
                run(["docker", "run", "--rm", "--init", "--platform", `linux/${process.arch === "x64" ? "amd64" : "arm64"}`,
                    "-v", `${copy}:/snapshot:ro`, "-v", `${tagOut}:/out`, "oven/bun:1.4.4", "sh", "-eu", "-c",
                    `apt-get update >/dev/null; apt-get install -y --no-install-recommends git ca-certificates curl >/dev/null; case "$(uname -m)" in x86_64) goarch=amd64 ;; aarch64) goarch=arm64 ;; *) exit 1 ;; esac; curl -fsSL "https://go.dev/dl/go1.24.1.linux-$goarch.tar.gz" | tar -xz -C /usr/local; export PATH="/usr/local/go/bin:$PATH"; cp -a /snapshot /src; cd /src; bun install --frozen-lockfile; bun run pack:web; bun scripts/pack-release.ts --tarball /tmp/${asset}; cp /tmp/${asset} /tmp/${asset}.sha256 /out/`]);
            } else {
                run(["cp", "-Rc", join(root, "node_modules"), join(copy, "node_modules")]);
                run([process.execPath, "run", "pack:web"], copy);
                run([process.execPath, "scripts/pack-release.ts", "--tarball", join(tagOut, asset)], copy);
                if (desktop && !(selected === newer && options.newerWithoutDesktop)) {
                    run(["cp", "-Rc", desktopModules, join(copy, "clients/desktop/node_modules")]);
                    run([process.execPath, "scripts/build-desktop-release.ts", "--release", join(tagOut, asset), "--out", tagOut], copy);
                }
            }
            rmSync(copy, { recursive: true, force: true });
        }
    } finally {
        rmSync(work, { recursive: true, force: true });
    }
    if (desktop) console.log(`\n${otherMacCommands(out, older, newer, !options.newerWithoutDesktop)}`);
}

// The first half of the file, then a reset connection, with the full length declared.
function droppedResponse(file: Bun.BunFile): Response {
    let sent = false;
    return new Response(new ReadableStream<Uint8Array>({
        async pull(controller) {
            if (sent) {
                controller.error(new Error("connection dropped"));
                return;
            }
            sent = true;
            controller.enqueue(new Uint8Array(await file.slice(0, Math.floor(file.size / 2)).arrayBuffer()));
        },
    }), { headers: { "content-length": String(file.size) } });
}

export function serve(out: string, args: string[]) {
    let port = 8789;
    let hostname = "127.0.0.1";
    let only: string | undefined;
    let corrupt: string | undefined;
    for (let index = 0; index < args.length; index += 1) {
        switch (args[index]) {
            case "--port": port = Number(args[++index]); break;
            case "--bind": hostname = args[++index] ?? ""; break;
            case "--only": only = version(args[++index]); break;
            case "--corrupt-checksum": corrupt = version(args[++index]); break;
            default: throw new Error(`Unknown serve flag: ${args[index]}`);
        }
    }
    if (!Number.isInteger(port) || port < 0 || port > 65535 || !hostname) throw new Error("Invalid bind or port");
    const versions = readdirSync(out).filter((name) => name.startsWith("v") && isReleaseVersion(name.slice(1)))
        .map((name) => name.slice(1)).sort((a, b) => compareVersions(b, a));
    if (versions.length === 0 || versions.length > 100) throw new Error("Feed needs between 1 and 100 releases");
    if ((only && !versions.includes(only)) || (corrupt && !versions.includes(corrupt))) throw new Error("Unknown release");
    let scenario = corrupt ? "wrong-checksum" : "normal";
    let target = corrupt ?? versions[0]!;
    let downloads = 0;
    let requests = 0;
    let completed = 0;
    let active = 0;
    let releaseTurn: (() => void) | undefined;
    // SHA256SUMS or its signature for one release. A copy of a real release brings its own, which only the real keys
    // match. The wrong-checksum scenario signs wrong sums, so a client gets past the signature and stops at the sum.
    function signedList(selected: string, file: string): Response {
        const changed = selected === target ? scenario : "normal";
        const own = join(out, `v${selected}`, file);
        if (existsSync(own) && !["wrong-checksum", "no-desktop"].includes(changed)) return new Response(Bun.file(own));
        const sums = feedSums(join(out, `v${selected}`));
        for (const asset of [...sums.keys()]) {
            if (changed === "wrong-checksum") sums.set(asset, "0".repeat(64));
            if (changed === "no-desktop" && asset.startsWith("vera-desktop-")) sums.delete(asset);
        }
        const text = formatSums(selected, sums);
        if (file === SIGNED_SUMS_NAME) return new Response(text);
        return new Response(new Uint8Array(sign("sha256", Buffer.from(text), rehearsalKey(out))));
    }
    const server = Bun.serve({
        hostname, port,
        async fetch(request) {
            const url = new URL(request.url);
            if (request.method === "POST" && url.pathname === "/control/scenario") {
                const mode = url.searchParams.get("mode") ?? "normal";
                const selected = url.searchParams.get("version") ?? versions[0]!;
                const listed = url.searchParams.get("only") ?? undefined;
                if (!["normal", "wrong-checksum", "truncated-tarball", "drop-mid-download", "no-desktop"].includes(mode)
                    || !versions.includes(selected) || (listed && !versions.includes(listed))) {
                    return new Response("Invalid scenario\n", { status: 400 });
                }
                if (active > 0) return new Response("Provider is busy\n", { status: 409 });
                scenario = mode;
                target = selected;
                only = listed;
                downloads = requests = completed = 0;
                return new Response("ok\n");
            }
            if (request.method === "GET" && url.pathname === "/control/counts") {
                return Response.json({ downloads, requests, completed, active });
            }
            if (request.method === "POST" && url.pathname === "/control/complete-turn") {
                releaseTurn?.();
                return new Response("ok\n");
            }
            if (request.method === "POST" && url.pathname === "/v1/chat/completions") {
                if (active > 0) return new Response("Provider is busy", { status: 429 });
                requests += 1;
                active += 1;
                const released = await new Promise<boolean>((resolve) => {
                    const timer = setTimeout(() => resolve(false), 60_000);
                    releaseTurn = () => {
                        clearTimeout(timer);
                        resolve(true);
                    };
                });
                releaseTurn = undefined;
                active -= 1;
                if (!released) return new Response("Turn timed out", { status: 504 });
                completed += 1;
                const chunk = { model: "faux-model", choices: [{ index: 0, delta: { content: "container faux passed" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } };
                return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
            }
            if (request.method !== "GET") return new Response("Not found\n", { status: 404 });
            if (url.pathname === "/releases") {
                return Response.json(versions.filter((item) => !only || item === only).map((item) => ({
                    tag_name: `v${item}`, body: `Update rehearsal release ${item}.`, draft: false,
                })));
            }
            if (url.pathname === "/install.sh") {
                return new Response(installerWithKeys(readFileSync(join(root, "scripts/install.sh"), "utf8"), rehearsalKeys(out)));
            }
            const list = /^\/v([^/]+)\/(SHA256SUMS(?:\.sig)?)$/.exec(url.pathname);
            if (list && versions.includes(list[1]!)) return signedList(list[1]!, list[2]!);
            const match = /^\/v([^/]+)\/(vera-(?:desktop-(?:shell-)?)?(?:darwin|linux)-(?:arm64|x64)\.tar\.gz)(\.sha256)?$/.exec(url.pathname);
            if (!match || !versions.includes(match[1]!)) return new Response("Not found\n", { status: 404 });
            const file = Bun.file(join(out, `v${match[1]}`, `${match[2]}${match[3] ?? ""}`));
            if (!await file.exists()) return new Response("Not found\n", { status: 404 });
            if (match[1] === target && scenario === "no-desktop" && match[2]!.startsWith("vera-desktop-")) {
                return new Response("Not found\n", { status: 404 });
            }
            downloads += 1;
            if (match[1] === target && scenario === "wrong-checksum" && match[3]) return new Response(`${"0".repeat(64)}  ${match[2]}\n`);
            if (match[1] === target && scenario === "truncated-tarball" && !match[3]) return new Response(file.slice(0, 128));
            if (match[1] === target && scenario === "drop-mid-download" && !match[3]) return droppedResponse(file);
            return new Response(file);
        },
    });
    console.log(`Rehearsal feed: http://${hostname}:${server.port}`);
    const stop = (): void => { void server.stop(true); };
    if (import.meta.main) {
        process.once("SIGINT", stop);
        process.once("SIGTERM", stop);
    }
    return server;
}

if (import.meta.main) {
    try {
        const [command, output, older, newer, ...flags] = Bun.argv.slice(2);
        if (!output) throw new Error("Usage: update-rehearsal.ts build OUT OLDER NEWER [--linux] [--no-newer-desktop] [--no-desktop] [--newer-shell] | serve OUT [--port N] [--bind ADDRESS] [--only VERSION] [--corrupt-checksum VERSION]");
        if (command === "build") {
            if (flags.some((flag) => flag !== "--linux" && flag !== "--no-newer-desktop" && flag !== "--no-desktop" && flag !== "--newer-shell")) throw new Error("Unknown build flag");
            const linux = process.platform === "linux" || flags.includes("--linux");
            const newerWithoutDesktop = flags.includes("--no-newer-desktop");
            if (flags.includes("--newer-shell") && (linux || newerWithoutDesktop || flags.includes("--no-desktop"))) {
                throw new Error("--newer-shell needs the macOS desktop assets in both releases");
            }
            if (newerWithoutDesktop && linux) throw new Error("--no-newer-desktop applies to the macOS build, which is the only one with desktop assets");
            await build(resolve(output), version(older), version(newer), { linux, newerWithoutDesktop, noDesktop: flags.includes("--no-desktop"), newerShell: flags.includes("--newer-shell") });
        } else if (command === "serve") {
            serve(resolve(output), Bun.argv.slice(4));
        } else throw new Error(`Unknown command: ${command}`);
    } catch (error) {
        console.error(`update rehearsal: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
    }
}

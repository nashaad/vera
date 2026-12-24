import { expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { writeLauncher } from "../../src/release/activate.ts";
import { installerWithKeys } from "../../scripts/release-keys.ts";
import { copySleep } from "../support/copied-sleep.ts";
import { sha256Of, signedList, TEST_PUBLIC_KEY, writeSignedList, writeTestInstaller } from "./signing-fixtures.ts";

const installer = resolve(import.meta.dir, "..", "..", "scripts", "install.sh");

function fakeTarball(root: string, buildId: string, boots = true): string {
    const stage = join(root, `stage-${buildId}`);
    const release = join(stage, buildId);
    mkdirSync(release, { recursive: true });
    writeFileSync(join(release, "manifest.json"), `{"build_id":"${buildId}"}\n`);
    // Answers `vera self-check` the way install.sh and reset run it; the real check is TypeScript in the build.
    const check = boots ? "exit 0" : "echo 'the page server did not answer on its port' >&2; exit 1";
    writeFileSync(join(release, "vera"), `#!/bin/sh\nif [ "\${1-}" = self-check ]; then ${check}; fi\necho ${buildId}\n`);
    chmodSync(join(release, "vera"), 0o755);
    const tarball = join(root, `${buildId}.tar.gz`);
    const tar = Bun.spawnSync(["tar", "-czf", tarball, "-C", stage, buildId]);
    expect(tar.exitCode).toBe(0);
    return tarball;
}

function installEnv(prefix: string, path: string, extra: Record<string, string> = {}) {
    const env = { ...process.env };
    delete env.ZDOTDIR;
    delete env.XDG_CONFIG_HOME;
    delete env.VERA_NO_MODIFY_PATH;
    return {
        ...env,
        HOME: prefix,
        SHELL: "/bin/zsh",
        VERA_HOME: join(prefix, "home"),
        VERA_INSTALL_PREFIX: prefix,
        VERA_DESKTOP: "no",
        PATH: path,
        ...extra,
    };
}

function install(prefix: string, tarball: string, path = "/usr/bin:/bin:/usr/sbin", extra: Record<string, string> = {}) {
    return Bun.spawnSync(["sh", installer, tarball], {
        env: installEnv(prefix, path, extra),
        stdout: "pipe",
        stderr: "pipe",
    });
}

function installDownload(script: string, prefix: string, path: string, extra: Record<string, string> = {}) {
    return Bun.spawnSync(["sh", script], {
        env: installEnv(prefix, path, {
            VERA_VERSION: "",
            VERA_RELEASES_API: "",
            VERA_REPO: "",
            ...extra,
        }),
        stdout: "pipe",
        stderr: "pipe",
    });
}

const ASSET = "vera-darwin-arm64.tar.gz";

interface DownloadCase {
    root: string;
    script: string;
    prefix: string;
    bin: string;
    log: string;
    feed: string;
    api: string;
    tarball: string;
}

// Serves the release files from root/feed: the archive, and the checksum list signed for `version`.
function downloadShims(root: string, api: string, apiFile: string, tarball: string, log: string, version: string): string {
    const bin = join(root, "bin");
    const feed = join(root, "feed");
    mkdirSync(bin, { recursive: true });
    mkdirSync(feed);
    writeFileSync(join(feed, ASSET), readFileSync(tarball));
    writeSignedList(feed, version, { [ASSET]: sha256Of(tarball) });
    writeFileSync(join(bin, "uname"), "#!/bin/sh\ncase \"$1\" in\n  -m) echo arm64 ;;\n  *) echo Darwin ;;\nesac\n", { mode: 0o755 });
    writeFileSync(join(bin, "lsof"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    writeFileSync(
        join(bin, "curl"),
        `#!/bin/sh
out=
url=
while [ $# -gt 0 ]; do
  case "$1" in
    -o) out=$2; shift 2 ;;
    --retry) shift 2 ;;
    -*) shift ;;
    *) url=$1; shift ;;
  esac
done
printf '%s\\n' "$url" >> '${log}'
case "$url" in
  '${api}') cp '${apiFile}' "$out" ;;
  https://github.com/*/releases/download/*)
    name=\${url##*/}
    [ -f '${feed}'/"$name" ] || exit 22
    cp '${feed}'/"$name" "$out"
    ;;
  *) exit 22 ;;
esac
`,
        { mode: 0o755 },
    );
    return bin;
}

// A download case whose feed is signed by the test key, with the installer copy that trusts it.
function downloadCase(root: string, build: string, version = "9.9.9"): DownloadCase {
    const api = "https://api.test/releases?per_page=1";
    const tarball = fakeTarball(root, build);
    const log = join(root, "curl.log");
    const bin = downloadShims(root, api, apiFixture(root, `v${version}`), tarball, log, version);
    return {
        root,
        script: writeTestInstaller(root),
        prefix: join(root, "prefix"),
        bin,
        log,
        feed: join(root, "feed"),
        api,
        tarball,
    };
}

function runDownload(c: DownloadCase, script = c.script) {
    return installDownload(script, c.prefix, `${c.bin}:/usr/bin:/bin`, { VERA_RELEASES_API: c.api });
}

function archiveRequested(log: string): boolean {
    return readFileSync(log, "utf8").split("\n").some((url) => url.endsWith(`/${ASSET}`));
}

// Writes a copy of scripts/install.sh that trusts exactly `keys`.
function writeInstallerWithKeys(path: string, keys: readonly string[]): string {
    writeFileSync(path, installerWithKeys(readFileSync(installer, "utf8"), keys));
    return path;
}

function apiFixture(root: string, tag: string, prerelease = false): string {
    const file = join(root, "releases.json");
    writeFileSync(file, `[\n  {\n    "tag_name": "${tag}",\n    "prerelease": ${prerelease}\n  }\n]\n`);
    return file;
}

test("install.sh activates a release tarball and keeps the previous one as known-good", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-install-sh-"));
    try {
        const prefix = join(root, "prefix");
        const share = join(prefix, "share", "vera");
        const first = install(prefix, fakeTarball(root, "vera-aaaa"));
        expect(first.stderr.toString()).toBe("");
        expect(first.exitCode).toBe(0);
        expect(first.stdout.toString()).toContain(`Added ${prefix}/bin to PATH in ${prefix}/.zshrc`);
        expect(readlinkSync(join(share, "current"))).toBe("releases/vera-aaaa");
        expect(existsSync(join(share, "known-good"))).toBe(false);
        const launcher = join(prefix, "bin", "vera");
        expect(Bun.spawnSync([launcher]).stdout.toString()).toBe("vera-aaaa\n");

        expect(install(prefix, fakeTarball(root, "vera-bbbb")).exitCode).toBe(0);
        expect(readlinkSync(join(share, "current"))).toBe("releases/vera-bbbb");
        expect(readlinkSync(join(share, "known-good"))).toBe("releases/vera-aaaa");
        expect(Bun.spawnSync([launcher]).stdout.toString()).toBe("vera-bbbb\n");

        const again = install(prefix, fakeTarball(root, "vera-bbbb"));
        expect(again.exitCode).toBe(0);
        expect(again.stdout.toString()).toContain("already installed");
        expect(readlinkSync(join(share, "known-good"))).toBe("releases/vera-aaaa");
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("installing the known-good build again leaves known-good off the build the user moved away from", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-install-sh-"));
    try {
        const prefix = join(root, "prefix");
        const share = join(prefix, "share", "vera");
        const good = fakeTarball(root, "vera-aaaa");
        expect(install(prefix, good).exitCode).toBe(0);
        expect(install(prefix, fakeTarball(root, "vera-bbbb")).exitCode).toBe(0);
        expect(readlinkSync(join(share, "known-good"))).toBe("releases/vera-aaaa");

        expect(install(prefix, good).exitCode).toBe(0);

        expect(readlinkSync(join(share, "current"))).toBe("releases/vera-aaaa");
        expect(readlinkSync(join(share, "known-good"))).toBe("releases/vera-aaaa");
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("install.sh turns an older install's rollback link into known-good, and cleanup keeps that build", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-install-sh-"));
    try {
        const prefix = join(root, "prefix");
        const share = join(prefix, "share", "vera");
        const current = fakeTarball(root, "vera-new");
        expect(install(prefix, current).exitCode).toBe(0);
        // The state an update by an older version leaves: the new build current, the old one named only by `rollback`,
        // and enough newer builds that cleanup removes any old one no link names.
        for (const [index, name] of ["vera-old", "vera-extra1", "vera-extra2", "vera-extra3"].entries()) {
            const release = join(share, "releases", name);
            mkdirSync(release);
            const at = new Date(Date.UTC(2020, 0, 1 + index));
            utimesSync(release, at, at);
        }
        symlinkSync("releases/vera-old", join(share, "rollback"));

        expect(install(prefix, current).exitCode).toBe(0);

        expect(readlinkSync(join(share, "known-good"))).toBe("releases/vera-old");
        expect(existsSync(join(share, "releases", "vera-old"))).toBe(true);
        expect(existsSync(join(share, "releases", "vera-extra1"))).toBe(false);
        expect(() => lstatSync(join(share, "rollback"))).toThrow();
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("install.sh writes the same launcher that vera update writes, and reset works through it", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-install-launcher-"));
    try {
        const prefix = join(root, "prefix");
        const share = join(prefix, "share", "vera");
        expect(install(prefix, fakeTarball(root, "vera-aaaa")).exitCode).toBe(0);
        expect(install(prefix, fakeTarball(root, "vera-bbbb")).exitCode).toBe(0);
        const launcher = join(prefix, "bin", "vera");
        const fromInstaller = readFileSync(launcher, "utf8");
        expect(fromInstaller).toContain("vera_reset()");
        writeLauncher(prefix);
        expect(readFileSync(launcher, "utf8")).toBe(fromInstaller);

        // The current build cannot start: reset points current at known-good and keeps the data aside.
        rmSync(join(share, "releases", "vera-bbbb", "vera"));
        const home = join(root, "vera-home");
        mkdirSync(home);
        writeFileSync(join(home, "marker"), "data");
        const reset = Bun.spawnSync([launcher, "reset", "--yes"], {
            env: { ...process.env, VERA_HOME: home },
        });
        expect(reset.stderr.toString()).toBe("");
        expect(reset.stdout.toString()).toContain("Vera now runs the known-good build");
        expect(readlinkSync(join(share, "current"))).toBe("releases/vera-aaaa");
        expect(existsSync(home)).toBe(false);
        expect(readdirSync(root).some((name) => name.startsWith("vera-home.reset-"))).toBe(true);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("install.sh never makes current a build whose host cannot start", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-install-noboot-"));
    try {
        const prefix = join(root, "prefix");
        const share = join(prefix, "share", "vera");
        expect(install(prefix, fakeTarball(root, "vera-aaaa")).exitCode).toBe(0);
        expect(install(prefix, fakeTarball(root, "vera-bbbb")).exitCode).toBe(0);
        const launcherBefore = readFileSync(join(prefix, "bin", "vera"), "utf8");

        const broken = install(prefix, fakeTarball(root, "vera-cccc", false));
        expect(broken.exitCode).not.toBe(0);
        expect(broken.stderr.toString()).toContain("vera-cccc did not start");
        expect(readlinkSync(join(share, "current"))).toBe("releases/vera-bbbb");
        expect(readlinkSync(join(share, "known-good"))).toBe("releases/vera-aaaa");
        expect(readFileSync(join(prefix, "bin", "vera"), "utf8")).toBe(launcherBefore);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("install.sh collects old releases but retains links, newest and running releases", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-install-gc-"));
    try {
        const prefix = join(root, "prefix");
        const share = join(prefix, "share", "vera");
        const releases = join(share, "releases");
        mkdirSync(releases, { recursive: true });
        for (const [index, name] of ["current", "running", "drop", "new1", "new2", "new3"].entries()) {
            const release = join(releases, `vera-${name}`);
            mkdirSync(release);
            utimesSync(release, index + 1, index + 1);
        }
        symlinkSync("releases/vera-current", join(share, "current"));
        const shims = join(root, "bin");
        mkdirSync(shims);
        writeFileSync(join(shims, "uname"), "#!/bin/sh\necho Darwin\n", { mode: 0o755 });
        writeFileSync(join(shims, "lsof"), `#!/bin/sh\necho 'n${releases}/vera-running/vera-bin'\n`, { mode: 0o755 });
        const result = install(prefix, fakeTarball(root, "vera-installed"), `${shims}:/usr/bin:/bin`);
        expect(result.exitCode, result.stderr.toString()).toBe(0);
        expect(result.stdout.toString()).toContain("Removed 2 old releases");
        expect(existsSync(join(releases, "vera-drop"))).toBe(false);
        expect(existsSync(join(releases, "vera-new1"))).toBe(false);
        for (const name of ["current", "running", "new2", "new3", "installed"]) {
            expect(existsSync(join(releases, `vera-${name}`))).toBe(true);
        }
        expect(readlinkSync(join(share, "known-good"))).toBe("releases/vera-current");
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("install.sh restores a release when the second process scan fails", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-install-gc-fail-"));
    try {
        const prefix = join(root, "prefix");
        const releases = join(prefix, "share", "vera", "releases");
        mkdirSync(releases, { recursive: true });
        for (const [index, name] of ["old", "one", "two"].entries()) {
            const release = join(releases, `vera-${name}`);
            mkdirSync(release);
            utimesSync(release, index + 1, index + 1);
        }
        const shims = join(root, "bin");
        mkdirSync(shims);
        writeFileSync(join(shims, "uname"), "#!/bin/sh\necho Darwin\n", { mode: 0o755 });
        writeFileSync(join(shims, "lsof"), `#!/bin/sh\n[ ! -f '${root}/called' ] || exit 1\ntouch '${root}/called'\n`, { mode: 0o755 });
        const result = install(prefix, fakeTarball(root, "vera-installed"), `${shims}:/usr/bin:/bin`);
        expect(result.exitCode, result.stderr.toString()).toBe(0);
        expect(result.stdout.toString()).toContain("Removed 0 old releases");
        expect(existsSync(join(releases, "vera-old"))).toBe(true);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("install.sh keeps a real running executable through a symlinked prefix", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-install-gc-real-"));
    const physical = join(root, "physical");
    const prefix = join(root, "link");
    mkdirSync(physical);
    symlinkSync(physical, prefix);
    const releases = join(prefix, "share", "vera", "releases");
    const running = join(releases, "vera-running");
    mkdirSync(running, { recursive: true });
    const executable = join(running, "vera-bin");
    copySleep(executable);
    const child = Bun.spawn([executable, "60"], { stdout: "ignore", stderr: "ignore" });
    try {
        const drop = join(releases, "vera-drop");
        mkdirSync(drop);
        for (const name of ["one", "two", "three"]) mkdirSync(join(releases, `vera-${name}`));
        utimesSync(running, 1, 1);
        utimesSync(drop, 2, 2);
        await Bun.sleep(100);
        expect(child.exitCode).toBeNull();
        const result = install(prefix, fakeTarball(root, "vera-installed"));
        expect(result.exitCode, result.stderr.toString()).toBe(0);
        expect(existsSync(running)).toBe(true);
        expect(existsSync(drop)).toBe(false);
    } finally {
        child.kill();
        await child.exited;
        rmSync(root, { recursive: true, force: true });
    }
});

test("install.sh refuses a tarball whose checksum file does not match", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-install-sh-"));
    try {
        const prefix = join(root, "prefix");
        const tarball = fakeTarball(root, "vera-cccc");
        writeFileSync(`${tarball}.sha256`, `${"0".repeat(64)}  vera-cccc.tar.gz\n`);
        const ran = install(prefix, tarball);
        expect(ran.exitCode).toBe(1);
        expect(ran.stderr.toString()).toContain("checksum mismatch");
        expect(existsSync(join(prefix, "share", "vera", "current"))).toBe(false);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("install.sh refuses a tarball without a release manifest and leaves no partial release", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-install-sh-"));
    try {
        const stage = join(root, "stage", "vera-dddd");
        mkdirSync(stage, { recursive: true });
        writeFileSync(join(stage, "vera"), "#!/bin/sh\n");
        const tarball = join(root, "bad.tar.gz");
        Bun.spawnSync(["tar", "-czf", tarball, "-C", join(root, "stage"), "vera-dddd"]);
        const prefix = join(root, "prefix");
        const ran = install(prefix, tarball);
        expect(ran.exitCode).toBe(1);
        expect(ran.stderr.toString()).toContain("no release manifest");
        const releases = join(prefix, "share", "vera", "releases");
        expect(Bun.spawnSync(["ls", "-A", releases]).stdout.toString()).toBe("");
        expect(readFileSync(installer, "utf8")).toContain("releases?per_page=1");
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("install.sh resolves the newest release from the API and downloads its explicit version", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-install-api-"));
    try {
        const prefix = join(root, "prefix");
        const tarball = fakeTarball(root, "vera-eeee");
        const api = "https://api.test/releases?per_page=1";
        const log = join(root, "curl.log");
        const bin = downloadShims(root, api, apiFixture(root, "v9.9.9"), tarball, log, "9.9.9");
        const result = installDownload(writeTestInstaller(root), prefix, `${bin}:/usr/bin:/bin`, { VERA_RELEASES_API: api });
        expect(result.exitCode, result.stderr.toString()).toBe(0);
        const base = "https://github.com/nashaad/vera/releases/download/v9.9.9";
        expect(readFileSync(log, "utf8").split("\n").filter(Boolean)).toEqual([
            api,
            `${base}/SHA256SUMS`,
            `${base}/SHA256SUMS.sig`,
            `${base}/vera-darwin-arm64.tar.gz`,
        ]);
        expect(readlinkSync(join(prefix, "share", "vera", "current"))).toBe("releases/vera-eeee");
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("install.sh downloads the signed list and archive from VERA_RELEASES_DOWNLOAD_BASE over real HTTP", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-install-download-base-"));
    const tarball = fakeTarball(root, "vera-mirror");
    const bytes = new Uint8Array(readFileSync(tarball));
    const signed = signedList("9.9.9", { [ASSET]: sha256Of(tarball) });
    const requests: string[] = [];
    const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(request) {
            const path = new URL(request.url).pathname;
            requests.push(path);
            if (path === "/api/releases") {
                return new Response('[{"tag_name":"v9.9.9"}]', {
                    headers: { "content-type": "application/json" },
                });
            }
            if (path === "/mirror/v9.9.9/SHA256SUMS") return new Response(signed.text);
            if (path === "/mirror/v9.9.9/SHA256SUMS.sig") return new Response(signed.signature);
            if (path === "/mirror/v9.9.9/vera-darwin-arm64.tar.gz") return new Response(bytes);
            return new Response("not found", { status: 404 });
        },
    });
    try {
        const prefix = join(root, "prefix");
        const base = `http://127.0.0.1:${server.port}/mirror/`;
        const api = `http://127.0.0.1:${server.port}/api/releases?per_page=1`;
        const bin = join(root, "bin");
        mkdirSync(bin);
        writeFileSync(join(bin, "curl"), `#!/bin/sh\nexec /usr/bin/curl --noproxy '*' --max-time 5 "$@"\n`, { mode: 0o755 });
        writeFileSync(join(bin, "uname"), '#!/bin/sh\ncase "$1" in -m) echo arm64 ;; *) echo Darwin ;; esac\n', { mode: 0o755 });
        const child = Bun.spawn(["sh", writeTestInstaller(root)], {
            env: installEnv(prefix, `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`, {
                VERA_VERSION: "",
                VERA_RELEASES_API: api,
                VERA_RELEASES_DOWNLOAD_BASE: base,
                NO_PROXY: "127.0.0.1,localhost",
                no_proxy: "127.0.0.1,localhost",
            }),
            stdout: "pipe",
            stderr: "pipe",
        });
        const [, stderr, exit] = await Promise.all([
            new Response(child.stdout).text(),
            new Response(child.stderr).text(),
            child.exited,
        ]);
        expect(exit, stderr).toBe(0);
        expect(requests).toEqual([
            "/api/releases",
            "/mirror/v9.9.9/SHA256SUMS",
            "/mirror/v9.9.9/SHA256SUMS.sig",
            "/mirror/v9.9.9/vera-darwin-arm64.tar.gz",
        ]);
        expect(readlinkSync(join(prefix, "share", "vera", "current"))).toBe("releases/vera-mirror");
    } finally {
        server.stop(true);
        rmSync(root, { recursive: true, force: true });
    }
});

test("install.sh selects a pre-release when it is the newest release", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-install-api-pre-"));
    try {
        const prefix = join(root, "prefix");
        const tarball = fakeTarball(root, "vera-ffff");
        const api = "https://api.test/releases?per_page=1";
        const log = join(root, "curl.log");
        const bin = downloadShims(root, api, apiFixture(root, "v1.2.3-beta.1", true), tarball, log, "1.2.3-beta.1");
        const result = installDownload(writeTestInstaller(root), prefix, `${bin}:/usr/bin:/bin`, { VERA_RELEASES_API: api });
        expect(result.exitCode, result.stderr.toString()).toBe(0);
        expect(readFileSync(log, "utf8")).toContain(
            "https://github.com/nashaad/vera/releases/download/v1.2.3-beta.1/vera-darwin-arm64.tar.gz",
        );
        expect(readlinkSync(join(prefix, "share", "vera", "current"))).toBe("releases/vera-ffff");
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("install.sh fails with one message when the release API is unreachable", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-install-api-down-"));
    try {
        const prefix = join(root, "prefix");
        const tarball = fakeTarball(root, "vera-gggg");
        const api = "https://api.test/releases?per_page=1";
        const unreachable = "https://api.test/unreachable";
        const log = join(root, "curl.log");
        const bin = downloadShims(root, api, apiFixture(root, "v9.9.9"), tarball, log, "9.9.9");
        const result = installDownload(writeTestInstaller(root), prefix, `${bin}:/usr/bin:/bin`, { VERA_RELEASES_API: unreachable });
        expect(result.exitCode).toBe(1);
        const stderr = result.stderr.toString().trim();
        expect(stderr).toContain("set VERA_VERSION");
        expect(stderr.split("\n")).toHaveLength(1);
        expect(readFileSync(log, "utf8")).toContain(unreachable);
        expect(readFileSync(log, "utf8")).not.toContain("github.com");
        expect(existsSync(join(prefix, "share", "vera", "current"))).toBe(false);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("install.sh fails when the release API has no usable tag_name", () => {
    const bodies = [
        "[]\n",
        `[{"tag_name": 123}]\n`,
        `[{"tag_name": null}]\n`,
        `[{"tag_name": ["v1.2.3"]}]\n`,
        `[{"tag_name": ""}]\n`,
        `[{"tag_name": "v1.2.3 beta"}]\n`,
        `[{"tag_name": "v1.2.3/evil"}]\n`,
        `[{"tag_name": "v1.2.3\n`,
    ];
    for (const [index, body] of bodies.entries()) {
        const root = mkdtempSync(join(tmpdir(), `vera-install-api-bad-${index}-`));
        try {
            const prefix = join(root, "prefix");
            const tarball = fakeTarball(root, "vera-iiii");
            const api = "https://api.test/releases?per_page=1";
            const apiFile = join(root, "releases.json");
            writeFileSync(apiFile, body);
            const log = join(root, "curl.log");
            const bin = downloadShims(root, api, apiFile, tarball, log, "9.9.9");
            const result = installDownload(writeTestInstaller(root), prefix, `${bin}:/usr/bin:/bin`, { VERA_RELEASES_API: api });
            expect(result.exitCode, result.stderr.toString()).toBe(1);
            expect(result.stderr.toString()).toContain("set VERA_VERSION");
            expect(readFileSync(log, "utf8")).not.toContain("github.com");
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    }
});

test("install.sh uses VERA_REPO in the default API and asset URLs", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-install-repo-"));
    try {
        const prefix = join(root, "prefix");
        const tarball = fakeTarball(root, "vera-jjjj");
        const api = "https://api.github.com/repos/acme/vera/releases?per_page=1";
        const log = join(root, "curl.log");
        const bin = downloadShims(root, api, apiFixture(root, "v2.0.0"), tarball, log, "2.0.0");
        const result = installDownload(writeTestInstaller(root), prefix, `${bin}:/usr/bin:/bin`, { VERA_REPO: "acme/vera" });
        expect(result.exitCode, result.stderr.toString()).toBe(0);
        const urls = readFileSync(log, "utf8");
        expect(urls).toContain(api);
        expect(urls).toContain("https://github.com/acme/vera/releases/download/v2.0.0/vera-darwin-arm64.tar.gz");
        expect(urls).toContain("https://github.com/acme/vera/releases/download/v2.0.0/SHA256SUMS.sig");
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("install.sh uses VERA_VERSION without asking the release API", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-install-version-"));
    try {
        const prefix = join(root, "prefix");
        const tarball = fakeTarball(root, "vera-hhhh");
        const api = "https://api.test/releases?per_page=1";
        const log = join(root, "curl.log");
        const bin = downloadShims(root, api, apiFixture(root, "v9.9.9"), tarball, log, "1.2.3");
        const result = installDownload(writeTestInstaller(root), prefix, `${bin}:/usr/bin:/bin`, {
            VERA_RELEASES_API: api,
            VERA_VERSION: "1.2.3",
        });
        expect(result.exitCode, result.stderr.toString()).toBe(0);
        const urls = readFileSync(log, "utf8");
        expect(urls).not.toContain(api);
        expect(urls).toContain("https://github.com/nashaad/vera/releases/download/v1.2.3/vera-darwin-arm64.tar.gz");
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("install.sh refuses a download whose checksum list has no release signature", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-install-unsigned-"));
    try {
        const c = downloadCase(root, "vera-unsigned");
        rmSync(join(c.feed, "SHA256SUMS.sig"));
        const result = runDownload(c);
        expectRefused(c, result, "may not be signed");
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("install.sh refuses a checksum list changed after it was signed", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-install-changed-"));
    try {
        const c = downloadCase(root, "vera-changed");
        writeFileSync(join(c.feed, "SHA256SUMS"), `# Vera release 9.9.9\n${"0".repeat(64)}  ${ASSET}\n`);
        const result = runDownload(c);
        expectRefused(c, result, "does not match a Vera release key");
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("install.sh refuses a checksum list signed for another version", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-install-other-version-"));
    try {
        const c = downloadCase(root, "vera-other");
        writeSignedList(c.feed, "1.0.0", { [ASSET]: sha256Of(c.tarball) });
        const result = runDownload(c);
        expectRefused(c, result, "is not for Vera 9.9.9");
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("install.sh refuses every download when it has no release signing key", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-install-no-key-"));
    try {
        const c = downloadCase(root, "vera-nokey");
        const script = writeInstallerWithKeys(join(root, "no-keys.sh"), []);
        const result = runDownload(c, script);
        expectRefused(c, result, "no release signing key");
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("install.sh accepts a checksum list signed by any release key it holds", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-install-second-key-"));
    try {
        const c = downloadCase(root, "vera-second");
        const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 4096 });
        const other = publicKey.export({ type: "spki", format: "pem" }).toString();
        const script = writeInstallerWithKeys(join(root, "two-keys.sh"), [other, TEST_PUBLIC_KEY]);
        const result = runDownload(c, script);
        expect(result.exitCode, result.stderr.toString()).toBe(0);
        expect(readlinkSync(join(c.prefix, "share", "vera", "current"))).toBe("releases/vera-second");
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("install.sh refuses an archive whose bytes differ from the signed checksum", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-install-bytes-"));
    try {
        const c = downloadCase(root, "vera-served");
        const other = fakeTarball(root, "vera-other-bytes");
        writeSignedList(c.feed, "9.9.9", { [ASSET]: sha256Of(other) });
        const result = runDownload(c);
        expect(result.exitCode, result.stderr.toString()).toBe(1);
        expect(result.stderr.toString()).toContain("checksum mismatch");
        expect(existsSync(join(c.prefix, "share", "vera", "current"))).toBe(false);
        // The archive has to be fetched before its bytes can be compared with the signed sum.
        expect(archiveRequested(c.log)).toBe(true);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

// Each refusal stops before the archive is requested and leaves no current build.
function expectRefused(c: DownloadCase, result: ReturnType<typeof runDownload>, message: string): void {
    expect(result.exitCode, result.stderr.toString()).toBe(1);
    expect(result.stderr.toString()).toContain(message);
    expect(existsSync(join(c.prefix, "share", "vera", "current"))).toBe(false);
    expect(archiveRequested(c.log)).toBe(false);
}

const pathMarker = "# Added by the Vera installer";
const standardPath = "/usr/bin:/bin:/usr/sbin";

function withPathInstall(body: (root: string, prefix: string, tarball: string) => void): void {
    const root = mkdtempSync(join(tmpdir(), "vera-path-"));
    try {
        const prefix = join(root, "prefix [crow]");
        mkdirSync(prefix);
        body(root, prefix, fakeTarball(root, "vera-path"));
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
}

test("@core PATH setup: zsh appends once and sourcing twice keeps one literal entry", () => {
    withPathInstall((_root, prefix, tarball) => {
        const file = join(prefix, ".zshrc");
        writeFileSync(file, "# user configuration");
        const first = install(prefix, tarball);
        expect(first.exitCode, first.stderr.toString()).toBe(0);
        const contents = readFileSync(file, "utf8");
        expect(contents).toStartWith(`# user configuration\n${pathMarker}\n`);
        expect(first.stdout.toString()).toContain(`source '${file}'`);
        const sourced = Bun.spawnSync(["sh", "-c", '. "$1"; . "$1"; printf "%s" "$PATH"', "sh", file], {
            env: { PATH: standardPath },
        });
        expect(sourced.exitCode, sourced.stderr.toString()).toBe(0);
        expect(sourced.stdout.toString()).toBe(`${prefix}/bin:${standardPath}`);
        const second = install(prefix, tarball);
        expect(second.exitCode, second.stderr.toString()).toBe(0);
        expect(second.stdout.toString()).toContain("PATH is already configured");
        expect(readFileSync(file, "utf8")).toBe(contents);
        expect(contents.split(pathMarker)).toHaveLength(2);
    });
});

test("PATH setup: zsh honors ZDOTDIR", () => {
    withPathInstall((root, prefix, tarball) => {
        const zdotdir = join(root, "zsh config");
        mkdirSync(zdotdir);
        const result = install(prefix, tarball, standardPath, { SHELL: "/opt/bin/zsh", ZDOTDIR: zdotdir });
        expect(result.exitCode, result.stderr.toString()).toBe(0);
        expect(readFileSync(join(zdotdir, ".zshrc"), "utf8")).toContain(pathMarker);
        expect(existsSync(join(prefix, ".zshrc"))).toBe(false);
        expect(result.stdout.toString()).toContain(`source '${zdotdir}/.zshrc'`);
    });
});

test("PATH setup: macOS bash uses bashrc and the first login file", () => {
    for (const [existing, selected] of [
        [[".bash_profile", ".bash_login", ".profile"], ".bash_profile"],
        [[".bash_login", ".profile"], ".bash_login"],
        [[".profile"], ".profile"],
        [[], ".bash_profile"],
    ] as const) {
        withPathInstall((root, prefix, tarball) => {
            const shim = join(root, "darwin-bin");
            mkdirSync(shim);
            writeFileSync(join(shim, "uname"), "#!/bin/sh\necho Darwin\n", { mode: 0o755 });
            for (const name of existing) writeFileSync(join(prefix, name), `# ${name}\n`);
            const result = install(prefix, tarball, `${shim}:${standardPath}`, { SHELL: "/bin/bash" });
            expect(result.exitCode, result.stderr.toString()).toBe(0);
            for (const name of [".bashrc", selected]) {
                expect(readFileSync(join(prefix, name), "utf8")).toContain(pathMarker);
                expect(result.stdout.toString()).toContain(join(prefix, name));
            }
            for (const name of existing.filter((name) => name !== selected)) {
                expect(readFileSync(join(prefix, name), "utf8")).toBe(`# ${name}\n`);
            }
            const command = selected === ".profile" ? "." : "source";
            expect(result.stdout.toString()).toContain(`${command} '${join(prefix, selected)}'`);
        });
    }
});

test("PATH setup: Linux bash changes only bashrc", () => {
    withPathInstall((root, prefix, tarball) => {
        const shim = join(root, "linux-bin");
        mkdirSync(shim);
        writeFileSync(join(shim, "uname"), "#!/bin/sh\necho Linux\n", { mode: 0o755 });
        writeFileSync(join(prefix, ".bash_profile"), "# login\n");
        const result = install(prefix, tarball, `${shim}:${standardPath}`, { SHELL: "/bin/bash" });
        expect(result.exitCode, result.stderr.toString()).toBe(0);
        expect(readFileSync(join(prefix, ".bashrc"), "utf8")).toContain(pathMarker);
        expect(readFileSync(join(prefix, ".bash_profile"), "utf8")).toBe("# login\n");
    });
});

test("PATH setup: fish uses its default and XDG configuration directories", () => {
    for (const custom of [false, true]) {
        withPathInstall((root, prefix, tarball) => {
            const config = custom ? join(root, "fish config") : join(prefix, ".config");
            const file = join(config, "fish", "conf.d", "vera.fish");
            if (custom) {
                mkdirSync(join(config, "fish", "conf.d"), { recursive: true });
                writeFileSync(file, "set -g crow parrot");
            }
            const result = install(prefix, tarball, standardPath, {
                SHELL: "/usr/local/bin/fish",
                ...(custom ? { XDG_CONFIG_HOME: config } : {}),
            });
            expect(result.exitCode, result.stderr.toString()).toBe(0);
            const contents = readFileSync(file, "utf8");
            if (custom) expect(contents).toStartWith(`set -g crow parrot\n${pathMarker}\n`);
            expect(contents).toContain(`if not contains -- "${prefix}/bin" $PATH`);
            expect(contents).toContain(`set -gx PATH "${prefix}/bin" $PATH`);
            expect(contents).not.toContain("fish_add_path");
            expect(result.stdout.toString()).toContain(`source '${file}'`);
            expect(install(prefix, tarball, standardPath, {
                SHELL: "/usr/local/bin/fish",
                ...(custom ? { XDG_CONFIG_HOME: config } : {}),
            }).exitCode).toBe(0);
            expect(readFileSync(file, "utf8")).toBe(contents);
        });
    }
});

test("PATH setup: unknown and empty login shells use profile", () => {
    for (const shell of ["/bin/tcsh", ""]) {
        withPathInstall((_root, prefix, tarball) => {
            const result = install(prefix, tarball, standardPath, { SHELL: shell });
            expect(result.exitCode, result.stderr.toString()).toBe(0);
            expect(readFileSync(join(prefix, ".profile"), "utf8")).toContain(pathMarker);
            expect(result.stdout.toString()).toContain(`. '${prefix}/.profile'`);
        });
    }
});

test("PATH setup: an existing PATH entry changes and reports nothing", () => {
    withPathInstall((_root, prefix, tarball) => {
        const file = join(prefix, ".zshrc");
        writeFileSync(file, "# unchanged\n");
        const result = install(prefix, tarball, `${standardPath}:${prefix}/bin`);
        expect(result.exitCode, result.stderr.toString()).toBe(0);
        expect(readFileSync(file, "utf8")).toBe("# unchanged\n");
        expect(result.stdout.toString()).not.toContain("PATH");
    });
});

test("PATH setup: opt out prints a manual command and leaves startup files alone", () => {
    withPathInstall((_root, prefix, tarball) => {
        const file = join(prefix, ".zshrc");
        writeFileSync(file, "# unchanged\n");
        const result = install(prefix, tarball, standardPath, { VERA_NO_MODIFY_PATH: "1" });
        expect(result.exitCode, result.stderr.toString()).toBe(0);
        expect(result.stdout.toString()).toEndWith(`  export PATH='${prefix}/bin':"$PATH"\n`);
        expect(readFileSync(file, "utf8")).toBe("# unchanged\n");
    });
});

test("PATH setup: unwritable startup files fall back without failing installation", () => {
    withPathInstall((_root, prefix, tarball) => {
        const file = join(prefix, ".zshrc");
        const rootUser = process.getuid?.() === 0;
        if (rootUser) mkdirSync(file);
        else writeFileSync(file, "# locked\n", { mode: 0o444 });
        const result = install(prefix, tarball);
        expect(result.exitCode, result.stderr.toString()).toBe(0);
        expect(result.stdout.toString()).toEndWith(`  export PATH='${prefix}/bin':"$PATH"\n`);
        if (rootUser) expect(existsSync(file)).toBe(true);
        else expect(readFileSync(file, "utf8")).toBe("# locked\n");
        expect(existsSync(join(prefix, "bin", "vera"))).toBe(true);
    });
});

test("PATH setup: bash reports a partial write and the manual fallback", () => {
    withPathInstall((root, prefix, tarball) => {
        const shim = join(root, "darwin-bin");
        mkdirSync(shim);
        writeFileSync(join(shim, "uname"), "#!/bin/sh\necho Darwin\n", { mode: 0o755 });
        const bashrc = join(prefix, ".bashrc");
        const rootUser = process.getuid?.() === 0;
        if (rootUser) mkdirSync(bashrc);
        else writeFileSync(bashrc, "# locked\n", { mode: 0o444 });
        const result = install(prefix, tarball, `${shim}:${standardPath}`, { SHELL: "/bin/bash" });
        expect(result.exitCode, result.stderr.toString()).toBe(0);
        if (rootUser) expect(existsSync(bashrc)).toBe(true);
        else expect(readFileSync(bashrc, "utf8")).toBe("# locked\n");
        expect(readFileSync(join(prefix, ".bash_profile"), "utf8")).toContain(pathMarker);
        expect(result.stdout.toString()).toContain(`Added ${prefix}/bin to PATH in ${prefix}/.bash_profile`);
        expect(result.stdout.toString()).toEndWith(`  export PATH='${prefix}/bin':"$PATH"\n`);
    });
});

test("PATH setup: unsafe double-quoted paths print a safely quoted manual command", () => {
    for (const name of ['crow"quote', "crow$dollar", "crow`tick", "crow\\slash", `crow'\"$dollar`, "crow\nnewline"]) {
        withPathInstall((root, _prefix, tarball) => {
            const prefix = join(root, name);
            mkdirSync(prefix);
            const result = install(prefix, tarball);
            expect(result.exitCode, result.stderr.toString()).toBe(0);
            expect(existsSync(join(prefix, ".zshrc"))).toBe(false);
            const launched = Bun.spawnSync([join(prefix, "bin", "vera")]);
            expect(launched.exitCode, launched.stderr.toString()).toBe(0);
            expect(launched.stdout.toString()).toBe("vera-path\n");
            const manual = result.stdout.toString().trimEnd().split("\n").at(-1)?.trim();
            expect(manual).toStartWith("export PATH=");
            const applied = Bun.spawnSync(["sh", "-c", `${manual}; printf '%s' "$PATH"`], { env: { PATH: standardPath } });
            expect(applied.exitCode, applied.stderr.toString()).toBe(0);
            expect(applied.stdout.toString()).toBe(`${prefix}/bin:${standardPath}`);
        });
    }
});

test("PATH setup: notice follows desktop skip and desktop failure", () => {
    for (const desktop of ["ask", "yes"]) {
        withPathInstall((root, prefix, tarball) => {
            const shim = join(root, "darwin-bin");
            mkdirSync(shim);
            writeFileSync(join(shim, "uname"), "#!/bin/sh\necho Darwin\n", { mode: 0o755 });
            const result = install(prefix, tarball, `${shim}:${standardPath}`, { VERA_DESKTOP: desktop });
            expect(result.exitCode).toBe(desktop === "yes" ? 1 : 0);
            if (desktop === "yes") expect(result.stderr.toString()).toContain("desktop app needs Vera");
            else expect(result.stdout.toString()).toContain("desktop app needs Vera");
            expect(result.stdout.toString()).toEndWith(`Open a new terminal window, or run: source '${prefix}/.zshrc'\n`);
            expect(readFileSync(join(prefix, ".zshrc"), "utf8")).toContain(pathMarker);
        });
    }
});

test("running install.sh again repairs a build that no longer starts, and keeps a broken download from replacing a working copy", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-install-sh-"));
    try {
        const prefix = join(root, "prefix");
        const share = join(prefix, "share", "vera");
        expect(install(prefix, fakeTarball(root, "vera-aaaa")).exitCode).toBe(0);
        // The installed copy is damaged: it no longer passes its check.
        const installed = join(share, "releases", "vera-aaaa", "vera");
        writeFileSync(installed, "#!/bin/sh\nexit 3\n");
        chmodSync(installed, 0o755);

        const repaired = install(prefix, fakeTarball(root, "vera-aaaa"));
        expect(repaired.exitCode).toBe(0);
        expect(repaired.stdout.toString()).toContain("does not start. Replacing it with the downloaded copy");
        expect(readlinkSync(join(share, "current"))).toBe("releases/vera-aaaa");
        expect(Bun.spawnSync([join(prefix, "bin", "vera")]).stdout.toString()).toBe("vera-aaaa\n");
        expect(readdirSync(join(share, "releases")).filter((name) => name.startsWith(".replaced-"))).toEqual([]);

        // A download of the same build that cannot start never replaces the copy that works.
        const broken = install(prefix, fakeTarball(root, "vera-aaaa", false));
        expect(broken.exitCode).toBe(0);
        expect(broken.stdout.toString()).toContain("already installed");
        expect(Bun.spawnSync([join(prefix, "bin", "vera")]).stdout.toString()).toBe("vera-aaaa\n");
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("when the damaged copy and the download both fail, install.sh puts the old copy back and changes nothing", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-install-sh-"));
    try {
        const prefix = join(root, "prefix");
        const share = join(prefix, "share", "vera");
        expect(install(prefix, fakeTarball(root, "vera-aaaa")).exitCode).toBe(0);
        const installed = join(share, "releases", "vera-aaaa", "vera");
        writeFileSync(installed, "#!/bin/sh\n# damaged\nexit 3\n");
        chmodSync(installed, 0o755);

        const failed = install(prefix, fakeTarball(root, "vera-aaaa", false));
        expect(failed.exitCode).not.toBe(0);
        expect(failed.stderr.toString()).toContain("did not start");
        expect(readFileSync(installed, "utf8")).toContain("# damaged");
        expect(readdirSync(join(share, "releases")).filter((name) => name.startsWith(".replaced-"))).toEqual([]);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

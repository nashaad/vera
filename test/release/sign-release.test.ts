import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { parseSums, signedByReleaseKey } from "../../src/release/signed-sums.ts";

const checkout = resolve(import.meta.dir, "../..");
const HOST = "vera-linux-x64.tar.gz";
const DESKTOP = "vera-desktop-darwin-arm64.tar.gz";
const digest = (text: string): string => createHash("sha256").update(text).digest("hex");

interface Asset { name: string; digest: string }

// A copy of the scripts, so `set` writes keys there, and a `gh` that answers from files.
class SigningTrial {
    readonly root = mkdtempSync(join(tmpdir(), "vera-sign-release-"));
    readonly checkout = join(this.root, "checkout");
    readonly keyPath = join(this.root, "key.pem");
    readonly publicPath = join(this.root, "key.pub.pem");
    readonly uploads = join(this.root, "uploads");
    assets: Asset[] = [
        { name: HOST, digest: `sha256:${digest("host")}` },
        { name: DESKTOP, digest: `sha256:${digest("desktop")}` },
        { name: "install.sh", digest: `sha256:${digest("installer")}` },
    ];
    run = { id: 7, display_title: "Vera v1.2.3 (publish-public)", path: ".github/workflows/release.yml", event: "workflow_dispatch", head_branch: "main", conclusion: "success", head_sha: "abc", html_url: "https://run.test/7" };
    commitStatus = "behind";

    constructor() {
        mkdirSync(join(this.checkout, "scripts"), { recursive: true });
        mkdirSync(this.uploads);
        cpSync(join(checkout, "src/release"), join(this.checkout, "src/release"), { recursive: true });
        for (const name of ["release-keys.ts", "sign-release.ts", "install.sh", "install.ps1"]) {
            cpSync(join(checkout, "scripts", name), join(this.checkout, "scripts", name));
        }
        this.makeKey(this.keyPath, this.publicPath);
        for (const [folder, name, body] of [["vera-linux-x64", HOST, "host"], ["vera-desktop-darwin-arm64", DESKTOP, "desktop"]] as const) {
            mkdirSync(join(this.root, "artifacts", folder), { recursive: true });
            writeFileSync(join(this.root, "artifacts", folder, name), body);
            writeFileSync(join(this.root, "artifacts", folder, `${name}.sha256`), "ignored");
        }
        const bin = join(this.root, "bin");
        mkdirSync(bin);
        writeFileSync(join(bin, "gh"), `#!/bin/sh
case "$1 $2" in
  "api "*/releases\\?*) cat '${this.root}/releases.json' ;;
  "api "*/runs\\?*) cat '${this.root}/runs.json' ;;
  "api "*/compare/*) cat '${this.root}/compare.json' ;;
  "run download") shift 6; cp -R '${this.root}/artifacts/.' "$1" ;;
  "release upload") cp "$4" "$5" '${this.uploads}' ;;
  *) echo "unexpected gh $*" >&2; exit 1 ;;
esac
`, { mode: 0o755 });
    }

    makeKey(path: string, publicPath: string, bits = 4096): void {
        for (const args of [
            ["genpkey", "-algorithm", "RSA", "-pkeyopt", `rsa_keygen_bits:${bits}`, "-out", path],
            ["pkey", "-in", path, "-pubout", "-out", publicPath],
        ]) expect(Bun.spawnSync(["openssl", ...args]).exitCode).toBe(0);
    }

    script(name: string, ...args: string[]): { exit: number; text: string } {
        writeFileSync(join(this.root, "releases.json"), JSON.stringify([{ tag_name: "v1.2.3", draft: true, html_url: "https://release.test", assets: this.assets }]));
        writeFileSync(join(this.root, "runs.json"), JSON.stringify({ workflow_runs: [this.run] }));
        writeFileSync(join(this.root, "compare.json"), JSON.stringify({ status: this.commitStatus }));
        const result = Bun.spawnSync([process.execPath, join(this.checkout, "scripts", name), ...args], {
            env: { ...process.env, PATH: `${join(this.root, "bin")}:${process.env.PATH ?? ""}` },
        });
        return { exit: result.exitCode, text: result.stdout.toString() + result.stderr.toString() };
    }

    sign(keyPath = this.keyPath): { exit: number; text: string } {
        return this.script("sign-release.ts", "1.2.3", "--key", keyPath);
    }

    expectRefused(message: string, keyPath?: string): void {
        const result = this.sign(keyPath);
        expect(result.text).toContain(message);
        expect(result.exit).toBe(1);
        expect(existsSync(join(this.uploads, "SHA256SUMS"))).toBe(false);
    }
}

function withTrial(body: (trial: SigningTrial) => void): void {
    const trial = new SigningTrial();
    try {
        body(trial);
    } finally {
        rmSync(trial.root, { recursive: true, force: true });
    }
}

test("a release key is set in all three files, and signing uploads a list that key signed", () => {
    withTrial((trial) => {
        trial.expectRefused("no release key is set");
        const set = trial.script("release-keys.ts", "set", trial.publicPath);
        expect(set.exit, set.text).toBe(0);
        expect(trial.script("release-keys.ts", "check")).toEqual(set);

        const signed = trial.sign();
        expect(signed.exit, signed.text).toBe(0);
        const list = readFileSync(join(trial.uploads, "SHA256SUMS"));
        const signature = readFileSync(join(trial.uploads, "SHA256SUMS.sig"));
        expect(signedByReleaseKey(list, signature, [readFileSync(trial.publicPath, "utf8")])).toBe(true);
        expect(Object.fromEntries(parseSums(list.toString(), "1.2.3"))).toEqual({ [HOST]: digest("host"), [DESKTOP]: digest("desktop") });
    });
}, 30_000);

test("signing refuses a release page or workflow run that does not match, and a key Vera does not trust", () => {
    withTrial((trial) => {
        expect(trial.script("release-keys.ts", "set", trial.publicPath).exit).toBe(0);
        const assets = trial.assets;
        const run = trial.run;

        trial.assets = assets.map((asset) => asset.name === HOST ? { ...asset, digest: `sha256:${digest("evil")}` } : asset);
        trial.expectRefused(`${HOST} on the release page is not the file the workflow run built`);
        trial.assets = [...assets, { name: "vera-linux-arm64.tar.gz", digest: `sha256:${digest("evil")}` }];
        trial.expectRefused("which the workflow run did not build");
        trial.assets = assets.slice(1);
        trial.expectRefused(`the release is missing ${HOST}`);
        trial.assets = assets;

        for (const change of [
            { display_title: "Vera v1.2.3 (test-only)" },
            { path: ".github/workflows/other.yml" },
            { event: "push" },
            { head_branch: "feature" },
            { conclusion: "failure" },
        ]) {
            trial.run = { ...run, ...change };
            trial.expectRefused("no successful publish-public run");
        }
        trial.run = run;
        trial.commitStatus = "diverged";
        trial.expectRefused("which is not on main");
        trial.commitStatus = "behind";

        const other = join(trial.root, "other.pem");
        trial.makeKey(other, `${other}.pub`);
        trial.expectRefused("that key is not one of the release keys", other);
    });
}, 30_000);

test("the key script refuses private keys, short keys and files that disagree", () => {
    withTrial((trial) => {
        expect(trial.script("release-keys.ts", "set", trial.keyPath).text).toContain("That is a private key");
        const short = join(trial.root, "short.pem");
        trial.makeKey(short, `${short}.pub`, 2048);
        expect(trial.script("release-keys.ts", "set", `${short}.pub`).text).toContain("must be RSA with 4096 bits");
        expect(trial.script("release-keys.ts", "check")).toMatchObject({ exit: 1 });

        expect(trial.script("release-keys.ts", "set", trial.publicPath).exit).toBe(0);
        const installer = join(trial.checkout, "scripts/install.sh");
        writeFileSync(installer, readFileSync(installer, "utf8").replace(/-----BEGIN PUBLIC KEY-----[^-]+-----END PUBLIC KEY-----\n/, ""));
        const check = trial.script("release-keys.ts", "check");
        expect(check.exit).toBe(1);
        expect(check.text).toContain("do not hold the same release keys");
    });
}, 30_000);

test("the updater and both installers in this checkout hold the same release keys", async () => {
    const { readReleaseKeys } = await import("../../scripts/release-keys.ts");
    expect(() => readReleaseKeys(checkout)).not.toThrow();
});

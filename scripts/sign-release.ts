#!/usr/bin/env bun
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";

import { formatSums, signedByReleaseKey, SIGNATURE_NAME, SIGNED_SUMS_NAME, type ReleaseSums } from "../src/release/signed-sums.ts";
import { isReleaseVersion, normalizeReleaseVersion } from "../src/release/version.ts";
import { publicKeyPem, readReleaseKeys } from "./release-keys.ts";

// Signs a drafted or published release on the machine that holds the private key:
//
//   bun run release:sign 0.1.0-alpha.5 --key ~/vera-release-key/vera-release.pem
//
// The files it signs come from the workflow run that built them. Someone who can only edit the release page can
// swap a file there, so that copy is compared with the run's and never signed on its own.

const REPOSITORY = "nashaad/vera";
const ARCHIVE = /^vera-(?:desktop-(?:shell-)?)?(?:darwin|linux|win32)-(?:arm64|x64)\.tar\.gz$/;

interface WorkflowRun {
    readonly id: number;
    readonly display_title: string;
    readonly path: string;
    readonly event: string;
    readonly head_branch: string;
    readonly conclusion: string | null;
    readonly head_sha: string;
    readonly html_url: string;
}

interface Release {
    readonly tag_name: string;
    readonly draft: boolean;
    readonly html_url: string;
    readonly assets: readonly { readonly name: string; readonly digest: string | null }[];
}

function run(command: string, args: readonly string[]): string {
    const result = Bun.spawnSync([command, ...args], { stdin: "inherit", stdout: "pipe", stderr: "inherit" });
    if (result.exitCode !== 0) throw new Error(`${command} ${args[0]} exited ${result.exitCode}`);
    return result.stdout.toString();
}

function github<T>(path: string): T {
    return JSON.parse(run("gh", ["api", `repos/${REPOSITORY}/${path}`])) as T;
}

// The newest successful publishing run for the version, started from main. The run itself checks that the tag it
// builds is on main, and head_sha is the commit the workflow file came from.
function publishingRun(version: string): WorkflowRun {
    const query = "event=workflow_dispatch&branch=main&status=success&per_page=100";
    const { workflow_runs: runs } = github<{ workflow_runs: readonly WorkflowRun[] }>(
        `actions/workflows/release.yml/runs?${query}`,
    );
    const found = runs.find((item) =>
        item.display_title === `Vera v${version} (publish-public)`
        && item.path === ".github/workflows/release.yml"
        && item.event === "workflow_dispatch"
        && item.head_branch === "main"
        && item.conclusion === "success");
    if (found === undefined) throw new Error(`no successful publish-public run was found for Vera ${version}`);
    const { status } = github<{ status: string }>(`compare/refs%2Fheads%2Fmain...${found.head_sha}`);
    if (status !== "behind" && status !== "identical") {
        throw new Error(`the run used the workflow at ${found.head_sha}, which is not on main`);
    }
    return found;
}

function releaseFor(version: string): Release {
    const found = github<readonly Release[]>("releases?per_page=100").find((item) => item.tag_name === `v${version}`);
    if (found === undefined) throw new Error(`there is no release or draft v${version}`);
    return found;
}

function downloadArchives(runId: number, directory: string): ReleaseSums {
    run("gh", ["run", "download", String(runId), "--repo", REPOSITORY, "--dir", directory]);
    const sums = new Map<string, string>();
    for (const path of (readdirSync(directory, { recursive: true }) as string[]).sort()) {
        if (!ARCHIVE.test(basename(path))) continue;
        sums.set(basename(path), createHash("sha256").update(readFileSync(join(directory, path))).digest("hex"));
    }
    return sums;
}

export function requireSameFiles(release: Release, built: ReleaseSums): void {
    const published = release.assets.filter((asset) => ARCHIVE.test(asset.name));
    for (const asset of published) {
        if (!built.has(asset.name)) throw new Error(`the release has ${asset.name}, which the workflow run did not build`);
        if (asset.digest !== `sha256:${built.get(asset.name)}`) {
            throw new Error(`${asset.name} on the release page is not the file the workflow run built. Do not publish it.`);
        }
    }
    for (const name of built.keys()) {
        if (!published.some((asset) => asset.name === name)) throw new Error(`the release is missing ${name}`);
    }
    if (built.size === 0) throw new Error("the workflow run has no release files");
}

// openssl asks for the key's passphrase itself, so this script never holds the key or the passphrase.
function sign(sums: string, keyPath: string, directory: string, trusted: readonly string[]): string[] {
    const list = join(directory, SIGNED_SUMS_NAME);
    const signature = join(directory, SIGNATURE_NAME);
    writeFileSync(list, sums);
    run("openssl", ["dgst", "-sha256", "-sign", keyPath, "-out", signature, list]);
    if (!signedByReleaseKey(readFileSync(list), readFileSync(signature), trusted)) {
        throw new Error("that key is not one of the release keys in this checkout, so nothing was uploaded");
    }
    return [list, signature];
}

function signRelease(version: string, keyPath: string): void {
    const trusted = readReleaseKeys(resolve(import.meta.dir, "..")).map(publicKeyPem);
    if (trusted.length === 0) throw new Error("no release key is set. Run scripts/release-keys.ts set first");
    const release = releaseFor(version);
    const built = publishingRun(version);
    console.log(`Workflow run: ${built.html_url}`);
    const work = mkdtempSync(join(tmpdir(), "vera-sign-"));
    try {
        const sums = downloadArchives(built.id, work);
        requireSameFiles(release, sums);
        const list = formatSums(version, sums);
        console.log(`\n${list}`);
        const files = sign(list, keyPath, work, trusted);
        run("gh", ["release", "upload", release.tag_name, ...files, "--clobber", "--repo", REPOSITORY]);
    } finally {
        rmSync(work, { recursive: true, force: true });
    }
    console.log(`Signed Vera ${version}.`);
    console.log(release.draft ? `Publish the draft at ${release.html_url}` : release.html_url);
}

function parseArguments(args: readonly string[]): { readonly version: string; readonly keyPath: string } {
    const [requested, flag, keyPath, ...rest] = args;
    const version = normalizeReleaseVersion(requested ?? "");
    if (!isReleaseVersion(version) || flag !== "--key" || keyPath === undefined || rest.length > 0) {
        throw new Error("usage: sign-release.ts VERSION --key PRIVATE.pem");
    }
    return { version, keyPath };
}

if (import.meta.main) {
    try {
        const { version, keyPath } = parseArguments(Bun.argv.slice(2));
        signRelease(version, keyPath);
    } catch (error) {
        console.error(`sign release: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
    }
}

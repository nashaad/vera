import { createHash } from "node:crypto";
import {
    chmodSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { expect, test } from "bun:test";
import { VERA_PRODUCT_VERSION } from "../src/release/manifest.ts";

const checker = resolve(import.meta.dir, "..", "scripts", "check-npm-release.ts");

interface RegistryResponse {
    readonly code?: number;
    readonly value?: unknown;
    readonly stderr?: string;
}

interface WorkflowInput {
    readonly default?: string;
    readonly description?: string;
    readonly options?: readonly string[];
}

interface WorkflowStep {
    readonly name?: string;
    readonly run?: string;
    readonly if?: string;
    readonly uses?: string;
    readonly with?: Record<string, string | number>;
    readonly "timeout-minutes"?: number;
}

interface WorkflowJob {
    readonly if?: string;
    readonly needs?: string | readonly string[];
    readonly steps?: readonly WorkflowStep[];
}

interface ReleaseWorkflow {
    readonly on: {
        readonly workflow_dispatch: {
            readonly inputs: Record<string, WorkflowInput>;
        };
    };
    readonly jobs: Record<string, WorkflowJob>;
}

interface IntentGuardResult {
    readonly exitCode: number;
    readonly stderr: string;
    readonly summary: string;
}

const releaseWorkflowPath = resolve(
    import.meta.dir,
    "..",
    ".github",
    "workflows",
    "release.yml",
);
const releaseWorkflow = Bun.YAML.parse(
    readFileSync(releaseWorkflowPath, "utf8"),
) as ReleaseWorkflow;

function runIntentGuard(mode: string, confirmation: string, version = "1.2.3"): IntentGuardResult {
    const root = mkdtempSync(join(tmpdir(), "vera-release-intent-test-"));
    const summaryPath = join(root, "summary.md");
    const script = releaseWorkflow.jobs["validate-request"]?.steps?.[0]?.run;
    if (!script) throw new Error("release intent guard is missing");
    const result = Bun.spawnSync(["sh", "-c", script], {
        stdout: "pipe",
        stderr: "pipe",
        env: {
            ...process.env,
            GITHUB_STEP_SUMMARY: summaryPath,
            RELEASE_MODE: mode,
            PUBLISH_CONFIRMATION: confirmation,
            RELEASE_VERSION: version,
        },
    });
    const summary = Bun.file(summaryPath).size > 0
        ? readFileSync(summaryPath, "utf8")
        : "";
    rmSync(root, { recursive: true, force: true });
    return {
        exitCode: result.exitCode,
        stderr: result.stderr.toString(),
        summary,
    };
}

function runChecker(
    mode: "prepare" | "verify",
    version: string,
    responses: Record<string, RegistryResponse>,
    requireProvenance = false,
): ReturnType<typeof Bun.spawnSync> {
    const root = mkdtempSync(join(tmpdir(), "vera-npm-release-test-"));
    const archive = join(root, "package.tgz");
    const fakeNpm = join(root, "npm");
    writeFileSync(archive, "exact package bytes");
    writeFileSync(fakeNpm, `#!/usr/bin/env bun
const responses = JSON.parse(process.env.FAKE_NPM_RESPONSES ?? "{}");
const key = \`${"${Bun.argv[3]}|${Bun.argv[4]}"}\`;
const response = responses[key];
if (!response) {
    console.error("npm error code E404");
    process.exit(1);
}
if (response.stderr) console.error(response.stderr);
if (response.value !== undefined) console.log(JSON.stringify(response.value));
process.exit(response.code ?? 0);
`);
    chmodSync(fakeNpm, 0o755);
    const args = ["bun", checker, mode, archive, version];
    if (requireProvenance) args.push("--require-provenance");
    const result = Bun.spawnSync(args, {
        stdout: "pipe",
        stderr: "pipe",
        env: {
            ...process.env,
            PATH: `${root}${delimiter}${process.env.PATH ?? ""}`,
            FAKE_NPM_RESPONSES: JSON.stringify(responses),
        },
    });
    rmSync(root, { recursive: true, force: true });
    return result;
}

function integrity(): string {
    return `sha512-${createHash("sha512")
        .update("exact package bytes")
        .digest("base64")}`;
}

test("release workflow defaults to a test-only rehearsal", () => {
    const inputs = releaseWorkflow.on.workflow_dispatch.inputs;
    expect(inputs.release_mode?.default).toBe("test-only");
    expect(inputs.release_mode?.options).toEqual(["test-only", "publish-public"]);
    expect(inputs.release_mode?.description).toContain("runtime TypeScript source");
    expect(inputs.publish_confirmation?.description).toContain(
        "PUBLISH @nashaad/vera SOURCE PUBLICLY",
    );
    expect(releaseWorkflow.jobs["build-package"]?.needs).toBe("validate-request");
    expect(releaseWorkflow.jobs["build-package"]?.if).toBe(
        "${{ !contains(inputs.version, '-') }}",
    );
    expect(releaseWorkflow.jobs.publish?.if).toBe(
        "${{ inputs.release_mode == 'publish-public' && !contains(inputs.version, '-') }}",
    );
    expect(releaseWorkflow.jobs["platform-smoke"]?.needs).toEqual(["validate-request", "build-package"]);
    expect(releaseWorkflow.jobs["container-smoke"]?.needs).toEqual(["validate-request", "build-package"]);
    expect(releaseWorkflow.jobs["release-tarballs"]?.needs).toBe("validate-request");
    expect(releaseWorkflow.jobs["linux-release-smoke"]?.needs).toBe("validate-request");
    expect(releaseWorkflow.jobs["github-release"]?.needs).toEqual([
        "validate-request",
        "release-tarballs", "linux-release-smoke",
    ]);
    const releaseTests = releaseWorkflow.jobs["build-package"]?.steps
        ?.find((step) => step.name === "Run package, installer, and release safety tests")
        ?.run;
    expect(releaseTests).toContain("test/npm-release.test.ts");
});

test("release jobs build the validated commit, so a tag moved during the run changes nothing", () => {
    const pinned = "${{ needs.validate-request.outputs.commit }}";
    for (const name of ["build-package", "platform-smoke", "release-tarballs", "linux-release-smoke", "github-release", "container-smoke"]) {
        const job = releaseWorkflow.jobs[name];
        expect([job?.needs].flat()).toContain("validate-request");
        const checkout = job?.steps?.find((step) => step.name === "Check out tagged source");
        expect(checkout?.with?.ref, name).toBe(pinned);
    }
});

test("release workflow runs desktop journeys before uploading the package", () => {
    const steps = releaseWorkflow.jobs["release-tarballs"]?.steps ?? [];
    const offline = steps.findIndex((step) => step.name === "Validate desktop package offline");
    const journeys = steps.findIndex((step) => step.name === "Run packaged desktop journeys");
    const report = steps.findIndex((step) => step.name === "Upload desktop journey report");
    const upload = steps.findIndex((step) => step.name === "Upload desktop package and app shell");
    expect(offline).toBeGreaterThanOrEqual(0);
    expect(journeys).toBeGreaterThan(offline);
    expect(report).toBeGreaterThan(journeys);
    expect(upload).toBeGreaterThan(report);
    expect(steps[journeys]?.if).toBe("matrix.platform == 'darwin'");
    expect(steps[journeys]?.["timeout-minutes"]).toBe(30);
    expect(steps[journeys]?.run).toContain("bun run test:journeys --feed");
    const artifact = steps[report];
    expect(artifact?.if).toBe("failure() && matrix.platform == 'darwin'");
    expect(artifact?.uses).toBe("actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02");
    expect(artifact?.with?.["if-no-files-found"]).toBe("ignore");
    expect(artifact?.with?.["retention-days"]).toBe(7);
    const name = String(artifact?.with?.name).replace("${{ matrix.arch }}", "arm64");
    expect(new Bun.Glob("vera-*-*").match(name)).toBe(false);
    expect(artifact?.with?.path?.toString().trim().split("\n")).toEqual([
        "${{ runner.temp }}/desktop-journey-report/report.txt",
        "${{ runner.temp }}/desktop-journey-report/*.log",
        "${{ runner.temp }}/desktop-journey-report/*-page.txt",
        "${{ runner.temp }}/desktop-journey-report/*.png",
    ]);
});

test("release source validation accepts stable and prerelease versions", () => {
    const script = releaseWorkflow.jobs["validate-request"]?.steps
        ?.find((step) => step.name === "Validate release source")?.run;
    expect(script).toBeDefined();
    const root = mkdtempSync(join(tmpdir(), "vera-release-source-test-"));
    try {
        writeFileSync(join(root, "git"), '#!/bin/sh\nif [ "$1" = tag ]; then printf "v%s\\n" "$RELEASE_VERSION"; fi\n');
        chmodSync(join(root, "git"), 0o755);
        for (const [version, valid] of [
            ["1.2.3", true],
            ["0.1.0-alpha.1", true],
            ["0.2.0-beta-1", true],
            ["0.2.0-beta-", true],
            ["1.2.3-", false],
            ["1.2.3-alpha..1", false],
            ["01.2.3", false],
        ] as const) {
            const result = Bun.spawnSync(["sh", "-c", script!], {
                env: {
                    ...process.env,
                    PATH: `${root}${delimiter}${process.env.PATH ?? ""}`,
                    GITHUB_REF: "refs/heads/main",
                    RELEASE_VERSION: version,
                },
                stdout: "pipe",
                stderr: "pipe",
            });
            expect(result.exitCode === 0).toBe(valid);
        }
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("release workflow rejects a version that differs from the tagged product", () => {
    const script = releaseWorkflow.jobs["validate-request"]?.steps
        ?.find((step) => step.name === "Validate product version")?.run;
    expect(script).toBeDefined();
    for (const version of [VERA_PRODUCT_VERSION, "9.9.9"]) {
        const result = Bun.spawnSync(["sh", "-c", script!], {
            cwd: resolve(import.meta.dir, ".."),
            env: { ...process.env, RELEASE_VERSION: version },
            stdout: "pipe",
            stderr: "pipe",
        });
        expect(result.exitCode).toBe(version === VERA_PRODUCT_VERSION ? 0 : 1);
        if (version !== VERA_PRODUCT_VERSION) {
            expect(result.stderr.toString()).toContain(
                `requested version ${version} does not match VERA_PRODUCT_VERSION ${VERA_PRODUCT_VERSION}`,
            );
        }
    }
});

test("GitHub release marks versions with a suffix as prereleases", () => {
    const script = releaseWorkflow.jobs["github-release"]?.steps
        ?.find((step) => step.name === "Create draft release")?.run;
    expect(script).toBeDefined();
    const root = mkdtempSync(join(tmpdir(), "vera-github-release-test-"));
    try {
        mkdirSync(join(root, "scripts"));
        mkdirSync(join(root, "dist"));
        writeFileSync(join(root, "scripts", "install.sh"), "installer\n");
        writeFileSync(join(root, "scripts", "uninstall.sh"), "uninstaller\n");
        writeFileSync(join(root, "gh"), '#!/bin/sh\nprintf "%s\\n" "$@" > "$GH_ARGS"\n');
        chmodSync(join(root, "gh"), 0o755);
        for (const version of ["0.1.0-alpha.1", "0.2.0-beta.1", "1.0.0"]) {
            const argsPath = join(root, "args");
            const result = Bun.spawnSync(["sh", "-c", script!], {
                cwd: root,
                env: {
                    ...process.env,
                    PATH: `${root}${delimiter}${process.env.PATH ?? ""}`,
                    GH_ARGS: argsPath,
                    RELEASE_VERSION: version,
                },
                stdout: "pipe",
                stderr: "pipe",
            });
            expect(result.exitCode).toBe(0);
            const args = readFileSync(argsPath, "utf8").trim().split("\n");
            expect(args).toContain(`v${version}`);
            expect(args.includes("--prerelease")).toBe(version.includes("-"));
            expect(args).toContain("dist/install.sh");
            expect(args).toContain("dist/uninstall.sh");
            expect(readFileSync(join(root, "dist", "uninstall.sh"), "utf8")).toBe("uninstaller\n");
        }
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("GitHub release notes come from non-merge commit subjects since the previous reachable tag", () => {
    const root = releaseNotesRoot();
    try {
        const result = runReleaseNotes(root, "0.1.0-alpha.2");
        expect(result.exitCode, result.stderr?.toString()).toBe(0);
        expect(readFileSync(join(root, "dist", "release-notes.md"), "utf8"))
            .toBe("- fix: a thing\n");
        const invocations = readFileSync(join(root, "git-log"), "utf8");
        expect(invocations).toContain("describe --tags --abbrev=0 --match v* v0.1.0-alpha.2^");
        expect(invocations).toContain("--no-merges");
        expect(invocations).toContain("v0.1.0-alpha.1..v0.1.0-alpha.2");
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("a first GitHub release uses the last 50 non-merge commit subjects", () => {
    const root = releaseNotesRoot();
    try {
        const result = runReleaseNotes(root, "0.1.0-alpha.2", { GIT_NO_PREVIOUS: "1" });
        expect(result.exitCode, result.stderr?.toString()).toBe(0);
        expect(readFileSync(join(root, "dist", "release-notes.md"), "utf8"))
            .toBe("- fix: a thing\n");
        const invocations = readFileSync(join(root, "git-log"), "utf8");
        expect(invocations).toContain("--no-merges -n 50 v0.1.0-alpha.2");
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

function releaseNotesRoot(): string {
    const root = mkdtempSync(join(tmpdir(), "vera-release-notes-test-"));
    mkdirSync(join(root, "bin"));
    mkdirSync(join(root, "dist"));
    writeFileSync(
        join(root, "bin", "git"),
        `#!/bin/sh
printf '%s\\n' "$*" >> "$GIT_LOG"
case "$1" in
    describe)
        [ -z "\${GIT_NO_PREVIOUS:-}" ] || exit 128
        printf '%s\\n' v0.1.0-alpha.1
        ;;
    log) printf '%s\\n' '- fix: a thing' ;;
esac
`,
    );
    chmodSync(join(root, "bin", "git"), 0o755);
    return root;
}

function runReleaseNotes(
    root: string,
    version: string,
    extraEnv: Record<string, string> = {},
): ReturnType<typeof Bun.spawnSync> {
    const script = releaseWorkflow.jobs["github-release"]?.steps
        ?.find((step) => step.name === "Generate release notes")?.run;
    expect(script).toBeDefined();
    writeFileSync(join(root, "git-log"), "");
    rmSync(join(root, "dist", "release-notes.md"), { force: true });
    return Bun.spawnSync(["sh", "-c", script!], {
        cwd: root,
        env: {
            ...process.env,
            PATH: `${join(root, "bin")}${delimiter}${process.env.PATH ?? ""}`,
            GIT_LOG: join(root, "git-log"),
            RELEASE_VERSION: version,
            ...extraEnv,
        },
        stdout: "pipe",
        stderr: "pipe",
    });
}

test("all npm publish commands remain in the explicitly gated step", () => {
    const publishSteps = Object.entries(releaseWorkflow.jobs).flatMap(
        ([jobName, job]) => (job.steps ?? [])
            .filter((step) => step.run?.includes("npm publish"))
            .map((step) => ({
                jobName,
                stepName: step.name,
                commandCount: step.run?.match(/npm publish/g)?.length ?? 0,
            })),
    );
    expect(publishSteps).toEqual([{
        jobName: "publish",
        stepName: "Publish verified npm package",
        commandCount: 2,
    }]);
});

test("test-only release intent does not authorize an upload", () => {
    const result = runIntentGuard("test-only", "");
    expect(result.exitCode).toBe(0);
    expect(result.summary).toContain("It will not upload anything to npm.");
});

test("public release intent requires the exact source-publication phrase", () => {
    const rejected = runIntentGuard("publish-public", "publish");
    expect(rejected.exitCode).not.toBe(0);
    expect(rejected.stderr).toContain("requires the exact confirmation phrase");

    const accepted = runIntentGuard(
        "publish-public",
        "PUBLISH @nashaad/vera SOURCE PUBLICLY",
    );
    expect(accepted.exitCode).toBe(0);
    expect(accepted.summary).toContain("runtime TypeScript source");
    expect(accepted.summary).toContain("GitHub repository is private");

    const prerelease = runIntentGuard(
        "publish-public",
        "PUBLISH @nashaad/vera SOURCE PUBLICLY",
        "0.1.0-alpha.1",
    );
    expect(prerelease.exitCode).toBe(0);
    expect(prerelease.summary).toContain("will not upload anything to npm");
});

test("new npm version may advance latest", () => {
    const result = runChecker("prepare", "1.2.3", {
        "@nashaad/vera|dist-tags.latest": { value: "1.2.2" },
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout?.toString()).toContain("publish=true");
});

test("identical published npm version is an idempotent rerun", () => {
    const result = runChecker("prepare", "1.2.3", {
        "@nashaad/vera@1.2.3|dist.integrity": { value: integrity() },
        "@nashaad/vera|dist-tags.latest": { value: "1.2.3" },
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout?.toString()).toContain("publish=false");
});

test("npm release refuses different bytes for an existing version", () => {
    const result = runChecker("prepare", "1.2.3", {
        "@nashaad/vera@1.2.3|dist.integrity": { value: "sha512-different" },
    });
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr?.toString()).toContain("registry integrity differs");
});

test("npm release refuses to move latest backward", () => {
    const result = runChecker("prepare", "1.2.3", {
        "@nashaad/vera|dist-tags.latest": { value: "1.2.4" },
    });
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr?.toString()).toContain("refusing to move npm latest backward");
});

test("npm release verifies bytes, latest, and provenance", () => {
    const result = runChecker("verify", "1.2.3", {
        "@nashaad/vera@1.2.3|dist.integrity": { value: integrity() },
        "@nashaad/vera|dist-tags.latest": { value: "1.2.3" },
        "@nashaad/vera@1.2.3|dist.attestations": {
            value: { provenance: { predicateType: "https://slsa.dev/provenance/v1" } },
        },
    }, true);
    expect(result.exitCode).toBe(0);
    expect(result.stdout?.toString()).toContain('"published":true');
});

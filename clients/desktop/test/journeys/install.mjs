import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const execFileAsync = promisify(execFile);
export const CONTAINMENT_ENTRY = `import "./out-of-sight.cjs";
import { readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, relative } from "node:path";

try {
    const { root } = JSON.parse(readFileSync(new URL("./trial-containment.json", import.meta.url), "utf8"));
    const inside = (value) => {
        const path = relative(realpathSync(root), realpathSync(value));
        return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith("../"));
    };
    for (const [name, value] of [["homedir", homedir()], ["HOME", process.env.HOME], ["TMPDIR", process.env.TMPDIR]]) {
        if (!value || !inside(value)) throw new Error(name + " is outside the trial root");
    }
    for (const name of Object.keys(process.env)) {
        if (name === "VERA_HOME" && process.env[name] && inside(process.env[name])) continue;
        if (name.startsWith("VERA_") && name !== "VERA_RELEASES_API" && name !== "VERA_RELEASES_DOWNLOAD_BASE") {
            throw new Error("Unexpected environment variable " + name);
        }
    }
} catch (error) {
    process.stderr.write("Trial containment failed: " + String(error) + "\\n");
    process.exit(1);
}
`;

function command(file, args) {
    return execFileSync(file, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

export async function installTrial({ root, appPath, repository, env, version }) {
    mkdirSync(join(root, "Applications"), { recursive: true });
    // The feed's installer trusts the key the feed signs with. The checkout's own trusts only the real release keys.
    const installer = join(root, "install.sh");
    const response = await fetch(`${env.VERA_RELEASES_DOWNLOAD_BASE}/install.sh`);
    if (!response.ok) throw new Error(`The feed has no installer: HTTP ${response.status}`);
    writeFileSync(installer, await response.text());
    await execFileAsync("/bin/sh", [installer], {
        cwd: root,
        env: { ...env, VERA_VERSION: version, VERA_DESKTOP: "yes", VERA_NO_MODIFY_PATH: "1", VERA_INSTALL_NO_OPEN: "1", VERA_INSTALL_APPLICATIONS: join(root, "Applications") },
        maxBuffer: 4 * 1024 * 1024,
    });
    command("/usr/bin/codesign", ["--verify", "--deep", "--strict", appPath]);
    const resources = join(appPath, "Contents/Resources/app");
    copyFileSync(join(repository, "clients/desktop/test/out-of-sight.cjs"), join(resources, "out-of-sight.cjs"));
    writeFileSync(join(resources, "trial-containment.json"), JSON.stringify({ root }));
    writeFileSync(join(resources, "hide.mjs"), CONTAINMENT_ENTRY);
    writeFileSync(join(resources, "trial-entry.mjs"), 'import "./hide.mjs";\nimport "./dist/main.js";\n');
    const manifestPath = join(resources, "package.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.main = "trial-entry.mjs";
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 4)}\n`);
    command("/usr/bin/plutil", ["-insert", "LSUIElement", "-bool", "YES", join(appPath, "Contents/Info.plist")]);
    command("/usr/bin/codesign", ["--force", "--deep", "-s", "-", appPath]);
    command("/usr/bin/codesign", ["--verify", "--deep", "--strict", appPath]);
}

export function checkTrialApp(appPath) {
    const resources = join(appPath, "Contents/Resources/app");
    const manifest = JSON.parse(readFileSync(join(resources, "package.json"), "utf8"));
    if (manifest.main !== "trial-entry.mjs" || !existsSync(join(resources, "trial-containment.json")) || !existsSync(join(resources, "out-of-sight.cjs")) || !existsSync(join(resources, "hide.mjs")) || !existsSync(join(resources, "trial-entry.mjs"))) throw new Error("Trial app containment entry is missing");
    if (readFileSync(join(resources, "trial-entry.mjs"), "utf8") !== 'import "./hide.mjs";\nimport "./dist/main.js";\n' || readFileSync(join(resources, "hide.mjs"), "utf8") !== CONTAINMENT_ENTRY) throw new Error("Trial app containment entry changed");
    if (command("/usr/bin/plutil", ["-extract", "LSUIElement", "raw", "-o", "-", join(appPath, "Contents/Info.plist")]).trim() !== "true") throw new Error("Trial app LSUIElement is not enabled");
}

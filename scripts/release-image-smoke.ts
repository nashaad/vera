import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { bundleRelease, RELEASE_EXECUTABLE_NAME } from "../src/release/bundle.ts";

const sourceRoot = resolve(import.meta.dir, "..");

export async function smokeReleaseImage(releaseRoot: string): Promise<string> {
    const release = resolve(releaseRoot);
    const scratch = mkdtempSync(join(tmpdir(), "vera-release-image-"));
    try {
        const home = join(scratch, "home");
        mkdirSync(home);
        for (const name of ["node_modules", "src", "config", "extensions", "clients"]) {
            symlinkSync(join(release, name), join(scratch, name), "junction");
        }
        const dispatcher = readFileSync(join(sourceRoot, "scripts", "release-role-entry.ts"), "utf8")
            .replace(/(["'])\.\.\/(src|clients|extensions)\/([^"']+)\1/g, (_match, _quote, directory: string, path: string) =>
                JSON.stringify(join(sourceRoot, directory, ...path.split("/")))
            );
        const marker = "    default:";
        if (!dispatcher.includes(marker)) throw new Error("Release dispatcher has no default role");
        const entry = join(scratch, "entry.ts");
        writeFileSync(entry, dispatcher.replace(marker,
            "    case \"image-smoke\": {\n"
            + "        const { runImageSmoke } = await import(process.env.VERA_IMAGE_SMOKE_MODULE!);\n"
            + `        const { ImageAttachmentService } = await import(${JSON.stringify(join(sourceRoot, "src", "attachments", "service.ts"))});\n`
            + `        const { IMAGE_ATTACHMENT_LIMITS } = await import(${JSON.stringify(join(sourceRoot, "src", "attachments", "image.ts"))});\n`
            + `        const { SessionStore } = await import(${JSON.stringify(join(sourceRoot, "src", "store", "session-store.ts"))});\n`
            + `        const { saveFeedback } = await import(${JSON.stringify(join(sourceRoot, "src", "feedback", "store.ts"))});\n`
            + "        await runImageSmoke({ ImageAttachmentService, IMAGE_ATTACHMENT_LIMITS, SessionStore, saveFeedback });\n"
            + "        break;\n"
            + "    }\n"
            + marker,
        ));
        await bundleRelease(scratch, sourceRoot, entry);
        const probe = pathToFileURL(join(sourceRoot, "test", "release", "fixtures", "sharp-image-probe.ts")).href;
        const child = Bun.spawnSync([join(scratch, RELEASE_EXECUTABLE_NAME), "--vera-role=image-smoke"], {
            cwd: home,
            env: {
                ...process.env,
                HOME: home,
                VERA_HOME: home,
                NODE_PATH: "",
                VERA_IMAGE_SMOKE_RELEASE: release,
                VERA_IMAGE_SMOKE_MODULE: probe,
            },
            stdout: "pipe",
            stderr: "pipe",
        });
        const stdout = child.stdout.toString();
        const stderr = child.stderr.toString();
        if (child.exitCode !== 0) {
            throw new Error(`Compiled image smoke failed (${child.exitCode}):\n${stdout}${stderr}`);
        }
        return stdout.trim();
    } finally {
        rmSync(scratch, { recursive: true, force: true });
    }
}

if (import.meta.main) {
    const releaseRoot = process.argv[2];
    if (releaseRoot === undefined) throw new Error("usage: release-image-smoke.ts <release-directory>");
    console.log(await smokeReleaseImage(releaseRoot));
}

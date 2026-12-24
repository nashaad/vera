import { expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { windowsInstallerWithKeys } from "../../scripts/release-keys.ts";
import { sha256Of, signedList, TEST_PUBLIC_KEY, type SignedList } from "./signing-fixtures.ts";

const ASSET = "vera-win32-x64.tar.gz";
const source = readFileSync(resolve(import.meta.dir, "../../scripts/install.ps1"), "utf8").replaceAll("\r\n", "\n");
// PowerShell 7 runs the download and signature steps on any system. The rest of the installer needs Windows.
const powershell = Bun.which("powershell.exe") ?? Bun.which("pwsh");
const powershellTest = powershell === null ? test.skip : test;

powershellTest("install.ps1 downloads an archive only for a list a release key signed for that version", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-installer-signature-"));
    const archive = join(root, ASSET);
    writeFileSync(archive, "not an archive");
    const good = signedList("9.9.9", { [ASSET]: sha256Of(archive) });
    const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 4096 });
    const otherKey = publicKey.export({ type: "spki", format: "pem" }).toString();
    let list: SignedList = good;
    let archiveRequested = false;
    const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(request) {
            const path = new URL(request.url).pathname;
            if (path === "/v9.9.9/SHA256SUMS") return new Response(list.text);
            if (path === "/v9.9.9/SHA256SUMS.sig") return new Response(list.signature);
            if (path !== `/v9.9.9/${ASSET}`) return new Response("not found", { status: 404 });
            archiveRequested = true;
            return new Response(Bun.file(archive));
        },
    });
    async function install(served: SignedList, keys: readonly string[]): Promise<string> {
        list = served;
        archiveRequested = false;
        const script = join(root, "install.ps1");
        writeFileSync(script, windowsInstallerWithKeys(source, keys));
        const child = Bun.spawn([powershell!, "-NoProfile", "-NonInteractive", "-File", script], {
            env: {
                ...process.env,
                PSModulePath: undefined,
                PROCESSOR_ARCHITECTURE: "AMD64",
                PROCESSOR_ARCHITEW6432: undefined,
                VERA_VERSION: "9.9.9",
                VERA_RELEASES_DOWNLOAD_BASE: `http://127.0.0.1:${server.port}`,
                NO_PROXY: "127.0.0.1",
            },
            stdout: "ignore",
            stderr: "pipe",
        });
        const errors = await new Response(child.stderr).text();
        expect(await child.exited).toBe(1);
        return errors;
    }
    try {
        const changed = { ...good, text: good.text.replace(/[0-9a-f]{64}/, "1".repeat(64)) };
        for (const [served, keys, message] of [
            [good, [], "no release signing key"],
            [good, [otherKey], "does not match a Vera release key"],
            [changed, [TEST_PUBLIC_KEY], "does not match a Vera release key"],
            [signedList("1.0.0", { [ASSET]: sha256Of(archive) }), [TEST_PUBLIC_KEY], "is not for Vera 9.9.9"],
            [signedList("9.9.9", { "other.tar.gz": sha256Of(archive) }), [TEST_PUBLIC_KEY], `has no signed ${ASSET}`],
        ] as const) {
            expect(await install(served, keys)).toContain(message);
            expect(archiveRequested).toBe(false);
        }

        const wrongSum = await install(signedList("9.9.9", { [ASSET]: "1".repeat(64) }), [TEST_PUBLIC_KEY]);
        expect(wrongSum).toContain("checksum mismatch");

        // The backup key is accepted and the sum matches, so the installer goes on to open the file, which is no archive.
        const opened = await install(good, [otherKey, TEST_PUBLIC_KEY]);
        expect(archiveRequested).toBe(true);
        expect(opened).not.toMatch(/signature|signed|checksum/);
    } finally {
        server.stop(true);
        rmSync(root, { recursive: true, force: true });
    }
}, 90_000);

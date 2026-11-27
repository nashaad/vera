import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cloneVeraHome } from "../src/host/home-clone.ts";
import { defaultHostSocketPath } from "../src/host/lockfile.ts";
import { inProcessWorkerSocket } from "../src/host/pool/in-process.ts";
import { scrubWindowsForeignHostIdentity, windowsPoolReadinessSocket } from "../scripts/dev-tui.ts";

test("matching Windows pipe keys scrub copied live identity only", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-dev-identity-"));
    try {
        const source = join(root, "source");
        const home = join(root, "trial");
        for (const path of [source, home]) {
            mkdirSync(join(path, "runtime", "workers"), { recursive: true });
            writeFileSync(join(path, "runtime", "pipe-key"), `${"a".repeat(64)}\n`);
            for (const name of ["host.json", "host.sock", "host.sock.starting", "workers/w0.json"]) {
                writeFileSync(join(path, "runtime", name), "identity");
            }
        }
        scrubWindowsForeignHostIdentity(source, source, "win32");
        expect(existsSync(join(source, "runtime", "pipe-key"))).toBe(true);
        scrubWindowsForeignHostIdentity(home, source, "win32");
        for (const name of ["pipe-key", "host.json", "host.sock", "host.sock.starting", "workers"]) {
            expect(existsSync(join(home, "runtime", name))).toBe(false);
            expect(existsSync(join(source, "runtime", name))).toBe(true);
        }
    } finally { rmSync(root, { recursive: true, force: true }); }
});

test("different or missing Windows pipe keys preserve trial identity", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-dev-identity-"));
    try {
        const source = join(root, "source");
        const home = join(root, "trial");
        for (const path of [source, home]) mkdirSync(join(path, "runtime"), { recursive: true });
        writeFileSync(join(source, "runtime", "pipe-key"), "source");
        writeFileSync(join(home, "runtime", "pipe-key"), "trial");
        writeFileSync(join(home, "runtime", "host.json"), "identity");
        scrubWindowsForeignHostIdentity(home, source, "win32");
        expect(readFileSync(join(home, "runtime", "host.json"), "utf8")).toBe("identity");
        rmSync(join(source, "runtime", "pipe-key"));
        scrubWindowsForeignHostIdentity(home, source, "win32");
        expect(readFileSync(join(home, "runtime", "pipe-key"), "utf8")).toBe("trial");
        rmSync(join(home, "runtime", "pipe-key"));
        scrubWindowsForeignHostIdentity(home, source, "win32");
        expect(existsSync(join(home, "runtime", "host.json"))).toBe(true);
    } finally { rmSync(root, { recursive: true, force: true }); }
});

test("pool readiness selects Windows host and worker pipes and preserves POSIX paths", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-pool-path-"));
    try {
        expect(windowsPoolReadinessSocket(root, "host", "win32")).toBe(defaultHostSocketPath(root, "win32"));
        expect(windowsPoolReadinessSocket(root, "worker", "win32")).toBe(inProcessWorkerSocket(root, 0, "win32"));
        for (const platform of ["darwin", "linux"] as const) {
            expect(windowsPoolReadinessSocket(root, "host", platform)).toBe(join(root, "runtime", "host.sock"));
            expect(windowsPoolReadinessSocket(root, "worker", platform)).toBe(inProcessWorkerSocket(root, 0, platform));
        }
    } finally { rmSync(root, { recursive: true, force: true }); }
});

test("clone removes live host identity without changing source", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-clone-identity-"));
    try {
        const source = join(root, "source");
        const destination = join(root, "trial");
        mkdirSync(join(source, "runtime"), { recursive: true });
        writeFileSync(join(source, "runtime", "host.json"), "identity");
        await cloneVeraHome({ sourceHome: source, destinationHome: destination });
        expect(existsSync(join(destination, "runtime", "host.json"))).toBe(false);
        expect(readFileSync(join(source, "runtime", "host.json"), "utf8")).toBe("identity");
    } finally { rmSync(root, { recursive: true, force: true }); }
});

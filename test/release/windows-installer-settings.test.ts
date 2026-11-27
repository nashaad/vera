import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

test("Windows installer configures download progress and preserves TLS protocols", () => {
    const installer = readFileSync(resolve(import.meta.dir, "../../scripts/install.ps1"), "utf8");
    const progress = installer.indexOf("$ProgressPreference = 'SilentlyContinue'");
    const tls = installer.indexOf("[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12");
    const download = installer.indexOf("Invoke-WebRequest");
    expect(progress).toBeGreaterThanOrEqual(0);
    expect(tls).toBeGreaterThanOrEqual(0);
    expect(progress).toBeLessThan(download);
    expect(tls).toBeLessThan(download);
});

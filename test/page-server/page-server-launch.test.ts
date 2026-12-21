import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
    pageServerLaunch,
    residentPageServerEntrypoint,
} from "../../src/host/page-server-process.ts";
import {
    checkoutPackRoot,
    packedPageServerRoot,
    RELEASE_PAGE_SERVER_NAME,
} from "../../src/release/layout.ts";

async function withTemp(body: (root: string) => Promise<void>): Promise<void> {
    const root = await mkdtemp(join(tmpdir(), "vera-page-server-launch-"));
    try {
        await body(root);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
}

test("a release root supplies the packed page server binary and its assets", async () => {
    await withTemp(async (root) => {
        const release = join(root, "release");
        expect(pageServerLaunch({ root: release, checkoutRoot: join(root, "checkout") })).toEqual({
            command: [join(release, RELEASE_PAGE_SERVER_NAME)],
            assets: packedPageServerRoot(release),
        });
    });
});

test("a development instance with no pack runs the source page server on this checkout's built page", async () => {
    await withTemp(async (root) => {
        const checkout = join(root, "checkout");
        const assets = join(checkout, "dist", "release", "annex");
        await mkdir(assets, { recursive: true });
        await writeFile(join(assets, "index.html"), "<html></html>\n");
        expect(pageServerLaunch({ root: undefined, checkoutRoot: checkout })).toEqual({
            command: [process.execPath, residentPageServerEntrypoint()],
            assets,
        });
    });
});

test("a development instance with no built page fails and names the pack:web fix", async () => {
    await withTemp(async (root) => {
        const checkout = join(root, "checkout");
        await mkdir(checkout, { recursive: true });
        expect(() => pageServerLaunch({ root: undefined, checkoutRoot: checkout })).toThrow(
            `This checkout has no built page files. Run \`bun run pack:web\` in ${checkout}.`,
        );
    });
});

test("explicit command and assets overrides skip the built-page check", async () => {
    await withTemp(async (root) => {
        const checkout = join(root, "checkout");
        await mkdir(checkout, { recursive: true });
        expect(pageServerLaunch({
            root: undefined,
            checkoutRoot: checkout,
            command: ["/bin/custom-page-server"],
            assets: "/somewhere/assets",
        })).toEqual({
            command: ["/bin/custom-page-server"],
            assets: "/somewhere/assets",
        });
    });
});

test("the source page server entry comes from this module and the checkout pack from the working directory", () => {
    expect(existsSync(residentPageServerEntrypoint())).toBe(true);
    expect(checkoutPackRoot()).toBe(join(process.cwd(), "dist", "release"));
});

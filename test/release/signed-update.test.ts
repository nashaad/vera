import { expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { readdirSync } from "node:fs";

import { findDesktopPackage } from "../../src/release/desktop-packages.ts";
import { currentReleaseBuildId, releasesDirectory } from "../../src/release/layout.ts";
import { signedList, sha256Of, TEST_KEYS, TEST_PUBLIC_KEY } from "./signing-fixtures.ts";
import {
    ASSET,
    assetUrl,
    desktopRoutes,
    desktopTarball,
    NEW_VERSION,
    signedRoute,
    withDesktopUpdate,
    type DesktopUpdateRun,
    type FakeRoute,
} from "./update-fixtures.ts";
import { finalLine, jsonRun } from "./update-json-support.ts";

const LIST = assetUrl(NEW_VERSION).replace(ASSET, "SHA256SUMS");
const SIGNATURE = `${LIST}.sig`;

function otherPublicKey(): string {
    const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    return publicKey.export({ type: "spki", format: "pem" }).toString();
}

function signedRoutes(version: string, sums: Record<string, string>): Record<string, FakeRoute> {
    const { text, signature } = signedList(version, sums);
    return { [LIST]: { body: text }, [SIGNATURE]: { body: signature } };
}

// The update fails with the message, asks for no archive and leaves the old release as it was.
async function expectRefused(
    setup: DesktopUpdateRun,
    routes: Record<string, FakeRoute>,
    message: string,
    releaseKeys: readonly string[] = TEST_KEYS,
): Promise<void> {
    const requested: string[] = [];
    const run = await jsonRun(setup, routes, {
        releaseKeys,
        fetch: (async (input: string) => {
            requested.push(input);
            const route = routes[input] ?? signedRoute(routes, input);
            return new Response(route?.body ?? "", { status: route === undefined ? 404 : route.status ?? 200 });
        }) as unknown as typeof fetch,
    });
    expect(finalLine(run)).toMatchObject({ result: "failed", changed: false });
    expect(String(finalLine(run).message)).toContain(message);
    expect(requested.filter((url) => url.endsWith(".tar.gz"))).toEqual([]);
    expect(currentReleaseBuildId(setup.prefix)).toBe("vera-old");
    expect(readdirSync(releasesDirectory(setup.prefix))).toEqual(["vera-old"]);
}

test("@core an update refuses a release whose checksum list is unsigned, changed or signed by another key", async () => {
    await withDesktopUpdate(async (setup) => {
        const feed = setup.feed();
        const sums = { [ASSET]: sha256Of(setup.tarball) };
        const evil = { [ASSET]: "1".repeat(64) };

        await expectRefused(setup, { ...feed, [SIGNATURE]: { status: 404 } }, "is not signed");
        await expectRefused(setup, { ...feed, [LIST]: { body: signedList(NEW_VERSION, evil).text } }, "does not match a Vera release key");
        await expectRefused(setup, { ...feed, [SIGNATURE]: { body: "" } }, "does not match a Vera release key");
        await expectRefused(setup, { ...feed, ...signedRoutes(NEW_VERSION, sums) }, "does not match a Vera release key", [otherPublicKey()]);
        await expectRefused(setup, feed, "has no release signing key", []);
    });
});

test("@core an update refuses an older release's signed files published as a new version", async () => {
    await withDesktopUpdate(async (setup) => {
        const replayed = signedRoutes("0.1.0-alpha.1", { [ASSET]: sha256Of(setup.tarball) });
        await expectRefused(setup, { ...setup.feed(), ...replayed }, `is not for Vera ${NEW_VERSION}`);
    });
});

test("an update refuses a signed list that is malformed, too large or does not name the archive", async () => {
    await withDesktopUpdate(async (setup) => {
        const feed = setup.feed();
        await expectRefused(setup, { ...feed, ...signedRoutes(NEW_VERSION, { [ASSET]: "short" }) }, "is malformed");
        await expectRefused(setup, { ...feed, ...signedRoutes(NEW_VERSION, { "other.tar.gz": "1".repeat(64) }) }, `has no signed ${ASSET}`);
        await expectRefused(setup, { ...feed, [LIST]: { body: "x".repeat(70_000) } }, "is larger than");
    });
});

test("a `.sha256` file that matches a swapped archive does not get it installed", async () => {
    await withDesktopUpdate(async (setup) => {
        const signed = signedRoutes(NEW_VERSION, { [ASSET]: "2".repeat(64) });
        const run = await jsonRun(setup, { ...setup.feed(), ...signed });
        expect(String(finalLine(run).message)).toBe(`Checksum mismatch for ${ASSET}.`);
        expect(readdirSync(releasesDirectory(setup.prefix))).toEqual(["vera-old"]);
    });
});

test("a desktop package missing from the signed list is not downloaded, and the update is held", async () => {
    await withDesktopUpdate(async (setup) => {
        const desktop = desktopTarball(setup.root, "vera-new", NEW_VERSION);
        const hostOnly = signedRoutes(NEW_VERSION, { [ASSET]: sha256Of(setup.tarball) });
        const run = await jsonRun(setup, { ...setup.feed(), ...desktopRoutes(NEW_VERSION, desktop), ...hostOnly });
        expect(finalLine(run)).toMatchObject({ result: "held", changed: false });
        expect(findDesktopPackage("vera-new", setup.prefix)).toBeUndefined();
    });
});

test("an update signed by a backup key installs", async () => {
    await withDesktopUpdate(async (setup) => {
        const run = await jsonRun(setup, setup.feed(), { releaseKeys: [otherPublicKey(), TEST_PUBLIC_KEY] });
        expect(finalLine(run)).toMatchObject({ result: "done", changed: true });
        expect(currentReleaseBuildId(setup.prefix)).toBe("vera-new");
    }, { recorded: false });
});

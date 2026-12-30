import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PinStore, pinsPath } from "../../clients/desktop/src/pin-store.ts";
import { removeExtension } from "../../src/extensions/manager.ts";
import { installPlugin, removePlugin, setPluginEnabled } from "../../src/plugins/manager.ts";
import { AGENT_PLUGIN_SCHEMA } from "../../src/plugins/naming.ts";
import { veraProfileDirectory } from "../../src/profile-paths.ts";

const PINNED = { sessions: ["crow-1"], projects: ["vera"], pages: ["acme.hoard/loot", "acme.hoard.map/map"] };
const AFTER_REMOVAL = { ...PINNED, pages: ["acme.hoard.map/map"] };

function writeHoard(source: string, version: string): void {
    const host = join(source, "dev.vera", "host");
    mkdirSync(host, { recursive: true });
    writeFileSync(join(source, "plugin.json"), JSON.stringify({
        $schema: AGENT_PLUGIN_SCHEMA, name: "hoard", version, description: "A sample plugin.",
    }));
    writeFileSync(join(host, "vera.extension.json"), JSON.stringify({
        id: "acme.hoard", version, sdk: "1", entrypoint: "extension.ts", capabilities: [],
    }));
    writeFileSync(join(host, "extension.ts"), "export default {};\n");
}

function withHoard(run: (home: string, source: string, store: PinStore) => void): void {
    const root = mkdtempSync(join(tmpdir(), "vera-page-pins-"));
    try {
        const home = join(root, "home");
        const source = join(root, "source");
        writeHoard(source, "1.0.0");
        installPlugin(source, { home });
        const store = new PinStore(pinsPath(veraProfileDirectory(process.env, home)));
        expect(store.save(PINNED)).toBe(true);
        run(home, source, store);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
}

test("@core removing a plugin clears its page pins, and turning it off or updating it does not", () => {
    withHoard((home, source, store) => {
        setPluginEnabled("hoard", false, { home });
        setPluginEnabled("hoard", true, { home });
        writeHoard(source, "1.1.0");
        installPlugin(source, { home });
        expect(store.load()).toEqual(PINNED);

        removePlugin("hoard", { home });
        expect(store.load()).toEqual(AFTER_REMOVAL);
        installPlugin(source, { home });
        expect(store.load()).toEqual(AFTER_REMOVAL);
    });
});

test("@core removing a plugin by its extension id clears its page pins", () => {
    withHoard((home, _source, store) => {
        removeExtension("acme.hoard", { home });
        expect(store.load()).toEqual(AFTER_REMOVAL);
    });
});

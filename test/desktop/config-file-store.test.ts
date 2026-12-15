import { expect, test } from "bun:test";

import { closeConfigFile, configFileOpen, openConfigFile } from "../../clients/ui/src/overlays/store.ts";

test("@core the config editor reports open only between open and close", () => {
    expect(configFileOpen()).toBe(false);
    openConfigFile();
    expect(configFileOpen()).toBe(true);
    closeConfigFile();
    expect(configFileOpen()).toBe(false);
});

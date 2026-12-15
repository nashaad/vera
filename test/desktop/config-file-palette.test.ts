import { expect, test } from "bun:test";

import { CONFIG_FILE_COMMAND } from "../../clients/ui/src/commands/config-file-commands.ts";
import { buildCommandItems, rankItems } from "../../clients/ui/src/overlays/palette.ts";

test("typing json, config or settings lists the config file entry", () => {
    const items = buildCommandItems([{ ...CONFIG_FILE_COMMAND, run: () => {} }], "linux");
    for (const query of ["json", "config", "settings"]) {
        expect(rankItems(items, query).map((ranked) => ranked.item.label)).toContain("Edit config.json");
    }
});

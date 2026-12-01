import { expect, test } from "bun:test";

import { defaultArcPlace, normalizeArcName, readArcDefaults } from "../../src/host/arc-defaults.ts";

test("@core arc place defaults use the device model", () => {
    for (const [model, expected] of [
        ["MacBook Pro", "mbp"],
        ["MacBook Air", "mba"],
        ["Mac mini", "mini"],
        ["Mac Studio", "studio"],
        ["iMac", "imac"],
        ["MACBOOK PRO (2024)", "mbp"],
    ] as const) {
        expect(defaultArcPlace(model, "nash-laptop.local")).toBe(expected);
    }
    expect(defaultArcPlace("Other", "Crow Station.local")).toBe("crow");
    expect(defaultArcPlace(undefined, "42-Station.local")).toBe("p42");
    expect(defaultArcPlace(undefined, "!!!")).toBe("place");
});

test("arc account defaults are valid short names", () => {
    expect(normalizeArcName("Éva Crow", "user", "u")).toBe("evacrow");
    expect(normalizeArcName("42sailor", "user", "u")).toBe("u42sailor");
    expect(normalizeArcName("CrowWithAnUncommonlyLongName", "user", "u")).toBe("crowwithanuncomm");
    expect(normalizeArcName("!!!", "user", "u")).toBe("user");
});

test("defaults read the Mac model and use other device names", async () => {
    let reads = 0;
    const source = {
        platform: "darwin" as const,
        userName: () => "Nash",
        deviceName: () => "nashtop.local",
        modelName: async () => { reads++; return "MacBook Pro"; },
    };
    expect(await readArcDefaults(source)).toEqual({ account: "nash", place: "mbp" });
    expect(reads).toBe(1);
    expect(await readArcDefaults({ ...source, platform: "linux" })).toEqual({ account: "nash", place: "nashtop" });
    expect(reads).toBe(1);
});

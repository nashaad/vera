import { expect, test } from "bun:test";

import { gitSpawnOptions } from "../../clients/shared/git-changes.ts";
import { updateSpawnOptions } from "../../clients/shared/updates.ts";

test("@core background client spawn options preserve platform behavior", () => {
    for (const platform of ["win32", "darwin", "linux"] as const) {
        const update = updateSpawnOptions({ veraCommand: "vera", env: { TEST_UPDATE: "yes" } }, platform);
        expect(update).toEqual({
            env: { ...process.env, TEST_UPDATE: "yes" },
            stdio: ["ignore", "pipe", "pipe"],
            detached: platform !== "win32",
            ...(platform === "win32" ? { windowsHide: true } : {}),
        });
        const git = gitSpawnOptions("/fixture", platform);
        expect(git).toEqual({
            cwd: "/fixture",
            env: {
                ...process.env,
                GIT_OPTIONAL_LOCKS: "0",
                GIT_PAGER: "cat",
                GIT_TERMINAL_PROMPT: "0",
                LC_ALL: "C",
                LANG: "C",
            },
            stdio: ["pipe", "pipe", "pipe"],
            ...(platform === "win32" ? { windowsHide: true } : {}),
        });
    }
    expect(updateSpawnOptions({ veraCommand: "vera" })).toEqual(updateSpawnOptions({ veraCommand: "vera" }, process.platform));
    expect(gitSpawnOptions("/fixture")).toEqual(gitSpawnOptions("/fixture", process.platform));
});

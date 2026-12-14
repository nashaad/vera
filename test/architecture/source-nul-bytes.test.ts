import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dir, "../..");

test("tracked TypeScript files contain no NUL bytes", () => {
    const files = execFileSync("git", ["ls-files", "-z", "--", "*.ts", "*.tsx"], { cwd: root })
        .toString("utf8").split("\0").filter(Boolean);
    const affected = files.filter((file) => readFileSync(resolve(root, file)).includes(0));
    expect(affected).toEqual([]);
});

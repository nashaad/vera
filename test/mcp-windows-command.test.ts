import { expect, test } from "bun:test";
import { stdioCommand } from "../extensions/mcp/rpc.ts";
import { windowsScriptSpawnOptions } from "../src/windows-script.ts";

test("MCP selects the safe Windows script route only for named batch files", () => {
    const env = { ComSpec: "C:\\Windows\\System32\\cmd.exe", PATH: "" };
    for (const name of ["server.cmd", "C:\\tools\\server.BAT"]) {
        const argv = stdioCommand([name, "safe argument"], env, "win32", undefined, () => true);
        expect(argv[0]).toBe(env.ComSpec);
        expect(argv.at(-1)).toContain('"safe argument"');
        expect(windowsScriptSpawnOptions(argv, "win32")).toEqual({ windowsVerbatimArguments: true });
        expect(() => stdioCommand([name, "bad%argument"], env, "win32", undefined, () => true)).toThrow("Cannot safely quote");
    }
    expect(stdioCommand(["server.cmd", "arg"], env, "darwin")).toEqual(["server.cmd", "arg"]);
    expect(stdioCommand(["server", "arg"], env, "win32")).toEqual(["server", "arg"]);
});

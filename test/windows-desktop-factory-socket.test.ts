import { expect, test } from "bun:test";
import { desktopFactorySocket } from "../scripts/dev-desktop-socket.ts";

test("desktop factory checkpoint finds Windows pipes without filesystem checks", async () => {
    const path = (home: string, platform: NodeJS.Platform): string => `${home}:${platform}`;
    const occupied = async (value: string): Promise<boolean> => value === "factory:win32";
    const exists = (value: string): boolean => value === "factory:darwin";
    expect(await desktopFactorySocket("factory", "win32", path, occupied, exists)).toBe("factory:win32");
    expect(await desktopFactorySocket("empty", "win32", path, occupied, exists)).toBeUndefined();
    expect(await desktopFactorySocket("factory", "darwin", path, occupied, exists)).toBe("factory:darwin");
    expect(await desktopFactorySocket("factory", "linux", path, occupied, exists)).toBeUndefined();
});

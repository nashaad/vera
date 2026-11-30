export function backgroundWindowsSpawnOptions(platform: NodeJS.Platform = process.platform): { windowsHide?: true } {
    return platform === "win32" ? { windowsHide: true } : {};
}

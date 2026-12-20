export function audioInputRelativePath(platform: string, arch: string): string {
    const executable = platform === "win32" ? "vera-audio.exe" : "vera-audio";
    return `extensions/voice/bin/${platform}-${arch}/${executable}`;
}

export function audioInputTarget(platform: string, arch: string): { readonly goos: string; readonly goarch: string } {
    const platforms: Readonly<Record<string, string>> = { darwin: "darwin", linux: "linux", win32: "windows" };
    const architectures: Readonly<Record<string, string>> = { x64: "amd64", arm64: "arm64" };
    const goos = platforms[platform];
    const goarch = architectures[arch];
    if (goos === undefined || goarch === undefined) {
        throw new Error(`Unsupported audio helper target: ${platform}-${arch}`);
    }
    return { goos, goarch };
}

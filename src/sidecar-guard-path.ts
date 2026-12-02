export function sidecarGuardRelativePath(platform: string, arch: string): string {
    const executable = platform === "win32" ? "vera-sidecar-guard.exe" : "vera-sidecar-guard";
    return `go/bin/${platform}-${arch}/${executable}`;
}

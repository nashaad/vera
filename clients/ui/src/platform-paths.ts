// POSIX paths start at the root; Windows paths start with a drive letter or a UNC share name.
export function isAbsolutePath(path: string): boolean {
    return path.startsWith("/") || path.startsWith("\\\\") || /^[A-Za-z]:[\\/]/.test(path);
}

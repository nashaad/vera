export function retryWindowsFileOperation<T>(
    operation: () => T,
    platform: NodeJS.Platform = process.platform,
    sleep: (milliseconds: number) => void = Bun.sleepSync,
): T {
    for (let attempt = 0; ; attempt++) {
        try {
            return operation();
        } catch (error) {
            const code = (error as NodeJS.ErrnoException | null)?.code;
            if (platform !== "win32" || attempt >= 3 || !["EBUSY", "EPERM", "EACCES"].includes(code ?? "")) {
                throw error;
            }
            sleep(50);
        }
    }
}

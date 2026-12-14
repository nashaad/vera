// Milliseconds from a monotonic source that a frozen wall or performance clock cannot stall.
export function monotonicNow(): number {
    return Number(process.hrtime.bigint() / 1_000_000n);
}

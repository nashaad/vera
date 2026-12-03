import type { DesktopBridge, ProviderStatus } from "../protocol/bridge.ts";

const running = new WeakSet<object>();

export function beginCatalogRefresh(bridge: object): boolean {
    if (running.has(bridge)) return false;
    running.add(bridge);
    return true;
}

export function endCatalogRefresh(bridge: object): void {
    running.delete(bridge);
}

export function refreshTargets(providers: readonly ProviderStatus[], refreshable: readonly string[] | undefined): readonly ProviderStatus[] {
    const ids = new Set(refreshable ?? []);
    return providers.filter((provider) => provider.enabled && ids.has(provider.id));
}

export async function refreshCatalogs(
    bridge: Pick<DesktopBridge, "refreshCatalog">,
    targets: readonly ProviderStatus[],
    workspace: string | undefined,
    reload: () => Promise<void>,
    progress: (name: string) => void,
): Promise<readonly string[]> {
    const failures: string[] = [];
    for (const provider of targets) {
        progress(provider.name);
        try {
            const result = await bridge.refreshCatalog(provider.id, workspace);
            if (!result.ok) failures.push(`${provider.name}: ${result.reason}`);
        } catch {
            failures.push(`${provider.name}: refresh failed`);
        }
        try {
            await reload();
        } catch {
            failures.push(`${provider.name}: could not reload models`);
        }
    }
    return failures;
}

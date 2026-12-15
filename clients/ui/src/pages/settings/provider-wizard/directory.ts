import type { DirectoryMatch, ProviderStatus } from "../../../protocol/bridge.ts";

export function directoryCountLine(total: number): string {
    return `Type to search ${total} more providers`;
}

// The key step treats a directory choice like a shipped provider that is not yet connected.
export function directoryProvider(match: DirectoryMatch): ProviderStatus {
    return {
        id: match.id,
        name: match.name,
        methods: ["key"],
        connected: false,
        catalog_connected: false,
        enabled: true,
        custom: false,
        endpoint: match.api,
        protocol: match.protocol,
    };
}

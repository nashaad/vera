import type { PluginRecordDto } from "./task-protocol.ts";

/** An installed plugin and the folder it lives in, as the plugin list reports them. */
export interface InstalledPluginLocation {
    readonly path: string;
    readonly record: {
        readonly name: string;
        readonly version?: string;
        readonly description?: string;
        readonly enabled: boolean;
        readonly source: { readonly path: string; readonly catalog?: string };
    };
}

/** A plugin counts as from the catalog only when its install recorded that catalog id. */
export function pluginRecordState(entry: InstalledPluginLocation, signInServers: readonly string[]): PluginRecordDto {
    const record = entry.record;
    return {
        name: record.name,
        ...(record.version === undefined ? {} : { version: record.version }),
        ...(record.description === undefined ? {} : { description: record.description }),
        enabled: record.enabled,
        installed_path: entry.path,
        from_catalog: record.source.catalog === record.name,
        sign_in_servers: signInServers,
    };
}

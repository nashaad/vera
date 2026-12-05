import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { VeraSearchProviderInfo } from "../../sdk/extensions.ts";
import { createAuthStorage, type AuthStorage } from "../../providers/auth-storage.ts";
import { BUILT_IN_PROVIDERS } from "./providers.ts";

export interface SavedChoice { readonly id: string; readonly enabled: boolean }
export interface ProviderEntry<P extends VeraSearchProviderInfo> { readonly provider: P; readonly enabled: boolean }
/** Where a provider's key comes from: a saved credential, its environment variable, nowhere, or none is needed. */
export type SearchKeySource = "saved" | "environment" | "missing" | "none";

const NO_ENVIRONMENT: ReadonlySet<string> = new Set();

export class SearchStore<P extends VeraSearchProviderInfo> {
    constructor(
        private readonly directory: string,
        private readonly registered: () => readonly P[],
        private readonly auth: AuthStorage = createAuthStorage(),
        private readonly env: NodeJS.ProcessEnv = process.env,
        private readonly config: unknown = {},
    ) {}
    private credential(provider: VeraSearchProviderInfo) {
        try { return this.auth.getCredential(`vera.web-search/${provider.id}`); }
        catch { throw new Error("Could not read search credentials."); }
    }
    key(provider: VeraSearchProviderInfo): string | undefined {
        const credential = this.credential(provider);
        return (credential?.type === "api_key" ? credential.key
            : provider.keyEnv ? this.env[provider.keyEnv] : undefined)?.trim() || undefined;
    }
    keySource(provider: VeraSearchProviderInfo): SearchKeySource {
        if (!provider.requiresKey && this.credential(provider)?.type !== "api_key" && !this.key(provider)) return "none";
        if (this.credential(provider)?.type === "api_key") return "saved";
        return this.key(provider) ? "environment" : "missing";
    }
    credentialSource(provider: VeraSearchProviderInfo, reported?: SearchKeySource): string {
        switch (reported ?? this.keySource(provider)) {
            case "none": return "No key required";
            case "saved": return "Saved key";
            case "environment": return `Environment: ${provider.keyEnv}`;
            case "missing": return "Key missing";
        }
    }
    saveKey(provider: VeraSearchProviderInfo, key: string): void {
        if (!key.trim()) throw new Error("A non-empty API key is required.");
        this.auth.setCredential(`vera.web-search/${provider.id}`, { type: "api_key", key: key.trim() });
    }
    removeKey(provider: VeraSearchProviderInfo): void {
        this.auth.deleteCredential(`vera.web-search/${provider.id}`);
    }
    /** The choices stored in providers.json or the extension config; undefined when none is configured. */
    savedChoices(): readonly SavedChoice[] | undefined {
        return this.saved();
    }
    /**
     * Built-in providers appear once connected; other extensions' providers always appear, new ones last.
     * environmentKeys names providers whose key is in the host's environment, which this process cannot read.
     */
    providers(environmentKeys: ReadonlySet<string> = NO_ENVIRONMENT, keySources?: ReadonlyMap<string, SearchKeySource>): readonly ProviderEntry<P>[] {
        const registered = this.registered();
        const byId = new Map(registered.map((provider) => [provider.id, provider]));
        const saved = this.saved();
        const listed = saved ?? registered
            .filter((provider) => isBuiltIn(provider.id) && (keySources === undefined
                ? this.key(provider) !== undefined || environmentKeys.has(provider.id)
                : keySources.get(provider.id) === "saved" || keySources.get(provider.id) === "environment"))
            .map((provider) => ({ id: provider.id, enabled: true }));
        const choices = listed.flatMap((entry): ProviderEntry<P>[] => {
            const provider = byId.get(entry.id);
            return provider ? [{ provider, enabled: entry.enabled }] : [];
        });
        const seen = new Set(listed.map((entry) => entry.id));
        for (const provider of registered) {
            if (!isBuiltIn(provider.id) && !seen.has(provider.id)) choices.push({ provider, enabled: true });
        }
        return choices;
    }
    available(environmentKeys: ReadonlySet<string> = NO_ENVIRONMENT, keySources?: ReadonlyMap<string, SearchKeySource>): readonly P[] {
        const listed = new Set(this.providers(environmentKeys, keySources).map((entry) => entry.provider.id));
        return this.registered().filter((provider) => !listed.has(provider.id));
    }
    save(choices: readonly ProviderEntry<VeraSearchProviderInfo>[]): void {
        const validated = parseChoices(choices.map((entry) => ({ id: entry.provider.id, enabled: entry.enabled })));
        mkdirSync(this.directory, { recursive: true, mode: 0o700 });
        const destination = join(this.directory, "providers.json");
        const temporary = `${destination}.${randomUUID()}.tmp`;
        writeFileSync(temporary, JSON.stringify({ providers: validated }, null, 4) + "\n", { mode: 0o600 });
        renameSync(temporary, destination);
    }
    private saved(): readonly SavedChoice[] | undefined {
        let raw: unknown;
        try { raw = JSON.parse(readFileSync(join(this.directory, "providers.json"), "utf8")); }
        catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("Could not read saved search providers.");
            const configured = this.config !== null && typeof this.config === "object" ? (this.config as Record<string, unknown>).providers : undefined;
            if (configured === undefined) return undefined;
            if (!Array.isArray(configured)) throw new Error("Search providers must be an ordered list.");
            return parseChoices(configured.map((id) => ({ id, enabled: true })));
        }
        if (!raw || typeof raw !== "object") throw new Error("Invalid saved search providers.");
        return parseChoices((raw as Record<string, unknown>).providers);
    }
}

export function isBuiltIn(id: string): boolean {
    return (BUILT_IN_PROVIDERS as readonly string[]).includes(id);
}

/** Providers whose key is in the host's environment; older hosts report no source at all. */
export function environmentKeyIds(keySources: ReadonlyMap<string, SearchKeySource> | undefined): ReadonlySet<string> {
    const ids = new Set<string>();
    for (const [id, source] of keySources ?? []) if (source === "environment") ids.add(id);
    return ids;
}

/** The host's key sources, or undefined when it did not report one for every provider. */
export function reportedKeySources(
    providers: readonly (VeraSearchProviderInfo & { readonly keySource?: SearchKeySource })[],
): ReadonlyMap<string, SearchKeySource> | undefined {
    const entries = providers.flatMap((provider): [string, SearchKeySource][] =>
        provider.keySource === undefined ? [] : [[provider.id, provider.keySource]]);
    if (providers.length === 0 || entries.length !== providers.length) return undefined;
    return new Map(entries);
}

function parseChoices(value: unknown): readonly SavedChoice[] {
    if (!Array.isArray(value)) throw new Error("Invalid saved search providers.");
    const seen = new Set<string>();
    return value.map((entry) => {
        if (!entry || typeof entry !== "object" || typeof entry.id !== "string"
            || typeof entry.enabled !== "boolean" || seen.has(entry.id)) throw new Error("Invalid or duplicate search provider.");
        seen.add(entry.id);
        return { id: entry.id, enabled: entry.enabled };
    });
}

import { isAbsolute, join, normalize, posix, relative, resolve, sep } from "node:path";

/** Guest mount points. Keep in step with go/internal/airlock/config.go. */
export const GUEST_WORKSPACE = "/work";
export const GUEST_LEND_ROOT = "/lend";

export interface AirlockLend {
    readonly id: string;
    readonly host_path: string;
    readonly guest_path: string;
    readonly read_only: boolean;
    readonly expires_at?: number;
}

interface Pair {
    readonly host: string;
    readonly guest: string;
}

/**
 * Maps paths between the host and the VM for the workspace and the current
 * lends. A host path outside them has no guest path: the VM cannot see it,
 * and a tool asked for it is refused rather than run on the host.
 */
export class AirlockPathMap {
    private readonly pairs: readonly Pair[];

    constructor(readonly workspace: string, lends: readonly AirlockLend[] = []) {
        const pairs: Pair[] = [
            { host: normalize(workspace), guest: GUEST_WORKSPACE },
            ...lends.map((lend) => ({ host: normalize(lend.host_path), guest: lend.guest_path })),
        ];
        pairs.sort((a, b) => b.host.length - a.host.length);
        this.pairs = pairs;
    }

    /**
     * Resolves a tool's path input to a guest path. Relative paths start at
     * the workspace; absolute guest paths under /work or /lend are taken as
     * is, so a path copied from bash output works too.
     */
    toGuest(requested: string): string | undefined {
        if (requested.startsWith(GUEST_WORKSPACE + "/") || requested === GUEST_WORKSPACE
            || requested.startsWith(GUEST_LEND_ROOT + "/")) {
            const clean = posix.normalize(requested);
            return this.isGuestMapped(clean) ? clean : undefined;
        }
        const host = isAbsolute(requested) ? normalize(requested) : resolve(this.workspace, requested);
        for (const pair of this.pairs) {
            if (host === pair.host) return pair.guest;
            if (host.startsWith(pair.host + sep)) {
                const rest = relative(pair.host, host).split(sep).join("/");
                return posix.join(pair.guest, rest);
            }
        }
        return undefined;
    }

    /** Maps a guest path back to the host, for display. */
    toHost(guest: string): string | undefined {
        const clean = posix.normalize(guest);
        let best: Pair | undefined;
        for (const pair of this.pairs) {
            if (clean === pair.guest || clean.startsWith(pair.guest + "/")) {
                if (best === undefined || pair.guest.length > best.guest.length) best = pair;
            }
        }
        if (best === undefined) return undefined;
        const rest = clean.slice(best.guest.length).replace(/^\//, "");
        return rest.length === 0 ? best.host : join(best.host, ...rest.split("/"));
    }

    private isGuestMapped(guest: string): boolean {
        return this.pairs.some((pair) => guest === pair.guest || guest.startsWith(pair.guest + "/"));
    }
}

/** The refusal for a path the VM cannot see. */
export function outsideAirlockMessage(requested: string): string {
    return `${requested} is outside the Airlock VM. Only the workspace (at ${GUEST_WORKSPACE}) `
        + "and folders lent for this task are visible. Ask the person to lend the folder if the task needs it.";
}

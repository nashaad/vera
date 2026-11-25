import type { HostLog, HostLogEntry } from "../host/host-log.ts";
import { migrateConfigPool } from "../model/pool-migration.ts";

/** The home paths and log a startup rule works with. */
export interface SavedStateContext {
    readonly home: string;
    readonly configPath: string;
    /** Absent keeps the pool module's own default. */
    readonly poolPath?: string;
    readonly log: HostLog;
}

/** Returns a log entry only when it rewrote something. */
export interface SavedStateRule {
    readonly id: string;
    readonly apply: (context: SavedStateContext) => HostLogEntry | undefined;
}

// Rules repair storage Vera owns and leave a model or provider choice alone.
export const SAVED_STATE_RULES: readonly SavedStateRule[] = [
    {
        id: "pool-file",
        apply: ({ configPath, poolPath }) => {
            const outcome = migrateConfigPool({
                configPath,
                ...(poolPath === undefined ? {} : { poolPath }),
            });
            return outcome.notice === undefined
                ? undefined
                : { type: "pool_migrated", message: outcome.notice };
        },
    },
];

/**
 * Runs the rules in order. A failure is logged and propagates, so startup stops
 * on saved state it could not repair, as it did when the pool move ran alone.
 */
export function reconcileSavedState(
    context: SavedStateContext,
    rules: readonly SavedStateRule[] = SAVED_STATE_RULES,
): void {
    for (const rule of rules) {
        try {
            const change = rule.apply(context);
            if (change !== undefined) context.log(change);
        } catch (error) {
            context.log({
                type: "saved_state_reconcile_failed",
                rule: rule.id,
                message: error instanceof Error ? error.message : String(error),
            });
            throw error;
        }
    }
}

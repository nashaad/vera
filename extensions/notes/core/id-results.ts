import { liftIds, liftIdsWithKnown } from "./ids.ts";
import type { LiftedIds } from "./ids.ts";
import type { MergeConflict, MergeIdChanges } from "./merge3.ts";

interface ReconciliationSources {
    base: LiftedIds;
    mine?: LiftedIds;
    output?: LiftedIds;
}

export function reconcileMergeIds(
    base: string, mine: string, text: string, conflicts: readonly MergeConflict[], ids: MergeIdChanges,
    lifted?: ReconciliationSources,
): MergeIdChanges {
    if (!mine.includes("^")) return ids;
    const known = new Set((lifted?.base ?? liftIds(base)).ids.map((marker) => marker.id));
    const incoming = (lifted?.mine ?? liftIdsWithKnown(mine, known)).ids.map((marker) => marker.id);
    if (incoming.length === 0) return ids;
    for (const id of incoming) known.add(id);
    const merged = new Set((lifted?.output ?? liftIdsWithKnown(text, known)).ids.map((marker) => marker.id));
    const missing = new Set(incoming.filter((id) => !merged.has(id)));
    if (missing.size === 0) return ids;
    const inConflict = new Set(conflicts.flatMap((conflict) => liftIdsWithKnown(conflict.mine, known).ids.map((marker) => marker.id)));
    const aliases = ids.aliases.filter((alias) => !missing.has(alias.id) || !inConflict.has(alias.id));
    const aliasIds = new Set(aliases.map((alias) => alias.id));
    const deletedIds = ids.deletedIds.filter((id) => !missing.has(id) || (!inConflict.has(id) && !aliasIds.has(id)));
    const deleted = new Set(deletedIds);
    const strippedIds = ids.strippedIds.filter((id) => !missing.has(id)
        || (!inConflict.has(id) && !aliasIds.has(id) && !deleted.has(id)));
    const stripped = new Set(strippedIds);
    for (const id of missing) {
        if (!inConflict.has(id) && !aliasIds.has(id) && !deleted.has(id) && !stripped.has(id)) {
            strippedIds.push(id);
            stripped.add(id);
        }
    }
    return { aliases, deletedIds, strippedIds, duplicates: ids.duplicates };
}

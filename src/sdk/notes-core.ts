export { merge3 } from "../../extensions/notes/core/merge3.ts";
export type {
    MergeResult, MergeSuccess, MergeFailure, MergeConflict, MergeIdChanges, MergeIdentityFailure,
} from "../../extensions/notes/core/merge3.ts";
export {
    liftIds, restoreIds, normalizePastedIds, escapeStrayCarets, MissingIdProvenanceError,
} from "../../extensions/notes/core/ids.ts";
export type {
    IdAlias, IdLineSpan, IdProvenance, LiftedId, LiftedIds, RestoredIds, TextRange,
} from "../../extensions/notes/core/ids.ts";
export type { ReparseFailure } from "../../extensions/notes/core/parse.ts";

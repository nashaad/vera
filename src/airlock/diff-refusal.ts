// What a person reads when Vera will not run a diff. Clients match the "Diff unavailable:" prefix.

export const DIFF_REFUSALS = {
    notProtected: "Diff unavailable: Airlock's VM started without protecting this repo's .git. Run `vera host stop`, reopen Vera and run a command.",
    noRecord: "Diff unavailable: Airlock has no record of protecting this repo. Run a command in Vera; if this stays, run `vera install airlock`, then `vera host stop`.",
    insideWritable: "Diff unavailable: this repo is inside a folder Airlock's VM can edit.",
    gitLink: "Diff unavailable: this repo's .git is a link Airlock's VM can change.",
    writableConfig: "Diff unavailable: Airlock's VM can edit this repo's git config.",
    unreadableRecords: "Diff unavailable: Airlock's records in this Vera home cannot be read.",
    unchecked: "Diff unavailable: Vera could not check this repo's git config.",
} as const;

export class DiffUnavailable extends Error {}

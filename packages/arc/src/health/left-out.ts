import type { HealthSources } from "./report-types.ts";

// One sentence per kind of input left out of an assessment, with no indent. Empty when nothing was left out.
export function leftOutLines(sources: HealthSources): string[] {
    const omitted = sources.omitted;
    const counts: [number, string, string][] = [
        [omitted.openTasks, "open task left out.", "open tasks left out."],
        [omitted.finishedTasks, "finished task left out.", "finished tasks left out."],
        [omitted.bodies, "task body left out.", "task bodies left out."],
        [omitted.shortenedBodies, "task body shortened.", "task bodies shortened."],
        [omitted.shortenedNotes.length, "note shortened.", "notes shortened."],
        [omitted.omittedNotes.length, "note left out.", "notes left out."],
        [
            sources.dropped,
            "part of the answer was refused because it named an unknown task or was malformed.",
            "parts of the answer were refused because they named unknown tasks or were malformed.",
        ],
    ];
    return counts
        .filter(([count]) => count > 0)
        .map(([count, one, many]) => `${count} ${count === 1 ? one : many}`);
}

import { leftOutLines } from "../../../../../../packages/arc/src/health/left-out.ts";
import type { HealthReport, HealthSources } from "../../../../../../packages/arc/src/health/report-types.ts";

// "Last assessment: read 34 open tasks and 2 notes (Launch plan, Pricing), with gpt-5.6-luna."
export function lastAssessmentLine(report: HealthReport): string {
    const { sources } = report;
    const tasks = `${sources.openTasks} open ${sources.openTasks === 1 ? "task" : "tasks"}`;
    return `Last assessment: read ${tasks} and ${notesPhrase(sources.notes)}, with ${modelName(report.model)}.`;
}

// The left-out lines as one paragraph. Empty when nothing was left out.
export function leftOutText(sources: HealthSources): string {
    return leftOutLines(sources).join(" ");
}

function notesPhrase(notes: HealthSources["notes"]): string {
    if (notes.length === 0) return "no notes";
    const titles = notes.map((note) => note.title || "Untitled note").join(", ");
    return `${notes.length} ${notes.length === 1 ? "note" : "notes"} (${titles})`;
}

// A model written as vendor/name is shown by its name only.
function modelName(model: string): string {
    return model.slice(model.lastIndexOf("/") + 1);
}

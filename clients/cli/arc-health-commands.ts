import { parseDue } from "../../packages/arc/src/due.ts";
import { runAssessment, type HealthMark, type HealthNote, type HealthReport } from "../../packages/arc/src/index.ts";
import type { ArcHostClient } from "../../src/host/arc-client.ts";
import type { NoteRead } from "../../src/annex/read-note.ts";
import { localTime, renderSavedReport } from "./arc-health-report.ts";
import { checkExtraPositionals, parseFlags } from "./arc-flags.ts";
import { plainField } from "./arc-format.ts";

interface Output { write(text: string): unknown }

export interface HealthCommandContext {
    createClient: () => Promise<ArcHostClient>;
    readNote: (id: string) => Promise<NoteRead>;
    output: Output;
    errorOutput: Output;
}

export const HEALTH_SUBCOMMANDS: ReadonlySet<string> = new Set(["assess", "report", "snooze", "restore"]);

const NOTE_LIMIT = 20;

export async function runArcHealthCommand(command: string, args: readonly string[], context: HealthCommandContext): Promise<number> {
    if (command === "assess") await assess(args, context);
    else if (command === "report") await report(args, context);
    else if (command === "snooze") await snooze(args, context);
    else await restore(args, context);
    return 0;
}

async function assess(args: readonly string[], context: HealthCommandContext): Promise<void> {
    const parsed = parseFlags(args, ["notes"]);
    checkExtraPositionals(parsed, 0);
    const notes = await readNotes(noteIds(parsed.values.notes), context.readNote);
    const client = await context.createClient();
    const saved = await client.getHealth();
    if (saved.assessor !== null) {
        const { provider, model } = saved.assessor;
        context.errorOutput.write(`Assessing with ${plainField(provider)}/${plainField(model)}. This can take a few minutes.\n`);
    }
    const assessed = await runAssessment(client, notes, new Date());
    const marks = (await client.getHealth()).marks;
    writeReport(context.output, assessed, marks, false, parsed.json);
}

async function report(args: readonly string[], context: HealthCommandContext): Promise<void> {
    const parsed = parseFlags(args, []);
    checkExtraPositionals(parsed, 0);
    const client = await context.createClient();
    const saved = await client.getHealth();
    if (parsed.json) {
        context.output.write(`${JSON.stringify({ report: saved.report, marks: saved.marks })}\n`);
        return;
    }
    if (saved.report === null) {
        context.output.write('No assessment yet. Run "vera arc health assess" to make one.\n');
        return;
    }
    const tail = await client.getEventTail();
    context.output.write(renderSavedReport(saved.report, saved.marks, tail.sequence > saved.report.sources.eventSequence));
}

async function snooze(args: readonly string[], context: HealthCommandContext): Promise<void> {
    const parsed = parseFlags(args, ["until"], [], false);
    const key = singleKey(parsed);
    const until = parsed.values.until === undefined ? null : untilInstant(String(parsed.values.until));
    const client = await context.createClient();
    await client.setHealthMark({ kind: "warning", key, until });
    context.output.write(until === null ? "Snoozed until you restore it.\n" : `Snoozed until ${localTime(until)}.\n`);
}

async function restore(args: readonly string[], context: HealthCommandContext): Promise<void> {
    const key = singleKey(parseFlags(args, [], [], false));
    const client = await context.createClient();
    await client.clearHealthMark("warning", key);
    context.output.write("Restored.\n");
}

function writeReport(output: Output, assessed: HealthReport, marks: readonly HealthMark[], changed: boolean, json: boolean): void {
    if (json) {
        output.write(`${JSON.stringify({ report: assessed, marks })}\n`);
        return;
    }
    output.write(renderSavedReport(assessed, marks, changed));
}

// Ids are split on commas, trimmed and de-duplicated, in the order they were typed.
function noteIds(value: unknown): string[] {
    if (typeof value !== "string") return [];
    const ids = [...new Set(value.split(",").map((id) => id.trim()).filter((id) => id.length > 0))];
    if (ids.length > NOTE_LIMIT) throw new Error(`At most ${NOTE_LIMIT} notes can be read.`);
    return ids;
}

// Every note is read before the model is called, so one missing note stops the assessment.
async function readNotes(ids: readonly string[], readNote: HealthCommandContext["readNote"]): Promise<HealthNote[]> {
    const notes: HealthNote[] = [];
    for (const id of ids) {
        const read = await readNote(id);
        if (!read.ok) throw new Error(`Note ${id}: ${read.reason}`);
        notes.push({ id, title: read.title, text: read.text });
    }
    return notes;
}

function singleKey(parsed: ReturnType<typeof parseFlags>): string {
    checkExtraPositionals(parsed, 1);
    const [key] = parsed.positional;
    if (parsed.positional.length !== 1 || !key) throw new Error("invalid command");
    return key;
}

function untilInstant(value: string): string | null {
    return parseDue(value, { now: new Date(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
}

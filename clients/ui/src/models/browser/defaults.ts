import {
    slotOf,
    type AssignedModel,
    type AssignmentId,
    type AssignmentSlot,
    type AssignmentsView,
} from "../../protocol/assignments.ts";

export type SingleSlot = "reviewer" | "compaction";
// What a picker writes: one slot, the classifier's failsafe, a new subagent, or every default.
export type PickTarget = SingleSlot | "failsafe" | "subagent" | "all";
export type JobId = "reviewer" | "compaction";

export interface SlotCopy {
    readonly name: string;
    readonly about: string;
}

export interface UnsetChoice {
    readonly label: string;
    readonly description: string;
}

export const JOB_IDS: readonly JobId[] = ["reviewer", "compaction"];

export const SLOT_COPY: Record<SingleSlot, SlotCopy> = {
    reviewer: { name: "Classifier", about: "Decides whether an action may run in Approve for me." },
    compaction: { name: "Compaction", about: "Summarizes a session that has run long." },
};

export const PICKER_TITLE: Record<PickTarget, string> = {
    reviewer: "Assign the classifier",
    compaction: "Assign a model to compaction",
    failsafe: "Classifier failsafe",
    subagent: "Add a subagent model",
    all: "Assign one model to all",
};

export type ModelNamer = (model: AssignedModel) => string;

// The model config.json names first for a slot; undefined while it is not set.
export function primaryOf(view: AssignmentsView | undefined, id: SingleSlot): AssignedModel | undefined {
    const slot = slotOf(view, id);
    return slot?.bound === true ? slot.declared[0] : undefined;
}

export function failsafeOf(view: AssignmentsView | undefined): AssignedModel | undefined {
    const slot = slotOf(view, "reviewer");
    return slot?.bound === true ? slot.declared[1] : undefined;
}

export function currentOf(view: AssignmentsView | undefined, target: PickTarget): AssignedModel | undefined {
    if (target === "failsafe") return failsafeOf(view);
    if (target === "subagent" || target === "all") return undefined;
    return primaryOf(view, target);
}

export function subagentConfigurationChanged(before: AssignmentsView | undefined, after: AssignmentsView): boolean {
    const previous = slotOf(before, "subagents");
    const current = slotOf(after, "subagents");
    if (!previous || !current) return false;
    if ((previous.allowSelf !== false) !== (current.allowSelf !== false)) return true;
    if (previous.declared.length !== current.declared.length) return true;
    return previous.declared.some((model, index) => {
        const other = current.declared[index];
        return other === undefined || model.provider !== other.provider || model.model !== other.model || model.effort !== other.effort;
    });
}

// A set slot whose first model is not among the ones that can run now.
export function unreachable(slot: AssignmentSlot | undefined): boolean {
    const first = slot?.bound === true ? slot.declared[0] : undefined;
    return first !== undefined && !slot!.running.some((entry) => entry.provider === first.provider && entry.model === first.model);
}

// The picker's first row, which clears the target, and what clearing it means.
export function unsetChoice(target: PickTarget): UnsetChoice | undefined {
    if (target === "subagent" || target === "all") return undefined;
    if (target === "failsafe") return { label: "None", description: "Vera asks you when the classifier cannot answer" };
    return { label: "Not set", description: "Uses the session model" };
}

export function ordinal(position: number): string {
    if (position === 1) return "first";
    if (position === 2) return "second";
    if (position === 3) return "third";
    return `number ${position}`;
}

export function assignedText(target: SingleSlot, value: AssignedModel | undefined, name: ModelNamer, effort?: string): string {
    const slot = SLOT_COPY[target].name;
    if (value === undefined) return `${slot} is not set`;
    return effort === undefined ? `${slot} now uses ${name(value)}` : `${slot} now uses ${name(value)} at ${effort}`;
}

export function failsafeText(value: AssignedModel | undefined, name: ModelNamer): string {
    return value === undefined ? "The classifier has no failsafe" : `The failsafe is now ${name(value)}`;
}

export function subagentAddedText(value: AssignedModel, position: number, name: ModelNamer): string {
    return `Subagents can now run ${name(value)}, ${ordinal(position)} in order`;
}

// How many defaults a write changed, counting each slot's first model and its effort.
export function changedSlots(before: AssignmentsView | undefined, after: AssignmentsView): number {
    return after.slots.filter((slot) => {
        const was = slotOf(before, slot.id);
        const first = slot.bound ? slot.declared[0] : undefined;
        const old = was?.bound === true ? was.declared[0] : undefined;
        return first?.provider !== old?.provider || first?.model !== old?.model || first?.effort !== old?.effort;
    }).length;
}

export function allText(changed: number, value: AssignedModel, name: ModelNamer): string {
    if (changed === 0) return `Every default already uses ${name(value)}`;
    return `${changed} ${changed === 1 ? "default" : "defaults"} now use ${name(value)}`;
}

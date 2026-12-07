import { slotOf, type AssignmentId, type AssignedModel, type AssignmentsView, type TierId } from "../protocol/assignments.ts";
import type { DesktopBridge } from "../protocol/bridge.ts";
import type { ModelEntry } from "./settings.ts";

const QUICK_TASKS = "Quick tasks";
const HARD_PROBLEMS = "Best for hard problems";

// First run fills each background tier that config.json leaves unset. The same roles the starter
// cards use decide the models.
const BACKGROUND_ROLES: readonly { readonly id: TierId; readonly role: string }[] = [
    { id: "snappy", role: QUICK_TASKS },
    { id: "eco", role: QUICK_TASKS },
    { id: "extra", role: HARD_PROBLEMS },
];

// The best-ranked model a provider offers for a role, or undefined when it offers none.
export function backgroundModelFor(
    models: readonly ModelEntry[],
    provider: string,
    role: string,
): AssignedModel | undefined {
    const candidates = models
        .filter((entry) => entry.provider === provider && entry.role === role && entry.available)
        .sort((left, right) => (left.recommendedOrder ?? Number.MAX_SAFE_INTEGER) - (right.recommendedOrder ?? Number.MAX_SAFE_INTEGER));
    const entry = candidates[0];
    return entry === undefined ? undefined : { provider: entry.provider, model: entry.model };
}

// Whether the starter footnote can promise background models: at least one tier has a role to use.
export function hasBackgroundRoles(models: readonly ModelEntry[], provider: string): boolean {
    return models.some((entry) => entry.provider === provider && entry.available
        && (entry.role === QUICK_TASKS || entry.role === HARD_PROBLEMS));
}

// Writes only unset tiers, so an existing assignment is never replaced.
export async function assignOnboardingBackground(
    bridge: Pick<DesktopBridge, "readAssignments" | "editAssignment">,
    models: readonly ModelEntry[],
    provider: string,
): Promise<readonly AssignmentId[]> {
    let view: AssignmentsView;
    try {
        const read = await bridge.readAssignments();
        if (!read.ok) return [];
        view = read;
    } catch {
        return [];
    }
    const assigned: AssignmentId[] = [];
    for (const { id, role } of BACKGROUND_ROLES) {
        if (slotOf(view, id)?.bound === true) continue;
        const model = backgroundModelFor(models, provider, role);
        if (model === undefined) continue;
        try {
            const result = await bridge.editAssignment({ assignment: id, provider: model.provider, model: model.model });
            if (!result.ok) continue;
            view = result.view;
            assigned.push(id);
        } catch {
            continue;
        }
    }
    return assigned;
}

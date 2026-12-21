import type { TaskStatus } from "../types.ts";

export interface HealthLink {
    id: string;
    status: TaskStatus;
    archived: boolean;
}

export interface HealthTask {
    id: string;
    title: string;
    body: string;
    status: TaskStatus;
    priority: number;
    project: string | null;
    epic: string | null;
    createdAt: string;
    updatedAt: string;
    statusChangedAt: string;
    queuePosition: number | null;
    waitsOn: HealthLink[];
}

export interface HealthFinished {
    id: string;
    title: string;
    project: string | null;
    epic: string | null;
    finishedAt: string;
}

export interface HealthInput {
    now: string;
    tasks: HealthTask[];
    finished: HealthFinished[];
}

export interface ConcentrationFinding {
    kind: "concentration";
    prerequisite: string;
    waiting: string[];
}

export interface InversionFinding {
    kind: "inversion";
    prerequisite: string;
    waiting: string[];
}

export interface CycleFinding {
    kind: "cycle";
    tasks: string[];
    // Tasks in the whole tangled group, which can be more than the loop in `tasks`.
    groupSize: number;
}

export interface StuckFinding {
    kind: "stuck";
    task: string;
    waitsOn: string;
    reason: "failed" | "archived";
}

export interface QueueOrderFinding {
    kind: "queueOrder";
    task: string;
    prerequisite: string;
    reason: "queuedLater" | "notQueued";
}

export type HealthFinding =
    | ConcentrationFinding
    | InversionFinding
    | CycleFinding
    | StuckFinding
    | QueueOrderFinding;

export interface HealthChain {
    tasks: string[];
}

// The open work behind one task that waits on no other open task.
export interface HealthRankedChain {
    // The longest path, starting with that task. At most 50.
    tasks: string[];
    // Tasks waiting behind the first one that are not on the path. At most 20.
    others: string[];
    // Every open task waiting behind the first one, directly or not.
    waiting: number;
}

export interface HealthImpact {
    id: string;
    direct: number;
    total: number;
    urgent: number;
}

// An open prerequisite that is not an open task in the input: a todo, or a task in another place.
export interface HealthOutside {
    id: string;
    waiting: string[];
}

export interface HealthProject {
    project: string;
    open: number;
    urgent: number;
    inProgress: number;
    finishedLast30Days: number;
    closedInBulkLast30Days: number;
    lastFinishedAt: string | null;
}

export type LinkDirection = "waits" | "unclear";

export interface PossibleLink {
    task: string;
    waitsOn: string;
    direction: LinkDirection;
    quote: string;
    foundIn: string;
}

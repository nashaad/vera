import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import * as aggregates from "./aggregates.ts";
import * as comments from "./comments.ts";
import * as dependencies from "./dependencies.ts";
import * as healthStore from "./health-store.ts";
import * as events from "./events.ts";
import * as epics from "./epics.ts";
import { exportArcFile } from "./export.ts";
import { ArcStoreError } from "./errors.ts";
import { validateShortName } from "./ids.ts";
import * as identity from "./identity.ts";
import { runStoreIdempotentOperation } from "./idempotent-operation.ts";
import { contextOf, register, unregister } from "./internal.ts";
import * as projects from "./projects.ts";
import * as queue from "./queue.ts";
import * as savedFilters from "./saved-filters.ts";
import { maintainImagesAtOpen } from "./image-refs.ts";
import { migrate, validIncarnation, verifyArcIdentity } from "./schema.ts";
import * as taskDetails from "./task-details.ts";
import * as tasks from "./tasks.ts";
import * as transitions from "./transitions.ts";
import type { ArcStore } from "./types.ts";
import * as versions from "./versions.ts";

export { parseDue } from "./due.ts";
export type { ParseDueOptions } from "./due.ts";
export { ArcStoreError } from "./errors.ts";
export type { ArcStoreErrorCode } from "./errors.ts";
export * from "./operations.ts";
export { ARC_IMAGE_DIRECTORY, ARC_IMAGE_RETENTION_MS, arcImageReferences, getArcImage, putArcImage } from "./images.ts";
export type { ArcImageData, ArcImageStored } from "./images.ts";
export { runIdempotentArcOperation } from "./idempotent-operation.ts";
export type { ArcIdempotencyOptions, ArcIdempotentOperationName, ArcIdempotentOperationResult } from "./idempotent-operation.ts";
export { arcOperationNames } from "./operation-names.ts";
export type * from "./types.ts";
export { importArcDatabase } from "./import.ts";
export { readArcStoreIdentity } from "./identity.ts";
export { assessFacts } from "./health/facts.ts";
export { defaultEvidenceBudgetBytes, selectEvidence } from "./health/evidence.ts";
export { assessmentInstructions, assessmentRequest } from "./health/prompt.ts";
export { readAssessment } from "./health/assessment.ts";
export type * from "./health/report-types.ts";
export type { HealthFacts } from "./health/facts.ts";
export { gatherHealthInput } from "./health/gather.ts";
export { findingText, priorityLabels } from "./health/finding-text.ts";
export type { FindingText, PriorityLabels } from "./health/finding-text.ts";
export { composeReport } from "./health/compose.ts";
export { leftOutLines } from "./health/left-out.ts";
export { runAssessment } from "./health/run.ts";
export type { HealthTaskSource } from "./health/gather.ts";
export { readRecordedDependencies } from "./health/recorded.ts";
export type { RecordedDependencies } from "./health/recorded.ts";
export type { HealthFinding, HealthInput, HealthRankedChain } from "./health/types.ts";

export interface OpenArcStoreOptions {
    path: string;
    account: string;
    place: string;
}

export interface OpenExistingArcStoreOptions extends OpenArcStoreOptions {
    incarnation: string;
}

export function openArcStore(options: OpenArcStoreOptions): ArcStore {
    return openStore(options);
}

// Registers unknown image files and purges one batch. Call once after the store opens.
export function maintainArcImagesAtOpen(store: ArcStore, directory: string): void {
    maintainImagesAtOpen(contextOf(store).db, directory, new Date().toISOString());
}

export function openExistingArcStore(options: OpenExistingArcStoreOptions): ArcStore {
    if (!validIncarnation(options.incarnation) || options.path === ":memory:") {
        throw new ArcStoreError("invalid_request", "Invalid existing Arc store identity");
    }
    return openStore(options, options.incarnation);
}

function openStore(options: OpenArcStoreOptions, expectedIncarnation?: string): ArcStore {
    validateShortName(options.account, "account");
    validateShortName(options.place, "place");
    if (typeof options.path !== "string" || !options.path) throw new ArcStoreError("invalid_request", "Invalid Arc store path");
    if (expectedIncarnation === undefined && options.path !== ":memory:") mkdirSync(dirname(options.path), { recursive: true });
    const db = new Database(options.path, { create: expectedIncarnation === undefined });
    const context = { db, account: options.account, place: options.place };
    let incarnation: string;
    try {
        if (expectedIncarnation !== undefined) verifyArcIdentity(db, options.account, options.place, expectedIncarnation);
        incarnation = migrate(db, options.account, options.place, expectedIncarnation);
    } catch (error) {
        db.close();
        throw error;
    }
    const store: ArcStore = {
        incarnation,
        close() { contextOf(store); unregister(store); db.close(); },
        runIdempotentWrite(name, params, options) { return runStoreIdempotentOperation(contextOf(store), store, name, params, options); },
        setPlace(place) { identity.setPlace(contextOf(store), place); },
        resolveTaskRef(ref) { return tasks.getTask(context, ref)?.id ?? null; },
        recordSession(ref, sessionId) { tasks.recordSession(context, ref, sessionId); },
        listTaskSessions(ref, options) { return tasks.listTaskSessions(context, ref, options); },
        getRecentTaskSession(ref) { return tasks.getRecentTaskSession(context, ref); },
        createTask(input, options) { return tasks.createTask(context, input, "task", options); },
        getTask(ref) { return tasks.getTask(context, ref); },
        updateTask(ref, patch, options) { return tasks.updateTask(context, ref, patch, undefined, options); },
        archiveTask(ref, options) { return tasks.archiveTask(context, ref, undefined, options); },
        listTasks(options = {}) { return tasks.listTasks(context, { ...options, kind: options.kind === undefined ? "task" : options.kind }); },
        listQueue(options) { return queue.listQueue(context, options); },
        listTaskDetails(options) { return taskDetails.listTaskDetails(context, options); },
        isQueued(ref) { return queue.isQueued(context, ref); },
        enqueueTask(ref) { queue.enqueueTask(context, ref); },
        dequeueTask(ref) { queue.dequeueTask(context, ref); },
        moveQueuedTask(ref, direction, project) { queue.moveQueuedTask(context, ref, direction, project); },
        moveQueuedTaskTo(ref, target, placement, project) { queue.moveQueuedTaskTo(context, ref, target, placement, project); },
        countTasks(options = {}, groupBy) { return aggregates.countTasks(context, { ...options, kind: options.kind === undefined ? "task" : options.kind }, groupBy); },
        transitionTask(ref, transition, options) { return transitions.transitionTask(context, ref, transition, options); },
        listReady(options) { return transitions.listReady(context, options); },
        addDependency(ref, dependencyRef, options) { dependencies.addDependency(context, ref, dependencyRef, options); },
        removeDependency(ref, dependencyRef, options) { dependencies.removeDependency(context, ref, dependencyRef, options); },
        listDependencies(ref, options) { return dependencies.listDependencies(context, ref, options); },
        listDependents(ref, options) { return dependencies.listDependents(context, ref, options); },
        addComment(ref, input, options) { return comments.addComment(context, ref, input, options); },
        listComments(ref, options) { return comments.listComments(context, ref, options); },
        listBodyVersions(ref, options) { return versions.listBodyVersions(context, ref, options); },
        getBodyVersion(ref, version) { return versions.getBodyVersion(context, ref, version); },
        listEvents(options) { return events.listEvents(context, options); },
        getEventTail() { return events.getEventTail(context); },
        createSavedFilter(input) { return savedFilters.createSavedFilter(context, input); },
        getSavedFilter(id) { return savedFilters.getSavedFilter(context, id); },
        updateSavedFilter(id, input) { return savedFilters.updateSavedFilter(context, id, input); },
        listSavedFilters(options) { return savedFilters.listSavedFilters(context, options); },
        deleteSavedFilter(id) { savedFilters.deleteSavedFilter(context, id); },
        getHealth() { return healthStore.getHealth(context); },
        saveHealthReport(report) { healthStore.saveHealthReport(context, report); },
        setHealthMark(input) { return healthStore.setHealthMark(context, input); },
        clearHealthMark(kind, key) { healthStore.clearHealthMark(context, kind, key); },
        createTodo(input, options) { return tasks.createTask(context, input, "todo", options); },
        getTodo(ref) { const task = tasks.getTask(context, ref); return task?.kind === "todo" ? task : null; },
        updateTodo(ref, patch, options) { return tasks.updateTask(context, ref, patch, "todo", options); },
        archiveTodo(ref, options) { return tasks.archiveTask(context, ref, "todo", options); },
        listTodos(options = {}) {
            if (options.kind && options.kind !== "todo") throw new ArcStoreError("invalid_request", "Invalid todo kind filter");
            return tasks.listTasks(context, { ...options, kind: "todo" });
        },
        countTodos(options = {}, groupBy) {
            if (options.kind && options.kind !== "todo") throw new ArcStoreError("invalid_request", "Invalid todo kind filter");
            if (groupBy !== "status" && groupBy !== "place") throw new ArcStoreError("invalid_request", "Invalid todo grouping");
            return aggregates.countTasks(context, { ...options, kind: "todo" }, groupBy);
        },
        createProject(input) { return projects.createProject(context, input); },
        getProject(ref) { return projects.getProject(context, ref); },
        updateProject(ref, patch) { return projects.updateProject(context, ref, patch); },
        archiveProject(ref) { return projects.archiveProject(context, ref); },
        listProjects(options) { return projects.listProjects(context, options); },
        countProjects(options, groupBy) { return aggregates.countProjects(context, options, groupBy); },
        projectProgress(refs) { return aggregates.projectProgress(context, refs); },
        createEpic(input) { return epics.createEpic(context, input); },
        getEpic(ref) { return epics.getEpic(context, ref); },
        updateEpic(ref, patch) { return epics.updateEpic(context, ref, patch); },
        archiveEpic(ref) { return epics.archiveEpic(context, ref); },
        unarchiveEpic(ref) { return epics.unarchiveEpic(context, ref); },
        listEpics(options) { return epics.listEpics(context, options); },
        epicProgress(refs) { return epics.epicProgress(context, refs); },
        exportArc(destinationPath) { return exportArcFile(context, destinationPath); },
        identity() { return { account: context.account, place: context.place }; },
    };
    register(store, context);
    return store;
}

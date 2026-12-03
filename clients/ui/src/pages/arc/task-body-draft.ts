export interface TaskBodySnapshot {
    taskId: string;
    body: string;
    bodyVersion?: number;
}

export interface TaskBodySave {
    body: string;
    baseVersion: number;
}

export interface TaskBodyDraft {
    taskId: string;
    body: string;
    baseBody: string;
    baseVersion?: number;
    server: TaskBodySnapshot;
    saving: TaskBodySave | null;
    error: string | null;
    switchedTo: TaskBodySnapshot | null;
}

export function validTaskBodyVersion(version: number | undefined): version is number {
    return version !== undefined && Number.isSafeInteger(version) && version >= 1;
}

export function createTaskBodyDraft(snapshot: TaskBodySnapshot): TaskBodyDraft {
    return {
        taskId: snapshot.taskId,
        body: snapshot.body,
        baseBody: snapshot.body,
        baseVersion: snapshot.bodyVersion,
        server: snapshot,
        saving: null,
        error: null,
        switchedTo: null,
    };
}

export function isTaskBodyDirty(state: TaskBodyDraft): boolean {
    return state.body !== state.baseBody || state.saving !== null;
}

export function hasTaskBodyConflict(state: TaskBodyDraft): boolean {
    return state.server.body !== state.baseBody || state.server.bodyVersion !== state.baseVersion;
}

export function receiveTaskBody(state: TaskBodyDraft, snapshot: TaskBodySnapshot): TaskBodyDraft {
    if (snapshot.taskId !== state.taskId) {
        return isTaskBodyDirty(state)
            ? { ...state, switchedTo: snapshot }
            : createTaskBodyDraft(snapshot);
    }
    if (
        validTaskBodyVersion(snapshot.bodyVersion)
        && validTaskBodyVersion(state.server.bodyVersion)
        && snapshot.bodyVersion < state.server.bodyVersion
    ) {
        return state;
    }
    if (isTaskBodyDirty(state)) {
        return { ...state, server: snapshot, switchedTo: null };
    }
    return createTaskBodyDraft(snapshot);
}

export function editTaskBody(state: TaskBodyDraft, body: string): TaskBodyDraft {
    return { ...state, body, error: null };
}

export function beginTaskBodySave(state: TaskBodyDraft): TaskBodyDraft {
    if (state.saving || state.switchedTo || !validTaskBodyVersion(state.baseVersion) || state.body === state.baseBody) {
        return state;
    }
    return {
        ...state,
        saving: { body: state.body, baseVersion: state.baseVersion },
        error: null,
    };
}

export function failTaskBodySave(state: TaskBodyDraft, message: string): TaskBodyDraft {
    if (!state.saving) {
        return state;
    }
    return { ...state, saving: null, error: message || "Save failed. Try again." };
}

export function finishTaskBodySave(state: TaskBodyDraft, result: { body: string; bodyVersion: number }): TaskBodyDraft {
    if (!state.saving) {
        return state;
    }
    const server = validTaskBodyVersion(state.server.bodyVersion) && state.server.bodyVersion > result.bodyVersion
        ? state.server
        : { taskId: state.taskId, ...result };
    return {
        ...state,
        body: state.body === state.saving.body ? result.body : state.body,
        baseBody: result.body,
        baseVersion: result.bodyVersion,
        server,
        saving: null,
        error: null,
    };
}

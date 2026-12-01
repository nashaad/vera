import { ArcHostError, type ArcHostClient } from "../../src/host/arc-client.ts";
import type { CommentInput, CommentListOptions, EventListOptions, ProjectGroupBy, ProjectListOptions, SavedFilterInput, TaskGroupBy, TaskListOptions, TaskTransition, TodoGroupBy } from "../../packages/arc/src/types.ts";
import { epicRef, normalizeEpic, parseFlags, print } from "./arc.ts";
import { plainField } from "./arc-format.ts";
import { checkExtraPositionals, checkTodoFilters } from "./arc-flags.ts";

interface Output { write(text: string): unknown }

const page = ["limit", "cursor"];
const taskFilters = ["order", "includeArchived", "status", "project", "epic", "parent", "kind", "q", "topic", "assignee", "commentKind", "maxPriority", "staleAfterMs"];
const transitions = ["publish", "start", "review", "done", "fail", "release", "block", "unblock", "breakdown"];

function integer(value: string | undefined, label: string): number {
    if (!value || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error(`${label} needs an integer`);
    return Number(value);
}

function positions(values: string[], count: number): void {
    if (values.length !== count || values.some((value) => !value)) throw new Error("invalid command");
}

function filterInput(values: Record<string, unknown>): SavedFilterInput {
    if (typeof values.name !== "string" || typeof values.filter !== "string" || typeof values.view !== "string") throw new Error("name, filter and view are required");
    try {
        return { name: values.name, filter: JSON.parse(values.filter), view: JSON.parse(values.view) };
    } catch {
        throw new Error("filter and view must be JSON");
    }
}

export async function runArcExtended(args: readonly string[], factory: () => Promise<ArcHostClient>, output: Output): Promise<boolean> {
    const [noun, action, subaction] = args;
    const lifecycle = noun === "task" && action !== undefined && transitions.includes(action);
    const nested = noun === "task" && ["comment", "dependency", "dependent", "history"].includes(action ?? "");
    const supported = lifecycle || nested || (noun === "task" && ["ready", "sessions", "count"].includes(action ?? ""))
        || (noun === "todo" && action === "count") || (noun === "project" && ["progress", "count"].includes(action ?? "")) || (noun === "epic" && action === "progress")
        || (noun === "event" && action === "list") || (noun === "filter" && ["list", "show", "new", "edit", "delete", "run"].includes(action ?? ""));
    if (!supported) return false;
    if (nested) {
        const valid = action === "comment" ? ["add", "list"]
            : action === "dependency" ? ["add", "remove", "list"]
            : action === "dependent" ? ["list"] : ["list", "show", "restore"];
        if (!valid.includes(subaction ?? "")) throw new Error("invalid command");
    }
    let allowed: string[] = [];
    if (lifecycle && ["fail", "block", "unblock"].includes(action!)) allowed = ["reason"];
    else if (noun === "task" && action === "ready") allowed = page;
    else if (noun === "task" && action === "sessions") allowed = page;
    else if (nested && action === "comment" && subaction === "add") allowed = ["kind", "entryKind"];
    else if (nested && action === "comment" && subaction === "list") allowed = [...page, "kind", "entryKind"];
    else if (nested && (action === "dependency" || action === "dependent") && subaction === "list") allowed = [...page, "order", "excludeArchived"];
    else if (nested && action === "history" && subaction === "list") allowed = page;
    else if (noun === "event") allowed = [...page, "afterSequence", "task", "topic", "kind"];
    else if (noun === "filter" && (action === "list" || action === "run")) allowed = page;
    else if (noun === "filter" && (action === "new" || action === "edit")) allowed = action === "new" ? ["filter", "view"] : ["name", "filter", "view"];
    else if (action === "count") allowed = noun === "project"
        ? [...page, "order", "includeArchived", "status", "groupBy"]
        : [...page, ...taskFilters, "groupBy"];
    const parsed = parseFlags(args.slice(nested ? 3 : 2), allowed, action === "count" && noun !== "project" ? ["project", "epic", "parent", "assignee"] : []);
    const { positional: p, values: v, json } = parsed;
    const maximum = nested ? (subaction === "add" || subaction === "remove" || subaction === "show" || subaction === "restore" ? 2 : 1)
        : (noun === "project" || noun === "epic") && action === "progress" ? 200
        : lifecycle || action === "sessions" || (noun === "filter" && action !== "list") ? 1 : 0;
    checkExtraPositionals(parsed, maximum, noun === "filter" && action === "new" ? "name" : undefined);
    if (noun === "todo" && action === "count") checkTodoFilters(v);
    normalizeEpic(v);
    if (noun === "filter" && action === "new" && p.length === 1 && !p[0]?.trim()) throw new Error("Filter name is required");
    if (nested) {
        positions(p, subaction === "add" || subaction === "remove" || subaction === "show" || subaction === "restore" ? 2 : 1);
    } else if ((noun === "project" || noun === "epic") && action === "progress") {
        if (p.length < 1 || p.length > 200 || p.some((value) => !value)) throw new Error(`${noun} progress needs 1 to 200 references`);
    } else {
        positions(p, lifecycle || action === "sessions" || (noun === "filter" && action !== "list") ? 1 : 0);
    }
    if (noun === "event" && v.cursor !== undefined && v.afterSequence !== undefined) throw new Error("--cursor and --after-sequence are mutually exclusive");
    if (action === "count" && typeof v.groupBy !== "string") throw new Error("--group-by is required");
    if (lifecycle && typeof v.reason === "string" && Buffer.byteLength(v.reason, "utf8") > 64 * 1024) {
        throw new Error("reason exceeds 65536 UTF-8 bytes");
    }
    const client = await factory();
    let result: unknown;
    if (lifecycle) {
        positions(p, 1);
        result = await client.transitionTask(p[0]!, action as TaskTransition, v.reason as string | undefined);
    } else if (noun === "task" && action === "ready") {
        positions(p, 0);
        result = await client.listReady(v);
    } else if (noun === "task" && action === "sessions") {
        positions(p, 1);
        result = await client.listTaskSessions(p[0]!, v);
    } else if (nested && action === "comment") {
        if (subaction === "add") {
            positions(p, 2);
            if (v.entryKind === "close" && v.kind !== undefined) throw new Error("close cannot have a comment kind");
            result = await client.addComment(p[0]!, { body: p[1], ...(v.kind === undefined ? {} : { commentKind: v.kind }), ...(v.entryKind === undefined ? {} : { kind: v.entryKind }) } as CommentInput);
        } else if (subaction === "list") {
            positions(p, 1);
            const { kind, entryKind, ...options } = v;
            if ((kind !== undefined && !["", "decided", "accepted", "sent_back", "finding", "status"].includes(String(kind)))
                || (entryKind !== undefined && !["block", "comment", "unblock", "close", "edit"].includes(String(entryKind)))) {
                throw new Error("Invalid comment kind. Accepted --kind values: empty, decided, accepted, sent_back, finding, status; --entry-kind values: block, comment, unblock, close, edit");
            }
            result = await client.listComments(p[0]!, { ...options, ...(kind === undefined ? {} : { commentKind: kind }), ...(entryKind === undefined ? {} : { kind: entryKind }) } as CommentListOptions);
        } else throw new Error("invalid command");
    } else if (nested && (action === "dependency" || action === "dependent")) {
        if (subaction === "list") {
            positions(p, 1);
            const { excludeArchived, ...options } = v;
            const opts = { ...options, includeArchived: excludeArchived !== true };
            result = action === "dependency" ? await client.listDependencies(p[0]!, opts) : await client.listDependents(p[0]!, opts);
        } else if (action === "dependency" && (subaction === "add" || subaction === "remove")) {
            positions(p, 2);
            result = subaction === "add" ? await client.addDependency(p[0]!, p[1]!) : await client.removeDependency(p[0]!, p[1]!);
        } else throw new Error("invalid command");
    } else if (nested && action === "history") {
        if (subaction === "list") {
            positions(p, 1);
            result = await client.listBodyVersions(p[0]!, v);
        } else if (subaction === "show" || subaction === "restore") {
            positions(p, 2);
            const version = await client.getBodyVersion(p[0]!, integer(p[1], "version"));
            if (version === null) throw new Error("body version not found");
            if (subaction === "show") result = version;
            else {
                const task = await client.getTask(p[0]!);
                if (task === null) throw new Error("task not found");
                result = await client.updateTask(p[0]!, { body: version.body }, { baseVersion: task.bodyVersion });
            }
        } else throw new Error("invalid command");
    } else if (noun === "event") {
        positions(p, 0);
        if (v.cursor !== undefined && v.afterSequence !== undefined) throw new Error("--cursor and --after-sequence are mutually exclusive");
        const { kind, ...options } = v;
        result = await client.listEvents({ ...options, ...(kind === undefined ? {} : { kinds: String(kind).split(",").map((value) => value.trim()) }) } as EventListOptions);
    } else if (noun === "filter") {
        if (action === "list") {
            positions(p, 0);
            result = await client.listSavedFilters(v);
        } else if (action === "new") {
            positions(p, 1);
            result = await client.createSavedFilter(filterInput({ ...v, name: p[0] }));
        } else {
            positions(p, 1);
            const id = integer(p[0], "filter id");
            try {
                if (action === "edit") result = await client.updateSavedFilter(id, filterInput(v));
                else if (action === "delete") {
                    result = await client.deleteSavedFilter(id);
                    if (!json) {
                        output.write(`Deleted filter ${plainField(id)}.\n`);
                        return true;
                    }
                } else {
                    const saved = await client.getSavedFilter(id);
                    if (saved === null) throw new Error("Filter not found");
                    result = action === "show" ? saved : await client.listTasks({ ...saved.filter, ...v } as TaskListOptions);
                }
            } catch (error) {
                if (error instanceof ArcHostError && error.code === "not_found") throw new Error("Filter not found");
                throw error;
            }
        }
    } else if (action === "count") {
        positions(p, 0);
        const { groupBy, ...options } = v;
        if (typeof groupBy !== "string") throw new Error("--group-by is required");
        if (noun === "project") result = await client.countProjects(options as ProjectListOptions, groupBy as ProjectGroupBy);
        else if (noun === "task") result = await client.countTasks(options as TaskListOptions, groupBy as TaskGroupBy);
        else result = await client.countTodos(options as TaskListOptions, groupBy as TodoGroupBy);
    } else {
        if (p.length < 1 || p.length > 200 || p.some((value) => !value)) throw new Error("project progress needs 1 to 200 names");
        result = noun === "epic" ? await client.epicProgress(p.map(epicRef)) : await client.projectProgress(p);
    }
    if (result === null && !(nested && action === "dependency") && !(noun === "filter" && action === "delete")) throw new Error("not found");
    print(output, result === undefined ? null : result, json, true);
    return true;
}

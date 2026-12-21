import { resolve } from "node:path";
import { parseDue } from "../../packages/arc/src/due.ts";
import { ArcStoreError } from "../../packages/arc/src/errors.ts";
import { runArcHealth } from "./arc-health.ts";
import { HEALTH_SUBCOMMANDS, runArcHealthCommand } from "./arc-health-commands.ts";
import type { NoteRead } from "../../src/page-server/read-note.ts";
import { runArcWait } from "./arc-wait.ts";
import { runArcExtended } from "./arc-extended.ts";
import { bounded, checkExtraPositionals, checkTodoFilters, parseFlags } from "./arc-flags.ts";
import { arcErrorMessage, arcStoreUnavailable, plainField } from "./arc-format.ts";

export { parseFlags } from "./arc-flags.ts";
import type { ArcHostClient } from "../../src/host/arc-client.ts";
import type { Project, ProjectInput, ProjectListOptions, Task, TaskInput, TaskListOptions, TodoInput } from "../../packages/arc/src/index.ts";

interface Output { write(text: string): unknown }
type Noun = "task" | "todo" | "project" | "epic";

const fields: Record<Noun, readonly string[]> = {
    task: ["title", "body", "status", "priority", "topic", "project", "epic", "parent", "assignee", "dueAt", "createdSession"],
    todo: ["title", "body", "status", "priority", "topic", "assignee", "dueAt", "createdSession"],
    project: ["name", "brief", "status", "targetDate"],
    epic: ["project", "name", "brief", "status", "targetDate"],
};
const nullable = ["epic", "project", "parent", "assignee", "dueAt", "createdSession", "targetDate"];
export function epicRef(value: string): string | number {
    return /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : value;
}

export function normalizeEpic(values: Record<string, unknown>): void {
    if (typeof values.epic === "string") values.epic = epicRef(values.epic);
}

type ListRecord = Omit<Task, "body"> | Project;

function line(record: ListRecord): string {
    return "shortId" in record
        ? `${plainField(record.shortId)}\t${plainField(record.status)}\t${plainField(record.title)}\tp${plainField(record.priority)}`
        : "projectName" in record ? `${plainField(record.key)}\t${plainField(record.projectName)}\t${plainField(record.name)}\t${plainField(record.status)}`
        : `${plainField(record.name)}\t${plainField(record.status)}`;
}

export function print(output: Output, value: unknown, json: boolean, detail = false): void {
    if (json) { output.write(`${JSON.stringify(value)}\n`); return; }
    if (typeof value === "object" && value !== null && "items" in value) {
        const page = value as { items: unknown[]; nextCursor: string | null };
        output.write(page.items.map((item) => typeof item === "object" && item !== null && ("shortId" in item || ("name" in item && "status" in item)) ? line(item as ListRecord) : plainField(JSON.stringify(item))).join("\n") + (page.items.length ? "\n" : "No items.\n"));
        if (page.nextCursor !== null) output.write(`Next cursor: ${plainField(page.nextCursor)}\n`);
    } else if (typeof value === "object" && value !== null && "groups" in value) {
        const page = value as { groups: unknown[]; nextCursor: string | null };
        output.write(page.groups.map((item) => plainField(JSON.stringify(item))).join("\n") + (page.groups.length ? "\n" : "No items.\n"));
        if (page.nextCursor !== null) output.write(`Next cursor: ${plainField(page.nextCursor)}\n`);
    } else if (typeof value === "object" && value !== null && ("shortId" in value || "name" in value || ("body" in value && "commentKind" in value))) {
        output.write(detail
            ? Object.entries(value).map(([key, item]) => `${plainField(key)}: ${plainField(item, key === "body" || key === "brief")}`).join("\n") + "\n"
            : line(value as Task | Project) + "\n");
    } else output.write(`${plainField(JSON.stringify(value))}\n`);
}

const noNotes = async (): Promise<NoteRead> => ({ ok: false, reason: "Notes did not answer." });

export async function runArcCli(args: readonly string[], createClient: (onStoreRecreated?: () => void) => Promise<ArcHostClient>, output: Output, errorOutput: Output, readNote: (id: string) => Promise<NoteRead> = noNotes): Promise<number> {
    let warned = false;
    const factory = () => createClient(() => {
        if (warned) return;
        warned = true;
        errorOutput.write("vera arc: The Arc store was missing and a new empty store was created.\n");
    });
    let importing = false;
    let changingQueue = false;
    try {
        const [noun, action, ...rest] = args;
        if (noun === "status") {
            const parsed = parseFlags(args.slice(1), []);
            checkExtraPositionals(parsed, 0);
            if (parsed.positional.length !== 0) throw new Error("invalid command");
            const status = await (await factory()).status();
            if (parsed.json) print(output, status, true);
            else {
                const store = status.state === "ready"
                    ? `Account: ${plainField(status.account)}\nPlace: ${plainField(status.place)}\n`
                    : `Store: ${arcStoreUnavailable}. ${plainField(status.reason)}\n`;
                const recreatedAt = (status as typeof status & { recreatedAt?: string | null }).recreatedAt;
                const recreated = recreatedAt ? `Store recreated at: ${plainField(recreatedAt)}\n` : "";
                output.write(`${store}${recreated}`);
            }
            return 0;
        }
        if (noun === "health" && HEALTH_SUBCOMMANDS.has(args[1] ?? "")) {
            return await runArcHealthCommand(args[1]!, args.slice(2), { createClient: factory, readNote, output, errorOutput });
        }
        if (noun === "health") {
            const parsed = parseFlags(args.slice(1), []);
            checkExtraPositionals(parsed, 0);
            if (parsed.positional.length !== 0) throw new Error("invalid command");
            await runArcHealth(await factory(), new Date(), parsed.json, output);
            return 0;
        }
        if (noun === "queue") {
            if (!action || !["list", "add", "remove", "move"].includes(action)) throw new Error("invalid command");
            const parsed = parseFlags(rest, action === "list" ? ["limit", "cursor", "project"] : action === "move" ? ["project"] : []);
            const count = action === "list" ? 0 : action === "move" ? 2 : 1;
            checkExtraPositionals(parsed, count);
            if (parsed.positional.length !== count || parsed.positional.some((value) => !value)) throw new Error("invalid command");
            const direction = parsed.positional[1];
            if (action === "move" && direction !== "up" && direction !== "down") throw new Error("direction must be up or down");
            const client = await factory();
            if (action === "list") print(output, await client.listQueue(parsed.values), parsed.json);
            else {
                const ref = parsed.positional[0]!;
                changingQueue = true;
                if (action === "add") await client.enqueueTask(ref);
                else if (action === "remove") await client.dequeueTask(ref);
                else await client.moveQueuedTask(ref, direction as "up" | "down", parsed.values.project as string | undefined);
                if (parsed.json) print(output, { task: ref, action, ...(action === "move" ? { direction } : {}) }, true);
                else output.write(`Queue updated: ${plainField(ref)}.\n`);
            }
            return 0;
        }
        if (noun === "wait") return await runArcWait(args.slice(1), factory, output, errorOutput);
        if (await runArcExtended(args, factory, output)) return 0;
        if (noun === "place") {
            const parsed = parseFlags(args.slice(1), []);
            if (parsed.afterSeparator.length === parsed.positional.length && parsed.afterSeparator[0]?.startsWith("-")) {
                throw new Error("Flags go before '--'.");
            }
            checkExtraPositionals(parsed, parsed.positional[0] === "set" ? 2 : 0);
            if (parsed.positional.length === 0) {
                const status = await (await factory()).status();
                if (status.state === "unavailable") throw new Error(arcStoreUnavailable);
                if (parsed.json) print(output, status, true);
                else output.write(`Account: ${plainField(status.account)}\nPlace: ${plainField(status.place)}\n`);
                return 0;
            }
            if (parsed.positional.length !== 2 || parsed.positional[0] !== "set") throw new Error("invalid command");
            const place = parsed.positional[1]!;
            if (!/^[a-z][a-z0-9]{0,15}$/.test(place)) throw new Error("place must start with a lowercase letter and contain at most 16 lowercase letters or digits");
            await (await factory()).setPlace(place);
            if (parsed.json) print(output, { place }, true); else output.write(`Place: ${place}\n`);
            return 0;
        }
        if (noun === "import") {
            const parsed = parseFlags(args.slice(1), []);
            checkExtraPositionals(parsed, 1);
            if (parsed.positional.length !== 1 || !parsed.positional[0]) throw new Error("invalid command");
            const client = await factory();
            importing = true;
            const result = await client.importArc(resolve(process.cwd(), parsed.positional[0]));
            print(output, result, parsed.json);
            return 0;
        }
        if (noun === "export") {
            const parsed = parseFlags(args.slice(1), []);
            checkExtraPositionals(parsed, 1);
            if (parsed.positional.length !== 1 || !parsed.positional[0]) throw new Error("invalid command");
            const client = await factory();
            const result = await client.exportArc(resolve(process.cwd(), parsed.positional[0]));
            print(output, result, parsed.json);
            return 0;
        }
        if ((noun !== "task" && noun !== "todo" && noun !== "project" && noun !== "epic") || !action || (!["list", "show", "new", "edit", "done", "archive"].includes(action) && !(noun === "epic" && action === "unarchive"))) throw new Error("invalid command");
        const listFields = ["limit", "cursor", "order", "includeArchived", "status", ...(noun === "project" ? [] : noun === "epic" ? ["project"] : ["project", "epic", "parent", "kind", "q", "topic", "assignee", "commentKind", "maxPriority", "staleAfterMs"])];
        const inputFields = noun === "epic" && action === "edit" ? fields.epic.filter((field) => field !== "project") : fields[noun];
        const parsed = parseFlags(rest, action === "list" ? listFields : action === "new" || action === "edit" ? [...inputFields, ...(noun === "task" && action === "edit" ? ["baseVersion"] : [])] : [], action === "list" && noun !== "project" && noun !== "epic" ? ["project", "epic", "parent", "assignee"] : action === "new" || action === "edit" ? inputFields.filter((field) => nullable.includes(field) && !(noun === "epic" && field === "project")) : []);
        const { values, positional, json } = parsed;
        if (noun === "todo" && action === "list") checkTodoFilters(values);
        const key = noun === "project" || noun === "epic" ? "name" : "title";
        checkExtraPositionals(parsed, action === "list" || (action === "new" && key in values) ? 0 : 1, action === "new" ? key : undefined);
        normalizeEpic(values);
        if (noun === "epic" && action === "new" && typeof values.project !== "string") throw new Error("--project is required");
        if (action === "list" && positional.length !== 0) throw new Error("invalid command");
        if (action === "new") {
            if (positional.length > 1 || (positional.length === 1 && key in values)) throw new Error(`${key} was given twice.`);
            if (positional.length === 1) values[key] = positional[0];
            if (typeof values[key] !== "string" || !values[key]) throw new Error(`${key} is required`);
        } else if (action !== "list" && (positional.length !== 1 || !positional[0])) throw new Error("invalid command");
        const ref = positional[0]!;
        if (noun === "epic" && typeof values.name === "string") {
            let characters = 0;
            for (const _ of values.name.trim()) {
                if (++characters > 500) throw new Error("epic name exceeds 500 characters");
            }
        }
        if ((noun === "task" || noun === "todo") && typeof values.dueAt === "string") {
            const dueAt = values.dueAt;
            try {
                values.dueAt = parseDue(dueAt, {
                    now: new Date(),
                    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
                });
            } catch (error) {
                if (error instanceof ArcStoreError && error.message.startsWith("Invalid due date: ")) {
                    throw new Error(`Invalid due date: ${bounded(dueAt)}`);
                }
                throw error;
            }
        }
        const client = await factory();
        let result: unknown;
        if (noun === "epic") {
            if (action === "list") result = await client.listEpics(values);
            else if (action === "new") result = await client.createEpic({ ...values, name: String(values.name), project: values.project as string });
            else {
                const epic = epicRef(ref);
                if (action === "show") result = await client.getEpic(epic);
                else if (action === "archive") result = await client.archiveEpic(epic);
                else if (action === "unarchive") result = await client.unarchiveEpic(epic);
                else result = await client.updateEpic(epic, action === "done" ? { status: "completed" } : values);
            }
        } else if (noun === "project") {
            if (action === "list") result = await client.listProjects(values as ProjectListOptions);
            else if (action === "show") result = await client.getProject(ref);
            else if (action === "new") result = await client.createProject(values as unknown as ProjectInput);
            else if (action === "archive") result = await client.archiveProject(ref);
            else result = await client.updateProject(ref, action === "done" ? { status: "completed" } : values as Partial<ProjectInput>);
        } else if (noun === "task") {
            if (action === "list") result = await client.listTasks(values as TaskListOptions);
            else if (action === "show") result = await client.getTask(ref);
            else if (action === "new") result = await client.createTask(values as unknown as TaskInput);
            else if (action === "archive") result = await client.archiveTask(ref);
            else {
                const baseVersion = values.baseVersion as number | undefined;
                delete values.baseVersion;
                result = baseVersion === undefined
                    ? await client.updateTask(ref, values as Partial<TaskInput>)
                    : await client.updateTask(ref, values as Partial<TaskInput>, { baseVersion });
            }
        } else {
            if (action === "list") result = await client.listTodos(values as TaskListOptions);
            else if (action === "show") result = await client.getTodo(ref);
            else if (action === "new") result = await client.createTodo(values as unknown as TodoInput);
            else if (action === "archive") result = await client.archiveTodo(ref);
            else result = await client.updateTodo(ref, action === "done" ? { status: "done" } : values as Partial<TodoInput>);
        }
        if (result === null) {
            if (noun === "task") throw new Error("Record not found. Check the ID or alias, or list records and retry.");
            throw new Error(`${noun} not found: ${bounded(ref)}`);
        }
        print(output, result, json, action === "show");
        return 0;
    } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        const unknown = (importing || changingQueue) && error instanceof Error && (error.name === "ArcTransportError" || error.name === "ArcProtocolError");
        errorOutput.write(`vera arc: ${arcErrorMessage(unknown ? `${importing ? "import" : "queue change"} outcome unknown: ${detail}` : detail)}\n`);
        return 1;
    }
}

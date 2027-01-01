import { deviceFileRefusal, resolveReadPath } from "./files.ts";
import { secretFileRefusal } from "../secret-files.ts";
import type { ToolRuntime } from "./runtime.ts";
import type { RegisteredTool, ToolExecutionResult } from "./types.ts";

export interface TextEdit {
    readonly oldString: string;
    readonly newString: string;
}

const EDITS_PLACEMENT_MESSAGE =
    `edit tool takes old_string and new_string inside edits:`
    + ` { "path": ..., "edits": [{ "old_string": ..., "new_string": ... }] }`;

interface MatchResult {
    readonly count: number;
    readonly index: number;
}

export const editTool: RegisteredTool = {
    group: "files_shell",
    placement: "vm",
    permissionInputs: [{ field: "path", kind: "path", verb: "write" }],
    definition: {
        name: "edit",
        description: "Modify an existing, previously read file using exact text replacements. This is the correct tool for any change to a file that already exists, including appending to it. Only the matched text changes; the rest of the file is preserved.",
        inputSchema: {
            type: "object",
            properties: {
                path: { type: "string" },
                edits: {
                    type: "array",
                    minItems: 1,
                    items: {
                        type: "object",
                        properties: {
                            old_string: { type: "string" },
                            new_string: { type: "string" },
                        },
                        required: ["old_string", "new_string"],
                        additionalProperties: false,
                    },
                },
            },
            required: ["path", "edits"],
            additionalProperties: false,
        },
    },
    execute(input, runtime): Promise<ToolExecutionResult> {
        const { path, edits } = parseEditInput(input);
        return editFileInWorkspace(runtime, path, edits);
    },
};

/** Checks the edit tool's input and returns its path and edits. */
export function parseEditInput(
    input: Readonly<Record<string, unknown>>,
): { readonly path: string; readonly edits: readonly TextEdit[] } {
    assertTopLevelEditFields(input);
    return { path: requiredString(input, "path"), edits: parseEdits(input.edits) };
}

/** Applies exact-match edits in order; each must match exactly once. */
export function applyTextEdits(
    originalContent: string,
    edits: readonly TextEdit[],
    requestedPath: string,
): string {
    let editedContent = originalContent;
    for (const [index, edit] of edits.entries()) {
        const match = findExactMatches(editedContent, edit.oldString);
        if (match.count !== 1) {
            throw new Error(
                `edits[${index}].old_string matched ${match.count} times in ${requestedPath}; expected exactly 1`,
            );
        }
        editedContent = editedContent.slice(0, match.index)
            + edit.newString
            + editedContent.slice(match.index + edit.oldString.length);
    }
    return editedContent;
}

async function editFileInWorkspace(
    runtime: ToolRuntime,
    requestedPath: string,
    edits: readonly TextEdit[],
): Promise<ToolExecutionResult> {
    return runtime.enqueueFileMutation(async () => {
        const path = await resolveReadPath(runtime.workspace, requestedPath);
        const refusal = secretFileRefusal(path, requestedPath)
            ?? await deviceFileRefusal(path, requestedPath);
        if (refusal !== undefined) {
            return { kind: "output", output: refusal, isError: true };
        }
        const originalContent = await Bun.file(path).text();
        runtime.assertFreshFileSnapshot(path, originalContent, requestedPath);
        await runtime.stashPreimage(path, originalContent);

        const editedContent = applyTextEdits(originalContent, edits, requestedPath);

        await Bun.write(path, editedContent);
        runtime.recordFileSnapshot(path, editedContent);
        const { fileChangePresentation } = await import("./diff-presentation.ts");
        return {
            kind: "output",
            output: `Applied ${edits.length} edit${edits.length === 1 ? "" : "s"} to ${requestedPath}`,
            isError: false,
            presentation: fileChangePresentation(
                requestedPath,
                path,
                originalContent,
                editedContent,
                runtime,
            ),
        };
    });
}

function parseEdits(value: unknown): TextEdit[] {
    if (!Array.isArray(value) || value.length === 0) {
        throw new Error("edit tool requires a non-empty edits array");
    }

    return value.map((item, index) => {
        if (typeof item !== "object" || item === null || Array.isArray(item)) {
            throw new Error(`edit tool requires edits[${index}] to be an object`);
        }
        assertOnlyFields(
            item,
            ["old_string", "new_string"],
            `edits[${index}]`,
        );
        const oldString = requiredString(item, "old_string", `edits[${index}]`);
        if (oldString.length === 0) {
            throw new Error(`edits[${index}].old_string must not be empty`);
        }
        return {
            oldString,
            newString: requiredString(item, "new_string", `edits[${index}]`),
        };
    });
}

function assertTopLevelEditFields(
    input: Readonly<Record<string, unknown>>,
): void {
    const unexpectedField = Object.keys(input).find(
        (field) => field !== "path" && field !== "edits",
    );
    if (unexpectedField === undefined) {
        return;
    }
    if (
        unexpectedField === "old_string"
        || unexpectedField === "new_string"
        || unexpectedField === "replace_all"
    ) {
        throw new Error(EDITS_PLACEMENT_MESSAGE);
    }
    throw new Error(`edit tool does not allow ${unexpectedField}`);
}

function assertOnlyFields(
    input: Readonly<Record<string, unknown>>,
    allowedFields: readonly string[],
    parent: string,
): void {
    const unexpectedField = Object.keys(input).find(
        (field) => !allowedFields.includes(field),
    );
    if (unexpectedField !== undefined) {
        throw new Error(`${parent} does not allow ${unexpectedField}`);
    }
}

function requiredString(
    input: Readonly<Record<string, unknown>>,
    field: string,
    parent = "edit tool",
): string {
    const value = input[field];
    if (typeof value !== "string") {
        throw new Error(`${parent} requires a string ${field}`);
    }
    return value;
}

function findExactMatches(content: string, oldString: string): MatchResult {
    let count = 0;
    let firstIndex = -1;
    let searchFrom = 0;

    while (searchFrom <= content.length - oldString.length) {
        const index = content.indexOf(oldString, searchFrom);
        if (index === -1) {
            break;
        }
        if (count === 0) {
            firstIndex = index;
        }
        count += 1;
        searchFrom = index + 1;
    }

    return { count, index: firstIndex };
}

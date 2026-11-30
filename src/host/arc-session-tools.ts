import type { RegisteredTool, ToolOutput } from "../tools/types.ts";
import type { ToolRuntime } from "../tools/runtime.ts";

export function arcSessionUnavailable(): ToolOutput {
    return {
        kind: "output",
        output: JSON.stringify({
            error: "unavailable",
            message: "Arc tool session is not active or assigned to this worker. Return this result to your parent session, or retry from an active session.",
        }),
        isError: true,
    };
}

export function bindArcSessionTools(
    tools: readonly RegisteredTool[],
    arcTools: ReadonlySet<RegisteredTool>,
    sessionId: string,
    isActive: () => boolean,
): RegisteredTool[] {
    return tools.map((tool) => {
        if (!arcTools.has(tool)) return tool;
        return {
            ...tool,
            execute(input, context, signal) {
                if (!isActive()) return Promise.resolve(arcSessionUnavailable());
                const scoped = Object.create(context) as ToolRuntime;
                scoped.sessionId = sessionId;
                return tool.execute(input, scoped, signal);
            },
        };
    });
}

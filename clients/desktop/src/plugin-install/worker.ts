import { revokePluginMcpTokens } from "../../../../src/plugins/manager.ts";
import { serveOneTask } from "../tasks/serve.ts";
import { parsePluginInstallTask } from "./task-protocol.ts";
import { runPluginInstallTask } from "./run-task.ts";

serveOneTask(parsePluginInstallTask, async (task) => {
    if (task.kind === "remove") await revokePluginMcpTokens(task.name);
    return runPluginInstallTask(task);
});

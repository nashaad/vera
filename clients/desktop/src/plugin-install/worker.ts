import { serveOneTask } from "../tasks/serve.ts";
import { parsePluginInstallTask } from "./task-protocol.ts";
import { runPluginTask } from "./run-task.ts";

serveOneTask(parsePluginInstallTask, runPluginTask);

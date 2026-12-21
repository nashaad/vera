import { serveOneTask } from "../tasks/serve.ts";
import { runPageServerFileSaveTask } from "./run-task.ts";
import { parsePageServerFileSaveTask } from "./task-protocol.ts";

serveOneTask(parsePageServerFileSaveTask, runPageServerFileSaveTask);

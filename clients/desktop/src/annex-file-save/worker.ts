import { serveOneTask } from "../tasks/serve.ts";
import { runAnnexFileSaveTask } from "./run-task.ts";
import { parseAnnexFileSaveTask } from "./task-protocol.ts";

serveOneTask(parseAnnexFileSaveTask, runAnnexFileSaveTask);

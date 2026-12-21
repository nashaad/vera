import { serveOneTask } from "../tasks/serve.ts";
import { runArcAssessTask } from "./run-task.ts";
import { parseArcAssessTask } from "./task-protocol.ts";

serveOneTask(parseArcAssessTask, runArcAssessTask);

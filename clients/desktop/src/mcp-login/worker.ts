import { serveOneTask } from "../tasks/serve.ts";
import { parseMcpLoginTask } from "./task-protocol.ts";
import { runMcpLoginTask } from "./run-task.ts";

serveOneTask(parseMcpLoginTask, runMcpLoginTask);

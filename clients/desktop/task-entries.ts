import { join } from "node:path";

import { PAGE_SERVER_FILE_SAVE_TASK_FILE } from "./src/page-server-file-save/task-protocol.ts";
import { CATALOG_TASK_FILE } from "./src/extension-catalog/task-protocol.ts";
import { EXTENSION_TASK_FILE } from "./src/extension-install/task-protocol.ts";
import { GIT_TASK_FILE } from "./src/git/task-protocol.ts";
import { ARC_ASSESS_TASK_FILE } from "./src/arc-assessment/task-protocol.ts";
import { MCP_LOGIN_TASK_FILE } from "./src/mcp-login/task-protocol.ts";
import { ASSIGNMENT_TASK_FILE } from "./src/model-assignments/task-protocol.ts";
import { PLUGIN_INSTALL_TASK_FILE } from "./src/plugin-install/task-protocol.ts";
import { UPDATE_TASK_FILE } from "./src/update/task-protocol.ts";

const root = import.meta.dir;

export const TASKS = [
    { entry: join(root, "src", "page-server-file-save", "worker.ts"), file: PAGE_SERVER_FILE_SAVE_TASK_FILE },
    { entry: join(root, "src", "model-assignments", "worker.ts"), file: ASSIGNMENT_TASK_FILE },
    { entry: join(root, "src", "arc-assessment", "worker.ts"), file: ARC_ASSESS_TASK_FILE },
    { entry: join(root, "src", "extension-install", "worker.ts"), file: EXTENSION_TASK_FILE },
    { entry: join(root, "src", "plugin-install", "worker.ts"), file: PLUGIN_INSTALL_TASK_FILE },
    { entry: join(root, "src", "mcp-login", "worker.ts"), file: MCP_LOGIN_TASK_FILE },
    { entry: join(root, "src", "extension-catalog", "worker.ts"), file: CATALOG_TASK_FILE },
    { entry: join(root, "src", "update", "worker.ts"), file: UPDATE_TASK_FILE },
    { entry: join(root, "src", "git", "worker.ts"), file: GIT_TASK_FILE },
];

export { INCLUDED_EXTENSIONS } from "./included-extensions.ts";

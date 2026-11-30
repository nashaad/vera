import { utilityProcess } from "electron";
import { resolve } from "node:path";

import { logTaskDiagnostics } from "./diagnostics.ts";
import type { TaskProcess } from "./runner.ts";

// For bundled JS tasks: utility processes cannot take stdin, so the messages travel over the parent port.
// `file` is a bundle build.ts writes beside main.js, or an absolute path; `name` is the process name the system shows.
export function startTaskProcess<Task>(file: string, name: string): TaskProcess<Task> {
    const child = utilityProcess.fork(resolve(import.meta.dirname, file), [], { serviceName: name, stdio: ["ignore", "inherit", "pipe"] });
    const diagnostics = logTaskDiagnostics(child.stderr, name);
    child.on("exit", diagnostics.exit);
    return {
        post: (message) => {
            child.postMessage(message);
        },
        onMessage: (listener) => {
            child.on("message", listener);
        },
        onExit: (listener) => {
            child.on("exit", () => listener());
        },
        kill: () => {
            diagnostics.stopped();
            child.kill();
        },
    };
}

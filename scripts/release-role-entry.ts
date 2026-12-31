import { registerCompiledSharpLoader } from "../src/attachments/sharp-image-inspector.ts";
import { isCompiledRelease } from "../src/release/runtime-path.ts";

if (isCompiledRelease()) registerCompiledSharpLoader();

const roleArgument = process.argv[2];
const role = roleArgument?.startsWith("--vera-role=")
    ? roleArgument.slice("--vera-role=".length)
    : "cli";
if (role !== "cli" || roleArgument === "--vera-role=cli") {
    process.argv.splice(2, 1);
}

switch (role) {
    case "cli":
        await (await import("../clients/cli/main.ts")).runCliEntrypoint();
        break;
    case "tui":
        await (await import("../clients/tui/main.ts")).startConfiguredTui({
            type: "home",
            workspace: process.cwd(),
        });
        break;
    case "host":
        await (await import("../clients/host/main.ts")).runHostEntrypoint();
        break;
    case "session-worker":
        await (await import("../clients/host/session-worker.ts")).runSessionWorkerEntrypoint();
        break;
    case "worker":
        await (await import("../src/host/worker/entry.ts")).runWorkerEntrypoint();
        break;
    case "supervisor":
        await (await import("../src/host/worker-supervisor.ts")).runSupervisorEntrypoint();
        break;
    case "page-server":
        await (await import("../src/page-server/main.ts")).runPageServerEntrypoint();
        break;
    case "session-search":
        process.exit(await (await import("../src/session-search/child.ts")).serveSessionSearch());
        break;
    case "import":
        await import("../src/host/session-import-child.ts");
        break;
    case "model-details":
        await (await import("../src/model/model-details-worker.ts")).runModelDetailsWorker();
        break;
    case "notes":
        await (await import("../extensions/notes/process-server.ts")).runNotesServer();
        break;
    default:
        process.stderr.write(`Unknown Vera role: ${role}\n`);
        process.exitCode = 2;
}

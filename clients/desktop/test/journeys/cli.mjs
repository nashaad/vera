import { spawn } from "node:child_process";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";

export function runCli(userHome, args, root, env) {
    const executable = join(userHome, ".local/bin/vera");
    return new Promise((resolve, reject) => {
        const child = spawn(executable, args, { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
        let stdout = "";
        let stderr = "";
        let bytes = 0;
        let overflow = false;
        const outputDecoder = new StringDecoder("utf8");
        const errorDecoder = new StringDecoder("utf8");
        const collect = (stream, isError) => stream.on("data", (chunk) => {
            bytes += chunk.length;
            if (bytes > 1024 * 1024) { overflow = true; return; }
            if (isError) stderr += errorDecoder.write(chunk);
            else stdout += outputDecoder.write(chunk);
        });
        collect(child.stdout, false);
        collect(child.stderr, true);
        child.once("error", reject);
        child.once("close", (code, signal) => {
            stdout += outputDecoder.end();
            stderr += errorDecoder.end();
            if (overflow) return reject(new Error(`Command output exceeded 1 MiB: ${args.join(" ")}`));
            if (code !== 0) return reject(new Error(`Command failed: ${executable} ${args.join(" ")}: ${stderr.trim() || `exit ${code ?? signal}`}`));
            resolve({ stdout, stderr });
        });
    });
}

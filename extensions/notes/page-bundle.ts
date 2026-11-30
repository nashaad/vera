import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

interface BundleFile {
    readonly path: string;
    readonly etag: string;
}

export function createPageBundle(name: string, entrypoint: string, storage: () => string): {
    respond(request: Request): Promise<Response>;
    dispose(): Promise<void>;
} {
    let directory: string | undefined;
    let bundle: Promise<BundleFile> | undefined;
    let disposal: Promise<void> | undefined;
    let disposed = false;

    function removeDirectory(): void {
        if (directory === undefined) return;
        rmSync(directory, { recursive: true, force: true });
        directory = undefined;
    }

    async function build(): Promise<BundleFile> {
        const root = join(storage(), "bundle-cache");
        mkdirSync(root, { recursive: true, mode: 0o700 });
        directory = mkdtempSync(join(root, `annex-${name}-${process.pid}-`));
        process.once("exit", removeDirectory);
        try {
            const result = await Bun.build({
                entrypoints: [entrypoint],
                target: "browser",
                format: "esm",
                splitting: false,
                minify: true,
            });
            const output = result.outputs[0];
            if (!result.success || output === undefined || result.outputs.length !== 1) {
                throw new Error(result.logs.map(String).join("\n") || `${name} bundle failed`);
            }
            const path = join(directory, "bundle.js");
            await Bun.write(path, output);
            const hash = createHash("sha256");
            for await (const chunk of Bun.file(path).stream()) hash.update(chunk);
            return { path, etag: `"${hash.digest("hex")}"` };
        } catch (error) {
            process.off("exit", removeDirectory);
            removeDirectory();
            throw error;
        }
    }

    return {
        async respond(request) {
            if (disposed) throw new Error("page bundle is disposed");
            bundle ??= build().catch((error: unknown) => {
                bundle = undefined;
                throw error;
            });
            const file = await bundle;
            if (disposed) throw new Error("page bundle is disposed");
            const headers = {
                "cache-control": "no-cache",
                "content-type": "text/javascript; charset=utf-8",
                etag: file.etag,
            };
            const candidates = request.headers.get("if-none-match")?.split(",") ?? [];
            if (candidates.some(candidate => {
                const value = candidate.trim();
                return value === "*" || value === file.etag || value === `W/${file.etag}`;
            })) {
                return new Response(null, { status: 304, headers });
            }
            return new Response(Bun.file(file.path), { headers });
        },
        dispose() {
            if (disposal === undefined) {
                disposed = true;
                disposal = (async () => {
                    await bundle?.catch(() => {});
                    process.off("exit", removeDirectory);
                    removeDirectory();
                })();
            }
            return disposal;
        },
    };
}

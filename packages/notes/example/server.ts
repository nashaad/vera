import { join } from "node:path";

const result = await Bun.build({
    entrypoints: [join(import.meta.dir, "main.ts")],
    target: "browser",
});
const output = result.outputs[0];
if (!result.success || !output) {
    throw new Error(`Example build failed: ${result.logs.join("\n")}`);
}
const bundle = await output.text();
const page = `<!doctype html>
<html lang="en">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Notes editor example</title>
    <style>
        body { margin: 2rem auto; max-width: 48rem; font-family: system-ui, sans-serif; }
        .cm-editor { min-height: 28rem; border: 1px solid #aaa; padding: 1rem; }
    </style>
</head>
<body>
    <main id="editor"></main>
    <script type="module" src="/editor.js"></script>
</body>
</html>`;

const server = Bun.serve({
    hostname: "127.0.0.1",
    port: Number(process.env.NOTES_DEMO_PORT ?? 47813),
    fetch(request) {
        if (new URL(request.url).pathname === "/editor.js") {
            return new Response(bundle, { headers: { "content-type": "text/javascript" } });
        }
        return new Response(page, { headers: { "content-type": "text/html; charset=utf-8" } });
    },
});
console.log(`Notes editor: http://127.0.0.1:${server.port}/`);

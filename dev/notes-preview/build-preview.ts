import {build, type Plugin} from "esbuild";
import {join} from "node:path";

const editor = join(import.meta.dir, "../../packages/markdown-editor");
// One copy of each CodeMirror module: the package's bare imports resolve from this folder's node_modules.
const sharedModules: Plugin = {
    name: "shared-modules",
    setup(context) {
        context.onResolve({filter: /^@corvines\/markdown-editor(\/react)?$/}, args => ({
            path: join(editor, "src", args.path.endsWith("/react") ? "react.ts" : "index.ts"),
        }));
        context.onResolve({filter: /^[^./]/}, async args => {
            if (!args.importer.startsWith(editor) || args.pluginData === "shared") return undefined;
            const result = await context.resolve(args.path, {kind: args.kind, resolveDir: import.meta.dir, pluginData: "shared"});
            return result.errors.length ? {errors: result.errors} : {path: result.path, external: result.external};
        });
    },
};
const result = await build({
    entryPoints: ["ui.tsx"],
    bundle: true,
    platform: "browser",
    format: "esm",
    jsx: "automatic",
    minify: true,
    loader: { ".png": "dataurl" },
    plugins: [sharedModules],
    write: false,
});
const template = await Bun.file("page.html").text();
const styles = await Bun.file(join(editor, "src", "theme.css")).text();
const bundle = Buffer.from(result.outputFiles[0].contents).toString("base64");
const page = template.replace("__EDITOR_STYLES__", () => styles).replace("__EDITOR_BUNDLE__", "data:text/javascript;base64," + bundle);
if (Bun.argv[2]) {
    await Bun.write(Bun.argv[2], page);
} else {
    await Bun.write("live.html", page);
    await Bun.write(join(import.meta.dir, "../../extensions/notes/editor.html"), page);
}

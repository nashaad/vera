import {build} from "esbuild";
const result = await build({
    entryPoints: ["ui.tsx"],
    bundle: true,
    platform: "browser",
    format: "esm",
    jsx: "automatic",
    minify: true,
    loader: { ".png": "dataurl" },
    write: false,
});
const template = await Bun.file("page.html").text();
const bundle = Buffer.from(result.outputFiles[0].contents).toString("base64");
await Bun.write("live.html", template.replace("__EDITOR_BUNDLE__", "data:text/javascript;base64," + bundle));

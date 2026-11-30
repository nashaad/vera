import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";

export async function createTrialEnvironment(feed, id) {
    const root = realpathSync(mkdtempSync("/tmp/vera-journey-"));
    const userHome = join(root, "u");
    const home = join(userHome, ".vera");
    const appPath = join(root, "Applications", "Vera.app");
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "config.json"), JSON.stringify({ schema_version: 1, model: "openai/gpt-5.6-sol", curated_models_url: "", updates: { mode: "off" } }));
    try {
        const parsed = new URL(feed);
        const hostname = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
        if (!["http:", "https:"].includes(parsed.protocol) || !(hostname === "localhost" || hostname === "::1" || /^127(?:\.\d{1,3}){3}$/.test(hostname))) throw new Error("The release feed must use loopback");
    } catch (error) {
        rmSync(root, { recursive: true, force: true });
        throw error;
    }
    const listener = createServer();
    await new Promise((done, reject) => listener.once("error", reject).listen(0, "127.0.0.1", done));
    const port = listener.address().port;
    await new Promise((done, reject) => listener.close((error) => error ? reject(error) : done()));
    const env = {
        HOME: userHome, PATH: "/usr/bin:/bin:/usr/sbin:/sbin", SHELL: "/bin/zsh", TMPDIR: root, OLLAMA_HOST: `http://127.0.0.1:${port}`,
        USER: process.env.USER ?? "", LOGNAME: process.env.USER ?? "",
        VERA_RELEASES_API: `${feed}/releases`, VERA_RELEASES_DOWNLOAD_BASE: feed,
        ...(id === "j8" ? { VERA_HOME: home } : {}),
    };
    return { root, userHome, home, appPath, env };
}

import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanupTrial } from "./cleanup.mjs";
import { runCli } from "./cli.mjs";
import { checkedKillHost, checkOllama, hostIdentity, processes, stopHost, waitForHost } from "./host-control.mjs";
import { armProductRelaunch } from "./relaunch.mjs";
import { quitTrial } from "./quit.mjs";
import { loopback } from "./renderer.mjs";
import { createProcessWatch } from "./process-watch.mjs";
import { createWatch, scanPackage } from "./watch.mjs";
import { checkTrialApp, installTrial } from "./install.mjs";
import { createSteps } from "./steps.mjs";
import { createTrialEnvironment } from "./trial-environment.mjs";

export { scanPackage };

const repository = resolve(fileURLToPath(new URL("../../../..", import.meta.url)));
const require = createRequire(join(repository, "clients/desktop/package.json"));
const { _electron: electron } = require("playwright-core");
const signalProcess = process.kill.bind(process);
let signalsGuarded = false;
let permittedSignal;

function guardSignals() {
    if (signalsGuarded) return;
    process.kill = (pid, signal) => {
        if (signal === 0) return signalProcess(pid, 0);
        if (signal === "SIGKILL" && pid === permittedSignal) {
            permittedSignal = undefined;
            return signalProcess(pid, signal);
        }
        throw new Error(`Refusing to signal process ${pid}`);
    };
    signalsGuarded = true;
}

export async function createJourney({ feed, version, versions = [version], builds = {}, reportDir, id, recordStep = (step) => {} }) {
    const { root, userHome, home, appPath, env } = await createTrialEnvironment(feed, id);
    const watchFailures = [];
    const notes = new Set();
    const quitLog = join(root, "quit-timeline.log");
    let hostPid;
    let app;
    let opening;
    let page;
    const deferred = [];
    let timer;
    let cleanupStarted = false;
    let launchStarted = false;
    const signalListeners = new Map(["SIGINT", "SIGTERM"].map((name) => [name, new Set(process.listeners(name))]));
    // Playwright adds process signal listeners even when launch handlers are disabled.
    const suppressSignalHandler = (name, listener) => {
        const original = signalListeners.get(name);
        if (original && !original.has(listener)) queueMicrotask(() => process.off(name, listener));
    };
    process.on("newListener", suppressSignalHandler);
    const { tracked, hosts, sample, inspectProcesses, beginQuit, waitForExit } = createProcessWatch({ root, home, repository, quitLog, watchFailures, notes });
    const { steps, step } = createSteps(recordStep, watchFailures, notes, () => ctx.checkWatch());
    const answerUnload = (target) => target.on("dialog", (dialog) => {
        if (dialog.type() === "beforeunload") appendFileSync(quitLog, `${new Date().toISOString()} beforeunload-dialog\n`);
        void dialog.accept().catch(() => {});
    });
    const ctx = {
        root, userHome, home, feed, version, versions, builds, reportDir, id, steps, notes,
        get app() { return app; },
        get page() { return page; },
        defer(fn) { deferred.push(fn); },
        async cli(args) {
            return runCli(userHome, args, root, env);
        },
        async install() {
            await installTrial({ root, appPath, repository, env, version });
        },
        async launch() {
            if (cleanupStarted) throw new Error("Trial cleanup has started");
            if (app) throw new Error("Trial app is already running");
            checkTrialApp(appPath);
            const configPath = join(home, "config.json");
            const config = JSON.parse(readFileSync(configPath, "utf8"));
            config.curated_models_url = "";
            if (id !== "j9" || !launchStarted) config.updates = { ...config.updates, mode: "off" };
            // The host seeds PATH, LANG, *_API_KEY and environment names referenced by config.
            config.disabled_skills = [...new Set([...(config.disabled_skills ?? []), "{env:OLLAMA_HOST}"])];
            writeFileSync(configPath, JSON.stringify(config));
            hostPid = undefined;
            if (!timer) timer = setInterval(() => { try { sample(); } catch (error) { watchFailures.push(`Process monitor: ${error.message}`); } }, 250);
            guardSignals();
            launchStarted = true;
            opening = electron.launch({ executablePath: join(appPath, "Contents/MacOS/Vera"), args: ["--use-mock-keychain"], cwd: "/", env, timeout: 60_000, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false });
            try { app = await opening; } finally { opening = undefined; }
            if (cleanupStarted) throw new Error("Trial cleanup has started");
            const attach = (target) => {
                answerUnload(target);
                void watch.attach(target).catch((error) => watchFailures.push(`Page watch: ${error.message}`));
            };
            app.on("window", attach);
            app.windows().forEach(attach);
            await app.context().route("**/*", async (route) => {
                const url = route.request().url();
                if (loopback(url)) await route.continue();
                else {
                    watchFailures.push(`Blocked non-loopback renderer request: ${url}`);
                    await route.abort();
                }
            });
            const pid = app.process()?.pid;
            if (pid) {
                const row = processes().find((item) => item.pid === pid);
                if (row) tracked.set(pid, row);
            }
            page = await app.firstWindow();
            const state = await app.evaluate(({ app: electronApp, BrowserWindow }) => ({
                packaged: electronApp.isPackaged,
                userData: electronApp.getPath("userData"),
                hidden: electronApp.dock?.isVisible() !== true && BrowserWindow.getAllWindows().length > 0
                    && BrowserWindow.getAllWindows().every((window) => window.getOpacity() === 0),
            }));
            if (!state.hidden) throw new Error("Trial window was not hidden");
            if (!state.packaged) throw new Error("Trial app is not packaged");
            const dataPath = relative(home, state.userData);
            if (isAbsolute(dataPath) || dataPath === ".." || dataPath.startsWith("../")) {
                throw new Error(`userData is outside the trial home: ${state.userData}`);
            }
            await watch.attach(page);
            hostPid = await waitForHost(home, sample, hosts, tracked);
            await checkOllama({ home, hostStart: hosts.get(hostPid).started_at, ollamaHost: env.OLLAMA_HOST, reportDir, id });
            await inspectProcesses();
            return app;
        },
        async hostIdentity() { return hostIdentity(home, sample()); },
        async armProductRelaunch() {
            return armProductRelaunch(app, root, (current) => {
                if (app === current) { app = undefined; page = undefined; }
                sample();
            });
        },
        async stopHost() { await stopHost(home, hosts.get(hostPid)); },
        async waitForProcessesToExit() { await waitForExit(); },
        async killHost() {
            await checkedKillHost(home, hostPid, hosts, (pid) => {
                try {
                    permittedSignal = pid;
                    process.kill(pid, "SIGKILL");
                } finally { permittedSignal = undefined; }
            });
        },
        async quit() {
            if (!app) return;
            await quitTrial(app, watch, watchFailures, beginQuit, quitLog, sample);
            app = undefined;
            page = undefined;
        },
        async relaunch() { await ctx.quit(); return ctx.launch(); },
        step,
        async checkWatch() {
            watchFailures.push(...await watch.check());
            return [...new Set(watchFailures)];
        },
        async audit() {
            sample();
            await inspectProcesses();
            return [...new Set(watchFailures)];
        },
        async cleanup() {
            cleanupStarted = true;
            if (opening) {
                try { app = await opening; } catch {}
            }
            const errors = [];
            for (const fn of deferred.splice(0)) {
                try { await fn(); } catch (error) { errors.push(`Deferred cleanup: ${error.message}`); }
            }
            try { await cleanupTrial({ ctx, root, home, hosts, tracked, sample, timer, quitLog, reportDir, id, startupUnverified: launchStarted && !hostPid }); } catch (error) { errors.push(error.message); }
            timer = undefined;
            process.off("newListener", suppressSignalHandler);
            if (errors.length) throw new Error(errors.join("; "));
        },
    };
    const watch = createWatch(ctx);
    return ctx;
}

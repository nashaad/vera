import { expect, test } from "bun:test";

import { PAGE_COMMANDS, pageCommandsPages, registerPageCommands } from "../../clients/ui/src/commands/page-commands.ts";
import { CommandRegistry } from "../../clients/ui/src/commands/registry.ts";
import { buildCommandItems } from "../../clients/ui/src/overlays/palette.ts";
import type { ServedPage } from "../../clients/ui/src/protocol/bridge.ts";
import { DISCOVER_PAGE_PATH } from "../../extensions/discover/placement.ts";

const USAGE: ServedPage = { label: "Usage", path: "/usage" };
const RUNS: ServedPage = { label: "Workflow runs", path: "/runs" };
const EXTENSION: ServedPage = { label: "Artifacts", path: "/x/vera.artifacts/artifacts", extensionId: "vera.artifacts", pane: true };

test("@core each available page server page has a command routed through the opener", () => {
    const registry = new CommandRegistry();
    const opened: string[] = [];
    const dispose = registerPageCommands(registry, { open: (page, path) => opened.push(`${page.path}:${path}`) }, [USAGE, RUNS, EXTENSION]);
    for (const id of [PAGE_COMMANDS.usage, PAGE_COMMANDS.runs, "page.extension.%2Fx%2Fvera.artifacts%2Fartifacts"]) registry.execute(id);
    expect(opened).toEqual(["/usage:/usage", "/runs:/runs", `${EXTENSION.path}:${EXTENSION.path}`]);

    const items = buildCommandItems(registry.list(), "darwin");
    expect(items.map((item) => [item.group, item.label])).toEqual([
        ["Go", "Artifacts"],
        ["Go", "Usage"],
        ["Go", "Workflow runs"],
    ]);
    dispose();
    expect(registry.list()).toEqual([]);
});

test("@core no page command is titled Vera's Pages", () => {
    const registry = new CommandRegistry();
    const dispose = registerPageCommands(registry, { open: () => {} }, [USAGE, RUNS, EXTENSION]);
    const titles = buildCommandItems(registry.list(), "darwin").map((item) => item.label);
    expect(titles).not.toContain("Vera's Pages");
    expect(titles.every((title) => !title.includes("Pages"))).toBe(true);
    dispose();
});

test("Discover is a page command only while its flag is on", () => {
    const discover: ServedPage = { label: "Discover", path: DISCOVER_PAGE_PATH, extensionId: "vera.discover", pane: true };
    expect(pageCommandsPages([USAGE, discover], true).map((page) => page.path)).toEqual(["/usage", DISCOVER_PAGE_PATH]);
    expect(pageCommandsPages([USAGE, discover], false).map((page) => page.path)).toEqual(["/usage"]);

    const registry = new CommandRegistry();
    const dispose = registerPageCommands(registry, { open: () => {} }, pageCommandsPages([USAGE, discover], false));
    expect(buildCommandItems(registry.list(), "darwin").map((item) => item.label)).toEqual(["Usage", "Workflow runs"]);
    dispose();
});

test("built-in page commands register before the page server page list arrives", () => {
    const registry = new CommandRegistry();
    const opened: string[] = [];
    const dispose = registerPageCommands(registry, { open: (_page, path) => opened.push(path) }, []);

    expect(registry.execute(PAGE_COMMANDS.usage)).toBe(true);
    expect(registry.execute(PAGE_COMMANDS.runs)).toBe(true);
    expect(opened).toEqual(["/usage", "/runs"]);
    dispose();
});

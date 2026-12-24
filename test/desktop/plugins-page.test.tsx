import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";

import gullListing from "../fixtures/gull-plugin/listing.json";
import { PluginDetailPage } from "../../clients/ui/src/pages/PluginDetailPage.tsx";
import { PluginsPage } from "../../clients/ui/src/pages/PluginsPage.tsx";
import { setPluginListings, type PluginListing } from "../../clients/ui/src/plugins/catalog.ts";
import { announcePluginsChanged } from "../../clients/ui/src/plugins/changes.ts";
import {
    backToPlugins, button, clearToasts, click, fake, menuItem, openDetail, openRow, openTab, record, render, row,
    settle, Shell, text, toasts,
} from "./plugin-harness.tsx";

const gull = gullListing as PluginListing;
beforeEach(() => setPluginListings([]));
afterEach(() => {
    setPluginListings();
    clearToasts();
});

const names = (root: ParentNode, section: string) =>
    [...root.querySelectorAll(`[data-section="${section}"] .plugin-row-name`)].map((name) => name.textContent);
const headings = (root: ParentNode) => [...root.querySelectorAll(".plugin-section h2")].map((heading) => heading.textContent);
const menu = (body: HTMLElement) => body.querySelector("[role=menu]");
const selectedTab = (body: HTMLElement) => body.querySelector('[role=tab][aria-selected="true"]')?.textContent;
const addButton = (body: HTMLElement) => body.querySelector("[data-plugins-add]");

const press = async (body: HTMLElement, element: Element | null, key: string) => {
    expect(element).toBeTruthy();
    const { KeyboardEvent } = body.ownerDocument.defaultView as unknown as typeof globalThis;
    await act(async () => { element!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })); });
    await settle();
};

const search = async (body: HTMLElement, value: string) => {
    const input = body.querySelector("input[type=search]") as HTMLInputElement;
    const { HTMLInputElement: Input, Event } = body.ownerDocument.defaultView as unknown as typeof globalThis;
    await act(async () => {
        Object.getOwnPropertyDescriptor(Input.prototype, "value")!.set!.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await settle();
};

test("@core the page opens on Plugins, and the arrow keys move between the two tabs", async () => {
    const host = fake({ installed: ["tern-pack"], skills: [{ name: "sail", scope: "user" }] });
    await render(<Shell />, host, async (body) => {
        expect(text(body.querySelector("h1"))).toBe("Plugins");
        expect([...body.querySelectorAll("[role=tab]")].map((tab) => tab.textContent)).toEqual(["Plugins", "Skills"]);
        expect(selectedTab(body)).toBe("Plugins");
        expect(row(body, "tern-pack")).not.toBeNull();
        expect(row(body, "sail")).toBeNull();

        await press(body, body.querySelector('[role=tab][data-tab="plugins"]'), "ArrowRight");
        expect(selectedTab(body)).toBe("Skills");
        expect(row(body, "sail")).not.toBeNull();
        expect(row(body, "tern-pack")).toBeNull();

        await press(body, body.querySelector('[role=tab][data-tab="skills"]'), "ArrowLeft");
        expect(selectedTab(body)).toBe("Plugins");
    });
});

test("@core an empty Plugins tab says what plugins do and offers to install one", async () => {
    const host = fake();
    await render(<Shell />, host, async (body) => {
        const empty = body.querySelector(".plugins-empty")!;
        expect(text(empty)).toContain("No plugins yet");
        expect(text(empty)).toContain("Plugins connect Vera to other apps and add new features.");
        await click(button(empty, "Install a plugin"));
        expect(host.calls).toContainEqual(["choosePluginToInstall", "any"]);
    });
});

test("@core Yours is named only when Add to Vera is below it", async () => {
    await render(<Shell />, fake({ installed: ["tern-pack"] }), async (body) => {
        expect(headings(body)).toEqual([]);
    });
    setPluginListings([gull]);
    await render(<Shell />, fake({ installed: ["tern-pack"] }), async (body) => {
        expect(headings(body)).toEqual(["Yours", "Add to Vera"]);
        expect(names(body, "add")).toEqual(["Gull"]);
        expect(body.querySelector('[aria-label="Add Gull"]')).not.toBeNull();
    });
});

test("@core an empty Skills tab says so for the folder and keeps its picker", async () => {
    await render(<Shell folders={["/work/harbour"]} />, fake(), async (body) => {
        await openTab(body, "skills");
        expect(headings(body)).toEqual(["In folder"]);
        expect(text(body.querySelector("[data-plugins-folder]"))).toContain("harbour");
        expect(text(body.querySelector('[data-section="folder"]'))).toContain("No skills in this folder yet.");
    });
});

test("@core skills are listed as Yours, the folder's, and the included ones", async () => {
    const host = fake({
        skills: [{ name: "Mine", scope: "user" }, { name: "local", scope: "project" }, { name: "stock", scope: "builtin" }],
        skillWarnings: ["One skill could not be read."],
    });
    await render(<Shell folders={["/work/harbour"]} />, host, async (body) => {
        await openTab(body, "skills");
        expect(headings(body)).toEqual(["Yours", "In folder", "Included with Vera"]);
        expect(names(body, "yours")).toEqual(["Mine"]);
        expect(names(body, "folder")).toEqual(["Local"]);
        expect(names(body, "included")).toEqual(["Stock"]);
        expect(text(body.querySelector(".plugins-warning"))).toContain("One skill could not be read.");

        await click(body.querySelector("[data-plugins-folder]"));
        expect(text(menu(body))).toContain("Showing now");
        await click(menuItem(body, "Open skills folder"));
        expect(host.calls).toContainEqual(["openSkillsFolder", "folder", "/work/harbour"]);
    });
});

test("@core a missing folder says so and offers no skills folder to open", async () => {
    await render(<Shell folders={["/work/gone"]} />, fake({ folderMissing: true }), async (body) => {
        await openTab(body, "skills");
        expect(text(body.querySelector('[data-section="folder"]')))
            .toContain("This folder no longer exists. Choose another one to see its skills.");
        // The missing folder was the only one known, so there is nothing to choose.
        expect(body.querySelector("[data-plugins-folder]")?.hasAttribute("disabled")).toBe(true);
    });
});

test("@core a missing folder is not offered beside the others", async () => {
    await render(<Shell folders={["/work/gone", "/work/harbour"]} />, fake({ folderMissing: true }), async (body) => {
        await openTab(body, "skills");
        await click(body.querySelector("[data-plugins-folder]"));
        expect(menuItem(body, "harbour")).toBeDefined();
        expect(menuItem(body, "gone")).toBeUndefined();
        expect(menuItem(body, "Open skills folder")).toBeUndefined();
        expect(text(menu(body))).not.toContain("Showing now");
    });
});

test("@core a plugin that needs a sign-in offers it on its row", async () => {
    const host = fake({
        installed: ["tern-pack", "other"],
        needingSignIn: ["tern-pack"],
        states: { "tern-pack": record({ name: "tern-pack", from_catalog: false, sign_in_servers: ["tern"] }) },
        // The browser has not answered yet.
        login: new Promise(() => {}),
    });
    await render(<Shell />, host, async (body) => {
        expect(button(row(body, "other")!, "Sign in")).toBeUndefined();
        await click(button(row(body, "tern-pack")!, "Sign in"));
        expect(host.calls).toContainEqual(["mcpLogin", "tern"]);
        expect(toasts()).toContain("Finish signing in to Tern Pack in your browser.");
        expect(body.querySelector('[data-overlay="plugin-detail"]')).toBeNull();
    });
});

test("@core a turned-off plugin reads Off and offers no sign-in", async () => {
    const host = fake({ installed: ["tern-pack"], off: ["tern-pack"], needingSignIn: ["tern-pack"] });
    await render(<Shell />, host, async (body) => {
        const off = row(body, "tern-pack")!;
        expect(off.hasAttribute("data-off")).toBe(true);
        expect(text(off.querySelector(".plugin-row-off"))).toBe("Off");
        expect(button(off, "Sign in")).toBeUndefined();
        await click(off.querySelector(".plugin-row-more"));
        expect(menuItem(body, "Turn on")).toBeTruthy();
    });
});

test("@core on macOS, Add has one install item and Create a skill", async () => {
    const host = fake();
    await render(<Shell />, host, async (body) => {
        for (const tab of ["plugins", "skills"] as const) {
            await openTab(body, tab);
            await click(addButton(body));
            expect([...body.querySelectorAll("[role=menuitem] .menu-label")].map((item) => item.firstChild?.textContent))
                .toEqual(["Install a plugin…", "Create a skill"]);
            await click(addButton(body));
        }
        await click(addButton(body));
        await click(menuItem(body, "Install a plugin…"));
        expect(host.calls).toContainEqual(["choosePluginToInstall", "any"]);
    });
});

test("@core elsewhere, Add installs a folder or a file", async () => {
    const host = fake({ platform: "linux" });
    await render(<Shell />, host, async (body) => {
        for (const [label, from] of [["Install from a folder…", "folder"], ["Install from a file…", "file"]] as const) {
            await click(addButton(body));
            expect(menuItem(body, "Install a plugin…")).toBeUndefined();
            await click(menuItem(body, label));
            expect(host.calls).toContainEqual(["choosePluginToInstall", from]);
        }
        await click(body.querySelector("[data-plugins-install]"));
        expect(menuItem(body, "Install from a folder…")).toBeTruthy();
    });
});

test("@core a row menu closes on a click outside, a scroll, Tab or Escape, and opens nothing else", async () => {
    await render(<Shell />, fake({ installed: ["tern-pack"] }), async (body) => {
        const more = row(body, "tern-pack")!.querySelector(".plugin-row-more") as HTMLElement;
        const { Event, WheelEvent } = body.ownerDocument.defaultView as unknown as typeof globalThis;
        await click(more);
        await click(body.querySelector(".menu-backdrop"));
        expect(menu(body)).toBeNull();
        expect(body.querySelector('[data-overlay="plugin-detail"]')).toBeNull();

        await click(more);
        await act(async () => { body.querySelector(".menu-backdrop")!.dispatchEvent(new WheelEvent("wheel", { bubbles: true })); });
        expect(menu(body)).toBeNull();

        await click(more);
        await act(async () => { body.ownerDocument.defaultView!.dispatchEvent(new Event("scroll")); });
        expect(menu(body)).toBeNull();

        for (const key of ["Tab", "Escape"]) {
            await click(more);
            await press(body, body.ownerDocument.activeElement, key);
            expect(menu(body)).toBeNull();
        }
        expect(body.ownerDocument.activeElement).toBe(more);
    });
});

test("@core Remove is marked and asks first, and Cancel removes nothing", async () => {
    const host = fake({ installed: ["tern-pack"] });
    await render(<Shell />, host, async (body) => {
        const askToRemove = async () => {
            await click(row(body, "tern-pack")!.querySelector(".plugin-row-more"));
            expect(menuItem(body, "Remove")?.hasAttribute("data-danger")).toBe(true);
            await click(menuItem(body, "Remove"));
        };
        await askToRemove();
        await click(button(body, "Cancel"));
        expect(host.calls.filter(([call]) => call === "removePlugin")).toEqual([]);
        expect(row(body, "tern-pack")).not.toBeNull();

        await askToRemove();
        await click(body.querySelector("[data-plugin-remove-confirm]"));
        expect(host.calls).toContainEqual(["removePlugin", "tern-pack"]);
        expect(row(body, "tern-pack")).toBeNull();
        expect(toasts()).toContain("Tern Pack is removed. Vera reconnected.");
    });
});

test("@core coming back from a plugin's page restores the search and the opened section", async () => {
    // Gull is offered until it is installed, so a second offer keeps the Yours heading and its arrow.
    setPluginListings([gull, { ...gull, id: "tern", name: "Tern" }]);
    const installed = ["gull", "pack-b", "pack-c", "pack-d", "pack-e", "pack-f", "pack-g"];
    await render(<Shell />, fake({ installed, states: { gull: record() } }), async (body) => {
        const count = () => body.querySelectorAll('[data-section="yours"] .plugin-row').length;
        expect(count()).toBe(6);
        await click(body.querySelector(".plugin-section-more"));
        expect(count()).toBe(7);

        await openDetail(body);
        expect(body.querySelector("[data-plugin-breadcrumb]")).not.toBeNull();
        await backToPlugins(body);
        expect(count()).toBe(7);

        await search(body, "gull");
        await openDetail(body);
        await backToPlugins(body);
        expect((body.querySelector("input[type=search]") as HTMLInputElement).value).toBe("gull");
        expect(selectedTab(body)).toBe("Plugins");
        expect(count()).toBe(1);
    });
});

test("@core a search with no match says so, and spaces show everything", async () => {
    await render(<Shell />, fake({ installed: ["tern-pack"] }), async (body) => {
        await search(body, "quill");
        expect(text(body.querySelector("[data-plugin-no-match]"))).toBe("Nothing matches “quill”");
        expect(row(body, "tern-pack")).toBeNull();
        await search(body, "   ");
        expect(body.querySelector("[data-plugin-no-match]")).toBeNull();
        expect(row(body, "tern-pack")).not.toBeNull();
    });
});

test("@core a newly installed plugin is on screen, past the six-row limit", async () => {
    setPluginListings([gull]);
    const host = fake({ installed: ["pack-a", "pack-b", "pack-c", "pack-d", "pack-e", "pack-f"] });
    await render(<Shell><PluginsPage /></Shell>, host, async (body) => {
        const scrolled: string[] = [];
        const { HTMLElement } = body.ownerDocument.defaultView as unknown as typeof globalThis;
        HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
            scrolled.push(this.getAttribute("data-name") ?? "");
        };
        host.installed = [...host.installed, "zebra"];
        await act(async () => { announcePluginsChanged(); });
        await settle();
        expect(row(body, "zebra")).not.toBeNull();
        expect(scrolled).toContain("zebra");
    });
});

test("@core the sheet of a row turns it off or removes it", async () => {
    const host = fake({ installed: ["tern-pack"] });
    await render(<Shell />, host, async (body) => {
        await openRow(body, "tern-pack");
        const sheet = body.querySelector('[data-overlay="plugin-detail"]')!;
        expect(sheet.querySelector("[data-plugin-toggle]")).not.toBeNull();
        expect(sheet.querySelector("[data-plugin-remove]")).not.toBeNull();
    });
});

test("@core without the desktop app, the page says how to install an extension", async () => {
    await render(<Shell />, undefined, async (body) => {
        expect(text(body.querySelector("h1"))).toBe("Plugins");
        expect(text(body)).toContain("/extension install <path>");
        expect(addButton(body)).toBeNull();
        expect(body.querySelector("[role=tab]")).toBeNull();
    });
    await render(<Shell><PluginDetailPage id="gull" /></Shell>, undefined, async (body) => {
        expect(text(body.querySelector("h1"))).toBe("Plugin not found");
    });
});

test("@core with nothing to add below it, the plugin list is not cut at six", async () => {
    const installed = ["a", "b", "c", "d", "e", "f", "g"];
    await render(<Shell />, fake({ installed }), async (body) => {
        expect(body.querySelectorAll(".plugin-row")).toHaveLength(7);
        expect(body.querySelector(".plugin-section-more")).toBeNull();
    });
});

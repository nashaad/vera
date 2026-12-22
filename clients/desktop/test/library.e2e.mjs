// Library test for the desktop shell. Run with: node clients/desktop/test/library.e2e.mjs
// Needs the built page files: bun run pack:web. VERA_LIBRARY_SHOTS names a folder for its screenshots.
// Artifacts and the Whiteboard are cards on the Library page, not sidebar rows. Opening a page twice
// keeps one tab.

import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

import { configureFauxHome } from "./faux-home.mjs";
import { startTrial } from "./trial.mjs";

const ARTIFACTS = "/x/vera.artifacts/artifacts";
const SHOTS = process.env.VERA_LIBRARY_SHOTS;
const provider = createServer((request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ data: [{ id: "crow-0" }] }));
});
const trial = startTrial();
let failed = false;

function check(condition, message) {
    if (!condition) throw new Error(message);
}

try {
    await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
    configureFauxHome(trial.home, provider.address().port, "auto");
    // The Whiteboard needs its browser bundle: bun install && bun build.ts in official/excalidraw-whiteboard.
    const configPath = join(trial.home, "config.json");
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    config.extensions = [{ path: join(import.meta.dirname, "../../../official/excalidraw-whiteboard/extension"), enabled: true, config: {} }];
    writeFileSync(configPath, JSON.stringify(config, null, 2));
    const app = await trial.launch();
    const page = await app.firstWindow();
    await page.waitForSelector('.app[data-sessions="0"]', { timeout: 45_000 });
    await trial.waitForHost();

    await page.locator('button[data-page="library"]').waitFor({ timeout: 30_000 });
    check(await page.locator(`[data-extension-page="${ARTIFACTS}"]`).count() === 0, "Artifacts still has a sidebar row.");
    const centerTabs = page.locator('[data-switcher="center"] [data-tab]');
    const tabsBefore = await centerTabs.count();
    await page.locator('button[data-page="library"]').click();
    await page.locator("[data-library-tabs]").waitFor({ timeout: 15_000 });
    const tabNames = await page.locator("[data-library-tab]").allInnerTexts();
    console.log("library sub-tabs:", JSON.stringify(tabNames));
    check(tabNames.join() === "Recents,Starred,Artifacts,Whiteboard", "Unexpected sub-tabs: " + tabNames.join());
    const drawingTiles = page.locator("[data-library-new-page]");
    check(await drawingTiles.count() === 1 && (await drawingTiles.first().innerText()).includes("Drawing"), "The Drawing tile is missing.");
    check(await centerTabs.count() === tabsBefore, "The Library opened a tab.");
    check(await page.locator('[data-switcher="center"] [data-tab][data-active="true"]').count() === 0, "A tab is marked active under the Library.");
    check(await page.locator('button[data-page="library"]').getAttribute("data-active") === "true", "The Library row is not active.");
    const boardTabs = page.locator('[data-tab][data-container="page:/x/excalidraw-whiteboard/whiteboard"]');
    await drawingTiles.first().click();
    await boardTabs.first().waitFor({ timeout: 15_000 });
    check(await page.locator("[data-library-tabs]").count() === 0, "The Library stayed over the whiteboard tab.");
    // The board follows the chosen Vera theme, not the system scheme.
    const boardFrame = page.frameLocator("iframe").first();
    for (const [theme, excalidrawClass] of [["dark", "theme--dark"], ["light", "theme--light"]]) {
        await app.evaluate(({ Menu }, name) => Menu.getApplicationMenu().getMenuItemById(`theme.${name}`).click(), theme);
        await page.waitForFunction((name) => document.documentElement.getAttribute("data-color-scheme") === name, theme, { timeout: 15_000 });
        const wanted = excalidrawClass === "theme--dark" ? 1 : 0;
        for (let attempt = 0; attempt < 40; attempt += 1) {
            const dark = await boardFrame.locator(".excalidraw.theme--dark").count();
            if (dark === wanted) break;
            await new Promise((resolve) => setTimeout(resolve, 250));
        }
        check(await boardFrame.locator(".excalidraw.theme--dark").count() === wanted, `The board did not follow the ${theme} theme.`);
    }
    // The drawing is created in the background; Back once its frame shows the new board.
    for (let attempt = 0; attempt < 60; attempt += 1) {
        const count = await page.evaluate(async () => (await window.veraDesktop.readLibraryItems({ limit: 5 })).items?.length ?? 0);
        if (count > 0) break;
        await new Promise((resolve) => setTimeout(resolve, 500));
    }
    await page.getByRole("button", { name: "Back" }).first().click();
    await page.locator("[data-library-tabs]").waitFor({ timeout: 15_000 });
    const drawingCard = page.locator('[data-library-item^="excalidraw-whiteboard/"]').first();
    await drawingCard.waitFor({ timeout: 30_000 });
    check(await drawingCard.locator("img").count() === 0 && await drawingCard.locator(".library-icon").count() === 1, "An empty drawing card should show the page icon and no image.");
    console.log("library cards:", JSON.stringify(await page.locator("[data-library-item]").allInnerTexts()));
    // Star through the card, then find it under Starred.
    await drawingCard.hover();
    await drawingCard.locator("[data-library-star]").click();
    await page.locator('[data-library-tab="starred"]').click();
    await page.locator('[data-library-item^="excalidraw-whiteboard/"]').first().waitFor({ timeout: 15_000 });
    await page.locator('[data-library-item^="excalidraw-whiteboard/"] [data-library-star]').first().click();
    await page.locator("[data-library-empty]").waitFor({ timeout: 15_000 });
    await page.locator('[data-library-tab="recents"]').click();
    // Delete asks first; Cancel keeps the card, Delete removes it.
    const again = page.locator('[data-library-item^="excalidraw-whiteboard/"]').first();
    await again.waitFor({ timeout: 15_000 });
    await again.hover();
    await again.locator("[data-library-more]").click();
    await again.locator("[data-library-delete]").click();
    await page.getByText("This can't be undone.").waitFor({ timeout: 15_000 });
    if (SHOTS) await page.screenshot({ path: join(SHOTS, "library-delete-confirm.png") });
    await page.getByRole("button", { name: "Cancel" }).click();
    check(await page.locator('[data-library-item^="excalidraw-whiteboard/"]').count() === 1, "Cancel removed the card.");
    await again.hover();
    await again.locator("[data-library-more]").click();
    await again.locator("[data-library-delete]").click();
    await page.locator("[data-library-confirm-delete]").click();
    await page.locator('[data-library-item^="excalidraw-whiteboard/"]').waitFor({ state: "detached", timeout: 15_000 });
    // The open drawing keeps its tab; shown again, the tab is marked deleted and the page says so.
    const deletedTab = page.locator('[data-switcher="center"] [data-tab][data-container="page:/x/excalidraw-whiteboard/whiteboard"]').first();
    await deletedTab.click();
    for (let attempt = 0; attempt < 30 && !(await deletedTab.innerText()).includes("(deleted)"); attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 500));
    }
    const deletedLabel = await deletedTab.innerText();
    console.log("tab label after deleting its drawing:", deletedLabel);
    check(deletedLabel.startsWith("Untitled · ") && deletedLabel.endsWith("(deleted)"), `The tab of a deleted drawing reads "${deletedLabel}".`);
    await page.frameLocator("iframe").first().getByText("This drawing was deleted.").waitFor({ timeout: 15_000 });
    if (SHOTS) await page.screenshot({ path: join(SHOTS, "library-deleted-open.png") });
    await page.locator('[data-switcher="center"] [data-tab][data-container="page:/x/excalidraw-whiteboard/whiteboard"]').first().locator("xpath=..").locator(".switcher-close").click();
    await boardTabs.first().waitFor({ state: "detached", timeout: 15_000 });
    // The Drawing tile, a rectangle, back to the Library, then that drawing's card: still one Whiteboard tab.
    await page.locator('button[data-page="library"]').click();
    await page.locator("[data-library-new-page]").first().click();
    const drawFrame = page.frameLocator("iframe").first();
    const canvas = drawFrame.locator(".excalidraw canvas").first();
    await canvas.waitFor({ timeout: 30_000 });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const box = await canvas.boundingBox();
    check(box !== null, "No canvas box for the board.");
    const centerX = box.x + box.width / 2;
    const centerY = box.y + box.height / 2;
    await page.mouse.click(centerX, centerY);
    await page.keyboard.press("r");
    await page.mouse.move(centerX - 120, centerY - 80);
    await page.mouse.down();
    await page.mouse.move(centerX + 120, centerY + 80, { steps: 10 });
    await page.mouse.up();
    await page.keyboard.press("Escape");
    for (let attempt = 0; attempt < 60; attempt += 1) {
        const count = await page.evaluate(async () => (await window.veraDesktop.readLibraryItems({ limit: 5 })).items?.length ?? 0);
        if (count > 0) break;
        await new Promise((resolve) => setTimeout(resolve, 500));
    }
    await page.locator('button[data-page="library"]').click();
    const madeCard = page.locator('[data-library-item^="excalidraw-whiteboard/"]').first();
    for (let attempt = 0; attempt < 30 && await madeCard.count() === 0; attempt += 1) {
        await page.locator('[data-library-tab="starred"]').click();
        await page.locator('[data-library-tab="recents"]').click();
        await new Promise((resolve) => setTimeout(resolve, 500));
    }
    await madeCard.waitFor({ timeout: 30_000 });
    await madeCard.click();
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const acrossPanes = await page.locator(`[data-tab][data-container="page:/x/excalidraw-whiteboard/whiteboard"]`).count();
    console.log("whiteboard tabs after tile, drawing and card:", acrossPanes);
    check(acrossPanes === 1, `Expected one Whiteboard tab across both panes, found ${acrossPanes}.`);
    // A drawing opens once per window: its card focuses the tab that already shows it.
    await page.locator('button[data-page="library"]').click();
    await madeCard.waitFor({ timeout: 15_000 });
    await madeCard.click();
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const sameCard = await boardTabs.count();
    console.log("whiteboard tabs after opening the same card again:", sameCard);
    check(sameCard === 1, "Opening the same drawing again did not keep one tab.");
    // The Drawing tile makes a new drawing every time, so it does not focus the drawing already open.
    await page.locator('button[data-page="library"]').click();
    await page.locator('[data-library-new-page]').click();
    for (let attempt = 0; attempt < 30 && await boardTabs.count() < 2; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 500));
    }
    const afterTile = await boardTabs.count();
    console.log("whiteboard tabs after the Drawing tile with a drawing open:", afterTile);
    check(afterTile === 2, "The Drawing tile did not open a new drawing next to the open one.");
    const named = (labels) => labels.every((label) => label.startsWith("Untitled · "));
    for (let attempt = 0; attempt < 30 && !named(await boardTabs.allInnerTexts()); attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 500));
    }
    const labels = await boardTabs.allInnerTexts();
    console.log("whiteboard tab labels:", labels.join(" | "));
    check(named(labels) && labels[0] !== labels[1], "Each drawing tab is not named after its own drawing.");
    if (SHOTS) await page.screenshot({ path: join(SHOTS, "library-tab-names.png") });
    console.log("library e2e passed");
} catch (error) {
    failed = true;
    console.error(error);
} finally {
    await trial.cleanup();
    provider.close();
}
process.exit(failed ? 1 : 0);

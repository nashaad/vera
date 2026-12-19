import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { basename, join } from "node:path";
import { closeApp, startTrial } from "./trial.mjs";

const trial = startTrial();
const LONG_CELL = "A long cell that keeps going so the column has to wrap across several lines of the table";
const BODY = [
    "Text above the table.",
    "",
    "| Name | Notes |",
    "| ---- | ----- |",
    `| Ada | ${LONG_CELL} |`,
    "| Grace | **bold** `code` [link](https://example.com) |",
    "| Eve | [x](javascript:alert(1)) <img src=x onerror=alert(1)> |",
    "",
    "Text below the table.",
].join("\n");

// The Arc store is reached the way a person would from a terminal, against the trial home.
function arc(...args) {
    return execFileSync("bun", [join(trial.root, "clients", "cli", "main.ts"), "arc", ...args], {
        env: { ...process.env, VERA_HOME: trial.home, VERA_DEV_INSTANCE: `${basename(trial.root)} e2e` },
        encoding: "utf8",
    }).trim();
}

const app = await trial.launch();
const consoleMessages = [];
try {
    const page = await app.firstWindow();
    page.on("console", message => consoleMessages.push(message.text()));
    await page.waitForSelector('.app[data-sessions="0"]', { timeout: 45_000 });
    await trial.waitForHost();

    const created = JSON.parse(arc("task", "new", "Table task", "--body", BODY, "--json"));
    const ref = created.task?.id ?? created.id ?? created.ref;
    assert.ok(ref, `task id missing from ${JSON.stringify(created)}`);

    await page.locator('[data-page="arcTasks"]').click();
    await page.locator("[data-arc-task]").first().click();
    await page.getByRole("button", { name: "Edit description", exact: true }).click();
    await page.getByRole("button", { name: "Formatted", exact: true }).click();

    const table = page.locator(".notes-table table");
    await table.waitFor({ timeout: 15_000 });
    assert.equal(await table.locator("tr").count(), 4, "header plus three body rows");
    assert.equal(await table.locator("tr").first().locator("th").count(), 2);
    for (const row of await table.locator("tbody tr").all()) assert.equal(await row.locator("td").count(), 2);
    assert.deepEqual(await table.locator("th").allTextContents(), ["Name", "Notes"]);
    assert.equal(await table.locator("tbody tr").nth(0).locator("td").nth(1).textContent(), LONG_CELL);
    const rich = table.locator("tbody tr").nth(1).locator("td").nth(1);
    assert.equal(await rich.locator("strong").textContent(), "bold");
    assert.equal(await rich.locator("code").textContent(), "code");
    assert.equal(await rich.locator("a").getAttribute("href"), "https://example.com");
    assert.ok((await page.locator(".notes-table").evaluate(el => el.getBoundingClientRect().height)) > 0);

    const hostile = table.locator("tbody tr").nth(2).locator("td").nth(1);
    for (const href of await hostile.locator("a").evaluateAll(links => links.map(link => link.getAttribute("href") ?? ""))) {
        assert.ok(!/^\s*javascript:/i.test(href), `javascript href rendered: ${href}`);
    }
    assert.equal(await page.locator(".notes-table img[onerror], .notes-table [onerror]").count(), 0, "onerror attribute rendered");

    // A click on a body cell opens the cell editor; typing changes the description.
    await table.locator("tbody tr").nth(0).locator("td").nth(0).click();
    const cellInput = page.getByLabel("Edit table cell");
    await cellInput.waitFor({ timeout: 10_000 });
    await page.keyboard.type("Zed");
    await page.keyboard.press("Enter");
    const field = page.getByLabel("Task body");
    await page.waitForFunction(() => document.querySelector('[aria-label="Task body"]')?.cmTile?.root.view.state.doc.toString().includes("Zed"), null, { timeout: 10_000 });
    const edited = await field.evaluate(el => el.cmTile.root.view.state.doc.toString());
    assert.notEqual(edited, BODY);

    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.getByRole("button", { name: "Edit description", exact: true }).waitFor({ timeout: 15_000 });
    const stored = arc("task", "show", ref, "--json");
    assert.ok(stored.includes("Zed"), "saved description holds the edit");
    assert.ok(stored.includes("Text above the table.") && stored.includes("Text below the table."));

    const refused = consoleMessages.filter(text => text.includes("Refused to create a TrustedTypePolicy"));
    assert.deepEqual(refused, [], "no Trusted Types policy refusal");
    console.log("arc-table e2e: table rendered, edited and saved");
} catch (error) {
    console.error(consoleMessages.slice(-8).join("\n"));
    throw error;
} finally {
    await closeApp(app);
    await trial.cleanup();
}

console.log("arc-table.e2e passed");

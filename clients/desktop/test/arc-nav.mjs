// Opens one of Arc's tabs from the sidebar: Home, Tasks, Epics, Projects, Queue or Todos.
export async function openArcTab(page, name) {
    const row = page.locator('button.nav-row[data-page="arc"]');
    const tabs = page.locator('nav[aria-label="Arc"]:visible');
    await row.click();
    // The row can return to a task, which has no tabs; a second click leaves it for the list.
    await tabs.waitFor({ timeout: 5_000 }).catch(() => row.click());
    await tabs.getByRole("button", { name, exact: true }).click();
    await page.locator(`.arc-frame[data-tab="${name}"]:visible`).waitFor({ timeout: 15_000 });
}

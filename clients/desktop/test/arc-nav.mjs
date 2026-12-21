// Opens one of Arc's tabs from the sidebar: Home, Tasks, Projects, Queue, Later or Todos.
export async function openArcTab(page, name) {
    await page.locator('button.nav-row[data-page="arc"]').click();
    const tab = page.locator('nav[aria-label="Arc"]:visible').getByRole("button", { name, exact: true });
    await tab.click();
    await page.locator(`.arc-frame[data-tab="${name}"]:visible`).waitFor({ timeout: 15_000 });
}

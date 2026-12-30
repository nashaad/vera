// Playwright steps for the composer's "+" menu. `scope` is a page or one composer's locator.

function addButton(scope) {
    return scope.locator(".add-menu-anchor:visible > button");
}

export async function chooseAddRow(scope, name) {
    await addButton(scope).click();
    await scope.locator(".add-menu").getByRole("menuitem", { name }).click();
}

export async function openPermissionMenu(scope) {
    await chooseAddRow(scope, /^Permission mode/);
}

export async function permissionMode(scope) {
    await addButton(scope).click();
    const mode = await scope.locator(".add-menu-current").innerText();
    await addButton(scope).click();
    return mode;
}

export async function waitForPermissionMode(scope, label) {
    await addButton(scope).click();
    await scope.locator(`.add-menu-current:text-is("${label}")`).waitFor({ timeout: 15_000 });
    await addButton(scope).click();
}

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium, type BrowserContext, type Frame, type Page } from '../../clients/desktop/node_modules/playwright-core/index.mjs';
import { NotesStore } from '../../extensions/notes/store.ts';

const directory = mkdtempSync(join(process.env.AUTOSAVE_TEST_DIR ?? tmpdir(), 'notes-autosave-'));
const dbPath = join(directory, 'notes.sqlite');
const store = NotesStore.open(dbPath);
const pageHtml = Bun.file(join(import.meta.dir, 'live.html'));
let id = '';
let version = 0;
let attempts = 0;
let active = 0;
let maximumActive = 0;
let failures = 0;
let saveDelay = 0;

const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === '/' || path === '/editor') return new Response(pageHtml, { headers: { 'content-type': 'text/html' } });
        if (path === '/shell') return new Response(`<iframe title="Notes editor" style="width:100%;height:700px;border:0" src="/editor?note=${id}"></iframe>`, { headers: { 'content-type': 'text/html' } });
        if (path === '/state') return Response.json({ ...store.read(id), version, conflicts: store.conflicts(id, { state: 'open' }).conflicts });
        if (path === '/history' && request.method === 'GET') return Response.json(store.history(id).revisions);
        if (request.method !== 'POST') return new Response(null, { status: 404 });
        const data = await request.json();
        try {
            if (path === '/head') return Response.json(store.headState(data.id));
            if (path === '/read') {
                const note = store.read(data.id);
                return Response.json({ rev: note.headRev, title: note.title, text: note.text });
            }
            if (path === '/conflicts') return Response.json(store.conflicts(data.id, { state: 'open' }));
            if (path === '/history') return Response.json(store.history(data.id));
            if (path === '/restore') {
                const result = store.restore({ id: data.id ?? id, rev: data.rev, author: 'person' });
                version++;
                return Response.json(result);
            }
            if (path === '/save') {
                attempts++;
                active++;
                maximumActive = Math.max(maximumActive, active);
                try {
                    if (saveDelay) await Bun.sleep(saveDelay);
                    if (failures) {
                        failures--;
                        return Response.json({ error: 'Injected save error' }, { status: 500 });
                    }
                    const result = store.save({ id, baseRev: data.baseRev ?? data.base_rev, text: data.text, author: 'person' });
                    version++;
                    return Response.json(result);
                } finally {
                    active--;
                }
            }
            if (path === '/resolve') {
                const result = store.resolve({ conflict: data.conflict, choice: data.choice, author: 'person' });
                version++;
                return Response.json(result);
            }
            return new Response(null, { status: 404 });
        } catch (error) {
            return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 409 });
        }
    },
});
const url = server.url.href;
const browser = await chromium.launch({ channel: 'chrome', headless: true });
let lastId = '';
let lastText = '';

async function until(condition: () => boolean | Promise<boolean>, description: string, timeout = 5000) {
    const deadline = Date.now() + timeout;
    while (!await condition()) {
        if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${description}`);
        await Bun.sleep(40);
    }
}

function externalSave(text: string, baseRev = store.read(id).headRev) {
    store.save({ id, baseRev, text, author: 'other' });
    version++;
}

async function typeAtEnd(page: Page, frame: Page | Frame, text: string) {
    await frame.locator('.cm-line').filter({ hasText: 'Launch Monday' }).first().click();
    await page.keyboard.press('End');
    await page.keyboard.insertText(text);
}

async function toggle(frame: Page | Frame) {
    await frame.getByRole('button', { name: 'Note menu' }).click();
    await frame.getByRole('button', { name: 'Save automatically' }).click();
}

async function lineSelection(frame: Page | Frame, text: string) {
    return frame.locator('.cm-line').filter({ hasText: text }).first().evaluate(line => {
        const selection = window.getSelection();
        if (!selection?.anchorNode || !selection.focusNode || !line.contains(selection.anchorNode) || !line.contains(selection.focusNode)) {
            throw new Error('Selection is not in the expected line');
        }
        const column = (node: Node, offset: number) => {
            const range = document.createRange();
            range.setStart(line, 0);
            range.setEnd(node, offset);
            return range.toString().length;
        };
        return {
            text: line.textContent,
            anchor: column(selection.anchorNode, selection.anchorOffset),
            focus: column(selection.focusNode, selection.focusOffset),
            selected: selection.toString(),
            focused: line.closest('.cm-editor')?.classList.contains('cm-focused'),
        };
    });
}

async function run(name: string, check: (page: Page, context: BrowserContext) => Promise<void>) {
    if (process.env.AUTOSAVE_CASE && process.env.AUTOSAVE_CASE !== name) return;
    id = store.create({ title: name, text: '# Launch plan\n\nLaunch Monday\n\nSecond paragraph\n', author: 'person' }).id;
    version = 0;
    attempts = 0;
    active = 0;
    maximumActive = 0;
    failures = 0;
    saveDelay = 0;
    const context = await browser.newContext({ viewport: { width: 1080, height: 720 } });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    try {
        await check(page, context);
        assert.deepEqual(errors, [], `${name}: page errors`);
        assert.equal(active, 0, `${name}: save still active`);
        lastId = id;
        lastText = store.read(id).text;
        console.log(`${name}: passed`);
    } finally {
        await context.close();
    }
}

try {
    await run('default and debounce', async page => {
        await page.goto(url);
        await page.getByRole('button', { name: 'Note menu' }).click();
        assert.equal(await page.getByRole('button', { name: 'Save automatically' }).getAttribute('aria-pressed'), 'true');
        assert.ok((await page.getByRole('button', { name: 'Save automatically' }).innerText()).includes('On'));
        assert.equal(await page.getByRole('button', { name: 'Save', exact: true }).count(), 0);
        await page.getByRole('button', { name: 'Note menu' }).click();
        const original = store.read(id).text;
        await typeAtEnd(page, page, ' with');
        await Bun.sleep(400);
        assert.equal(store.read(id).text, original);
        await page.keyboard.insertText(' toast');
        await Bun.sleep(500);
        assert.equal(store.read(id).text, original);
        await until(() => store.read(id).text.includes('Launch Monday with toast'), 'debounced save');
        assert.equal(attempts, 1);
        await page.getByRole('status').getByText('Saved', { exact: true }).waitFor();
    });

    await run('maximum wait while typing', async page => {
        await page.goto(url);
        const started = Date.now();
        await typeAtEnd(page, page, ' 0');
        for (let number = 1; number <= 8; number++) {
            await Bun.sleep(550);
            await page.keyboard.insertText(String(number));
            assert.equal(attempts, 0);
        }
        await until(() => attempts === 1, 'maximum-wait save', 1800);
        assert.ok(Date.now() - started < 6500);
        await until(() => store.read(id).text.includes('Launch Monday 012345678'), 'continuously typed text');
        await page.getByRole('status').getByText('Saved', { exact: true }).waitFor();
    });

    await run('off mode and shortcuts', async page => {
        await page.goto(url);
        await toggle(page);
        await typeAtEnd(page, page, ' manual');
        await page.getByRole('status').getByText('Unsaved changes', { exact: true }).waitFor();
        await Bun.sleep(1200);
        assert.equal(attempts, 0);
        await page.keyboard.press('Control+s');
        await until(() => store.read(id).text.includes('Launch Monday manual'), 'Ctrl+S save');
        await page.getByRole('status').getByText('Saved', { exact: true }).waitFor();
        await page.reload();
        await page.getByRole('button', { name: 'Note menu' }).click();
        assert.equal(await page.getByRole('button', { name: 'Save automatically' }).getAttribute('aria-pressed'), 'false');
        assert.ok((await page.getByRole('button', { name: 'Save automatically' }).innerText()).includes('Off'));
        await page.getByRole('button', { name: 'Note menu' }).click();
        await typeAtEnd(page, page, ' again');
        await page.keyboard.press('Meta+s');
        await until(() => store.read(id).text.includes('Launch Monday manual again'), 'Cmd+S save');
    });

    await run('setting across editors', async (page, context) => {
        await page.goto(url);
        const other = await context.newPage();
        await other.goto(url);
        await toggle(page);
        await other.getByRole('button', { name: 'Note menu' }).click();
        await until(async () => await other.getByRole('button', { name: 'Save automatically' }).getAttribute('aria-pressed') === 'false', 'setting in the other editor');
        await other.getByRole('button', { name: 'Note menu' }).click();
        await typeAtEnd(other, other, ' other editor');
        await Bun.sleep(1200);
        assert.equal(attempts, 0);
        await toggle(page);
        await until(() => store.read(id).text.includes('Launch Monday other editor'), 'save after enabling in the other editor');
        await other.getByRole('status').getByText('Saved', { exact: true }).waitFor();
        await other.reload();
        await other.getByRole('button', { name: 'Note menu' }).click();
        assert.equal(await other.getByRole('button', { name: 'Save automatically' }).getAttribute('aria-pressed'), 'true');
        await other.close();
    });

    await run('shortcut with autosave on', async page => {
        await page.goto(url);
        await typeAtEnd(page, page, ' shortcut');
        await page.keyboard.press('Meta+s');
        await until(() => store.read(id).text.includes('Launch Monday shortcut'), 'shortcut with autosave on');
        await page.getByRole('status').getByText('Saved', { exact: true }).waitFor();
        await Bun.sleep(900);
        assert.equal(attempts, 1);
    });

    await run('clean shortcut saves', async page => {
        await page.goto(url);
        await toggle(page);
        await page.keyboard.press('Meta+s');
        await page.getByRole('status').getByText('Saved', { exact: true }).waitFor();
        assert.equal(attempts, 1);
        await page.keyboard.press('Control+s');
        await until(() => attempts === 2 && active === 0, 'clean Ctrl+S save');
    });

    await run('history shortcut saves draft', async page => {
        await page.goto(url);
        await toggle(page);
        await typeAtEnd(page, page, ' history');
        await page.getByRole('button', { name: 'Note menu' }).click();
        await page.getByRole('button', { name: 'History', exact: true }).click();
        await page.getByRole('heading', { name: 'History' }).waitFor();
        await page.keyboard.press('Meta+s');
        await until(() => store.read(id).text.includes('Launch Monday history'), 'save while History is open');
        await page.getByRole('status').getByText('Saved', { exact: true }).waitFor();
        await page.getByRole('heading', { name: 'History' }).waitFor();
    });

    await run('history shortcut opens new conflict', async page => {
        await page.goto(url);
        await toggle(page);
        const original = store.read(id);
        await typeAtEnd(page, page, ' mine');
        externalSave(original.text.replace('Launch Monday', 'Launch Friday'), original.headRev);
        await page.getByRole('button', { name: 'View change' }).waitFor();
        await page.getByRole('button', { name: 'Note menu' }).click();
        await page.getByRole('button', { name: 'History', exact: true }).click();
        await page.getByRole('heading', { name: 'History' }).waitFor();
        await page.keyboard.press('Meta+s');
        await page.getByRole('heading', { name: 'Saved changes' }).waitFor();
        await page.getByRole('heading', { name: 'History' }).waitFor({ state: 'hidden' });
        assert.equal(store.conflicts(id, { state: 'open' }).conflicts.length, 1);
    });

    await run('history shortcut opens known conflict', async page => {
        const original = store.read(id);
        externalSave(original.text.replace('Launch Monday', 'Launch Friday'), original.headRev);
        externalSave(original.text.replace('Launch Monday', 'Launch Tuesday'), original.headRev);
        await page.goto(url);
        await toggle(page);
        await page.getByRole('button', { name: 'Note menu' }).click();
        await page.getByRole('button', { name: 'History', exact: true }).click();
        await page.getByRole('heading', { name: 'History' }).waitFor();
        await page.keyboard.press('Meta+s');
        await page.getByRole('heading', { name: 'Saved changes' }).waitFor();
        await page.getByRole('heading', { name: 'History' }).waitFor({ state: 'hidden' });
        assert.equal(attempts, 0);
    });

    await run('review shortcut saves draft', async page => {
        await page.goto(url);
        await toggle(page);
        await typeAtEnd(page, page, ' local');
        externalSave(store.read(id).text.replace('Second paragraph', 'Other paragraph'));
        await page.getByRole('button', { name: 'View change' }).click();
        await page.getByRole('heading', { name: 'Saved changes' }).waitFor();
        await page.keyboard.press('Control+s');
        await until(() => store.read(id).text.includes('Launch Monday local'), 'save while review is open');
        assert.ok(store.read(id).text.includes('Other paragraph'));
        assert.equal(store.conflicts(id, { state: 'open' }).conflicts.length, 0);
    });

    await run('clean conflict flush and shortcut', async page => {
        const original = store.read(id);
        externalSave(original.text.replace('Launch Monday', 'Launch Wednesday'), original.headRev);
        externalSave(original.text.replace('Launch Monday', 'Launch Tuesday'), original.headRev);
        assert.equal(store.conflicts(id, { state: 'open' }).conflicts.length, 1);
        await page.goto(`${url}shell`);
        const frame = page.frames().find(item => item.url().includes('/editor?note='));
        assert.ok(frame);
        await frame.locator('.cm-content').waitFor();
        await toggle(frame);
        assert.equal(await frame.evaluate(() => (window as any).noteTab.flush()), true);
        assert.equal(attempts, 0);
        await page.keyboard.press('Meta+s');
        await frame.getByRole('heading', { name: 'Saved changes' }).waitFor();
        assert.equal(attempts, 0);
        await frame.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
        await frame.locator('.cm-line').filter({ hasText: 'Launch Wednesday' }).click();
        await page.keyboard.press('End');
        await page.keyboard.insertText(' pending');
        assert.equal(await frame.evaluate(() => (window as any).noteTab.flush()), false);
        assert.equal(attempts, 0);
        await page.keyboard.press('Control+s');
        await frame.getByRole('heading', { name: 'Saved changes' }).waitFor();
        assert.equal(store.conflicts(id, { state: 'open' }).conflicts.length, 1);
    });

    await run('shortcut opens incoming conflict', async page => {
        await page.goto(url);
        await toggle(page);
        const original = store.read(id);
        externalSave(original.text.replace('Launch Monday', 'Launch Wednesday'), original.headRev);
        externalSave(original.text.replace('Launch Monday', 'Launch Tuesday'), original.headRev);
        await page.getByRole('button', { name: 'View change' }).waitFor();
        await page.keyboard.press('Meta+s');
        await page.getByRole('heading', { name: 'Saved changes' }).waitFor();
        assert.equal(attempts, 0);
    });

    await run('clean note adopts an external edit', async page => {
        await page.goto(url);
        externalSave(store.read(id).text.replace('Second paragraph', 'Other paragraph'));
        await until(async () => (await page.locator('.cm-content').innerText()).includes('Other paragraph'), 'external edit adopted', 2000);
        await page.getByRole('status').getByText('Updated', { exact: true }).waitFor();
        assert.equal(await page.getByRole('button', { name: 'View change' }).count(), 0);
    });

    await run('dirty status with incoming changes', async page => {
        await page.goto(url);
        await toggle(page);
        await typeAtEnd(page, page, ' local');
        externalSave(store.read(id).text.replace('Second paragraph', 'Other paragraph'));
        await page.getByRole('button', { name: 'View change' }).waitFor();
        await page.getByRole('status').filter({ hasText: 'Unsaved changes' }).waitFor();
        await page.keyboard.press('Meta+z');
        await until(async () => !(await page.getByRole('status').innerText()).includes('Unsaved changes'), 'clean status');
        assert.equal(attempts, 0);
    });

    await run('history pause', async page => {
        await page.goto(url);
        await typeAtEnd(page, page, ' after history');
        await page.getByRole('button', { name: 'Note menu' }).click();
        await page.getByRole('button', { name: 'History', exact: true }).click();
        await page.getByRole('heading', { name: 'History' }).waitFor();
        await Bun.sleep(1200);
        assert.equal(attempts, 0);
        await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
        await until(() => store.read(id).text.includes('Launch Monday after history'), 'save after history');
    });

    await run('restore the original text', async page => {
        const original = store.read(id).text;
        await page.goto(url);
        await toggle(page);
        await typeAtEnd(page, page, ' changed');
        await page.keyboard.press('Meta+s');
        await page.getByRole('status').getByText('Saved', { exact: true }).waitFor();
        await page.getByRole('button', { name: 'Note menu' }).click();
        await page.getByRole('button', { name: 'History', exact: true }).click();
        await page.getByRole('listitem').filter({ hasText: 'Revision 1' }).getByRole('button', { name: 'Restore' }).click();
        await page.getByRole('heading', { name: 'History' }).waitFor({ state: 'hidden' });
        assert.equal(store.read(id).text, original);
        assert.ok(!(await page.locator('.cm-content').innerText()).includes('Launch Monday changed'));
    });

    await run('review pause', async page => {
        await page.goto(url);
        await toggle(page);
        await typeAtEnd(page, page, ' local');
        externalSave(store.read(id).text.replace('Second paragraph', 'Other paragraph'));
        await page.getByRole('button', { name: 'View change' }).click();
        await page.getByRole('heading', { name: 'Saved changes' }).waitFor();
        await toggle(page);
        await Bun.sleep(1200);
        assert.equal(attempts, 0);
        await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
        await until(() => store.read(id).text.includes('Launch Monday local'), 'save after review');
        assert.ok(store.read(id).text.includes('Other paragraph'));
    });

    await run('open conflict pause', async page => {
        await page.goto(url);
        await toggle(page);
        await typeAtEnd(page, page, ' local');
        const base = store.read(id).headRev;
        const original = store.read(id).text;
        externalSave(original.replace('Second paragraph', 'Second paragraph saved'), base);
        externalSave(original.replace('Second paragraph', 'Second paragraph other'), base);
        const [conflict] = store.conflicts(id, { state: 'open' }).conflicts;
        assert.ok(conflict);
        await page.getByRole('button', { name: 'View change' }).waitFor();
        await toggle(page);
        await Bun.sleep(1200);
        assert.equal(attempts, 0);
        store.resolve({ conflict: conflict.id, choice: 'theirs', author: 'other' });
        version++;
        await until(() => store.read(id).text.includes('Launch Monday local'), 'save after conflict resolved');
        assert.ok(store.read(id).text.includes('Second paragraph saved'));
    });

    for (const [choice, expected] of [
        ['Use Launch Friday with toasts', 'Launch Friday with toasts'],
        ['Keep saved', 'Launch Friday'],
        ['Use my edit', 'Launch Monday with toasts'],
    ]) {
        await run(`manual conflict ${choice}`, async (page, context) => {
            await page.goto(url);
            const other = await context.newPage();
            await other.goto(url);
            await toggle(page);
            await until(async () => await other.evaluate(() => localStorage.getItem('notes.autosave')) === '0', 'manual setting in both editors');
            await typeAtEnd(page, page, ' with toasts');
            const selection = await lineSelection(page, 'Launch Monday');
            await other.locator('.cm-line').filter({ hasText: 'Launch Monday' }).click();
            await other.keyboard.press('End');
            for (const _ of 'Monday') await other.keyboard.press('Backspace');
            await other.keyboard.insertText('Friday');
            await other.keyboard.press('Meta+s');
            await until(() => store.read(id).text.includes('Launch Friday'), 'other editor save');
            await page.getByRole('button', { name: 'View change' }).waitFor();
            assert.deepEqual(await lineSelection(page, 'Launch Monday'), selection);
            await page.getByRole('button', { name: 'View change' }).click();
            const changes = page.getByLabel('Changes since you opened this revision');
            assert.equal(await changes.locator('.previous code').innerText(), 'Launch Monday');
            assert.equal(await changes.locator('.incoming code').innerText(), 'Launch Friday');
            await page.keyboard.press('Escape');
            await page.getByRole('heading', { name: 'Saved changes' }).waitFor({ state: 'hidden' });
            await page.keyboard.press('Meta+s');
            await page.getByRole('button', { name: choice, exact: true }).click();
            await page.getByRole('heading', { name: 'Saved changes' }).waitFor({ state: 'hidden' });
            assert.ok(store.read(id).text.includes(expected));
            await page.reload();
            await page.locator('.cm-line').filter({ hasText: expected }).waitFor();
            await other.close();
        });
    }

    await run('manual review applies incoming changes', async page => {
        await page.goto(url);
        await toggle(page);
        await page.locator('.cm-line').filter({ hasText: 'Launch plan' }).first().click();
        await page.keyboard.press('Home');
        await page.keyboard.insertText('Local line\n');
        const original = store.read(id).text;
        externalSave(original.replace('Launch Monday', 'Launch Friday').replace('Second paragraph', 'Other paragraph'));
        await page.getByRole('button', { name: 'View change' }).click();
        const cards = page.locator('dialog .change-card');
        assert.equal(await cards.count(), 2);
        await cards.first().getByRole('button', { name: 'Apply to draft' }).click();
        await cards.first().getByText('Applied to draft', { exact: true }).waitFor();
        await cards.last().getByRole('button', { name: 'Apply to draft' }).click();
        await page.getByRole('heading', { name: 'Saved changes' }).waitFor({ state: 'hidden' });
        assert.ok((await page.locator('.cm-content').innerText()).includes('Launch Friday'));
        assert.ok((await page.locator('.cm-content').innerText()).includes('Local line'));
        assert.ok((await page.locator('.cm-content').innerText()).includes('Other paragraph'));
        assert.equal(attempts, 0);
    });

    await run('typing while saving', async page => {
        await page.goto(url);
        saveDelay = 1500;
        await typeAtEnd(page, page, ' before');
        await until(() => active === 1, 'automatic save in flight');
        await Bun.sleep(250);
        assert.equal(active, 1);
        externalSave(store.read(id).text.replace('Second paragraph', 'Other paragraph'));
        await page.keyboard.insertText(' during');
        const selection = await lineSelection(page, 'Launch Monday');
        await until(() => store.read(id).text.includes('Launch Monday before during'), 'text typed during save', 6000);
        await page.getByRole('status').getByText('Saved', { exact: true }).waitFor();
        assert.deepEqual(await lineSelection(page, 'Launch Monday'), selection);
        assert.ok(store.read(id).text.includes('Other paragraph'));
        assert.equal(maximumActive, 1);
        assert.equal(attempts, 2);
    });

    await run('saved merge preserves selection and undo', async page => {
        await page.goto(url);
        await toggle(page);
        saveDelay = 1400;
        await typeAtEnd(page, page, ' local');
        await page.keyboard.press('Meta+s');
        await until(() => active === 1, 'save in flight');
        const original = store.read(id);
        externalSave(original.text.replace('Launch plan', 'Pirate voyage').replace('Second paragraph', 'Second paragraph remote'));
        await page.keyboard.press('ArrowLeft');
        await page.keyboard.press('Shift+ArrowLeft');
        await page.keyboard.press('Shift+ArrowLeft');
        const selection = await lineSelection(page, 'Launch Monday');
        await until(() => attempts === 1 && active === 0, 'save response');
        await until(async () => (await page.locator('.cm-content').innerText()).includes('Pirate voyage'), 'merged saved text');
        assert.deepEqual(await lineSelection(page, 'Launch Monday'), selection);
        await page.keyboard.press('Meta+z');
        await until(async () => !(await page.locator('.cm-content').innerText()).includes('Launch Monday local'), 'local undo after merge');
        const text = await page.locator('.cm-content').innerText();
        assert.ok(text.includes('Pirate voyage'));
        assert.ok(text.includes('Second paragraph remote'));
    });

    await run('late merge preserves selection and undo', async page => {
        await page.goto(url);
        await toggle(page);
        saveDelay = 1800;
        await typeAtEnd(page, page, ' first');
        await page.keyboard.press('Meta+s');
        await until(() => active === 1, 'save in flight');
        await Bun.sleep(650);
        await page.keyboard.insertText(' late');
        const original = store.read(id);
        externalSave(original.text.replace('Launch plan', 'Pirate voyage').replace('Second paragraph', 'Second paragraph remote'));
        await page.keyboard.press('ArrowLeft');
        await page.keyboard.press('Shift+ArrowLeft');
        await page.keyboard.press('Shift+ArrowLeft');
        const selection = await lineSelection(page, 'Launch Monday');
        await until(async () => (await page.locator('.cm-content').innerText()).includes('Pirate voyage'), 'rebased saved text', 10000);
        await until(() => attempts === 2 && active === 0, 'follow-up save', 10000);
        await page.getByRole('status').getByText('Saved', { exact: true }).waitFor();
        assert.deepEqual(await lineSelection(page, 'Launch Monday'), selection);
        await page.keyboard.press('Meta+z');
        await until(async () => !(await page.locator('.cm-content').innerText()).includes('Launch Monday first late'), 'late edit undo after rebase');
        const text = await page.locator('.cm-content').innerText();
        assert.ok(text.includes('Launch Monday first'));
        assert.ok(text.includes('Pirate voyage'));
        assert.ok(text.includes('Second paragraph remote'));
    });

    await run('late edits survive conflict review', async page => {
        await page.goto(`${url}shell`);
        const frame = page.frames().find(item => item.url().includes('/editor?note='));
        assert.ok(frame);
        await frame.locator('.cm-content').waitFor();
        await toggle(frame);
        await typeAtEnd(page, frame, ' mine');
        await frame.locator('.cm-line').filter({ hasText: 'Second paragraph' }).click();
        await page.keyboard.press('End');
        externalSave(store.read(id).text.replace('Launch Monday', 'Launch Tuesday'));
        saveDelay = 200;
        const late = await frame.evaluate(async () => {
            const flushing = (window as any).noteTab.flush();
            const inserted = document.execCommand('insertText', false, ' late');
            return { inserted, saved: await flushing };
        });
        assert.deepEqual(late, { inserted: true, saved: false });
        await frame.getByRole('button', { name: 'Keep saved' }).click();
        await frame.getByRole('heading', { name: 'Saved changes' }).waitFor({ state: 'hidden' });
        await until(async () => (await frame.locator('.cm-content').innerText()).includes('Second paragraph late'), 'late draft after conflict review');
        assert.equal(await frame.evaluate(() => (window as any).noteTab.flush()), true);
        assert.ok(store.read(id).text.includes('Launch Tuesday'));
        assert.ok(store.read(id).text.includes('Second paragraph late'));
    });

    await run('draft survives existing conflict', async page => {
        const original = store.read(id);
        externalSave(original.text.replace('Launch Monday', 'Launch Wednesday'), original.headRev);
        externalSave(original.text.replace('Launch Monday', 'Launch Tuesday'), original.headRev);
        assert.equal(store.conflicts(id, { state: 'open' }).conflicts.length, 1);
        await page.goto(`${url}shell`);
        const frame = page.frames().find(item => item.url().includes('/editor?note='));
        assert.ok(frame);
        await frame.locator('.cm-content').waitFor();
        await toggle(frame);
        await frame.locator('.cm-line').filter({ hasText: 'Second paragraph' }).click();
        await page.keyboard.press('End');
        await page.keyboard.insertText(' pending');
        await frame.getByRole('button', { name: 'View change' }).click();
        await frame.getByRole('button', { name: 'Keep saved' }).click();
        await frame.getByRole('heading', { name: 'Saved changes' }).waitFor({ state: 'hidden' });
        await until(async () => (await frame.locator('.cm-content').innerText()).includes('Second paragraph pending'), 'draft after existing conflict');
        assert.equal(await frame.evaluate(() => (window as any).noteTab.flush()), true);
        assert.ok(store.read(id).text.includes('Launch Wednesday'));
        assert.ok(store.read(id).text.includes('Second paragraph pending'));
    });

    await run('failure and retry', async page => {
        await page.goto(url);
        failures = 1;
        await typeAtEnd(page, page, ' failed');
        await page.getByRole('status').getByText('Injected save error', { exact: true }).waitFor();
        assert.equal(attempts, 1);
        await Bun.sleep(1800);
        assert.equal(attempts, 1);
        await page.keyboard.insertText(' retry');
        await until(() => store.read(id).text.includes('Launch Monday failed retry'), 'retry after edit');
        await page.getByRole('status').getByText('Saved', { exact: true }).waitFor();
        assert.equal(attempts, 2);
        failures = 1;
        await page.keyboard.insertText(' again');
        await page.keyboard.press('Meta+s');
        await page.getByRole('status').getByText('Injected save error', { exact: true }).waitFor();
        await Bun.sleep(1000);
        assert.equal(attempts, 3);
        await page.keyboard.press('Meta+s');
        await until(() => store.read(id).text.includes('Launch Monday failed retry again'), 'retry with shortcut');
        assert.equal(attempts, 4);
    });

    await run('shortcut during an in-flight save', async page => {
        await page.goto(url);
        await toggle(page);
        saveDelay = 1200;
        await typeAtEnd(page, page, ' first');
        await page.keyboard.press('Meta+s');
        await until(() => active === 1, 'manual save in flight');
        await Bun.sleep(250);
        await page.keyboard.insertText(' second');
        await page.keyboard.press('Meta+s');
        await until(() => store.read(id).text.includes('Launch Monday first second'), 'queued shortcut save', 5000);
        assert.equal(maximumActive, 1);
        assert.equal(attempts, 2);
    });

    await run('typing during failed save', async page => {
        await page.goto(url);
        failures = 1;
        saveDelay = 1000;
        await typeAtEnd(page, page, ' before');
        await until(() => active === 1, 'failed save in flight');
        await Bun.sleep(250);
        await page.keyboard.insertText(' during');
        await page.getByRole('status').getByText('Injected save error', { exact: true }).waitFor();
        await Bun.sleep(1200);
        assert.equal(attempts, 1);
        await page.keyboard.insertText(' after');
        await until(() => store.read(id).text.includes('Launch Monday before during after'), 'retry after failed in-flight edit', 5000);
        assert.equal(attempts, 2);
    });

    await run('desktop flush and serialization', async page => {
        await page.goto(`${url}shell`);
        const frame = page.frames().find(item => item.url().includes('/editor?note='));
        assert.ok(frame);
        await frame.locator('.cm-content').waitFor();
        await typeAtEnd(page, frame, ' flush on');
        assert.equal(await frame.evaluate(() => (window as any).noteTab.flush()), true);
        await frame.getByRole('status').getByText('Saved', { exact: true }).waitFor();
        assert.ok(store.read(id).text.includes('Launch Monday flush on'));
        await toggle(frame);
        await typeAtEnd(page, frame, ' flush off');
        assert.equal(await frame.evaluate(() => (window as any).noteTab.flush()), true);
        await frame.getByRole('status').getByText('Saved', { exact: true }).waitFor();
        assert.ok(store.read(id).text.includes('Launch Monday flush on flush off'));
        saveDelay = 1200;
        await typeAtEnd(page, frame, ' in flight');
        await page.keyboard.press('Meta+s');
        await until(() => active === 1, 'in-flight save');
        assert.equal(await frame.evaluate(() => (window as any).noteTab.flush()), true);
        await frame.getByRole('status').getByText('Saved', { exact: true }).waitFor();
        assert.equal(maximumActive, 1);
        assert.ok(store.read(id).text.includes('Launch Monday flush on flush off in flight'), store.read(id).text);
        saveDelay = 0;
        failures = 1;
        await typeAtEnd(page, frame, ' failure');
        assert.equal(await frame.evaluate(() => (window as any).noteTab.flush()), false);
        await frame.getByRole('status').filter({ hasText: 'Injected save error' }).waitFor();
        assert.equal(await frame.evaluate(() => (window as any).noteTab.flush()), true);
        await frame.getByRole('status').getByText('Saved', { exact: true }).waitFor();
        assert.ok(store.read(id).text.includes('Launch Monday flush on flush off in flight failure'));
        saveDelay = 200;
        await typeAtEnd(page, frame, ' before flush');
        const late = await frame.evaluate(async () => {
            const flushing = (window as any).noteTab.flush();
            const inserted = document.execCommand('insertText', false, ' and late');
            return { inserted, saved: await flushing };
        });
        assert.deepEqual(late, { inserted: true, saved: true });
        assert.ok(store.read(id).text.includes('before flush and late'), store.read(id).text);
        assert.equal(maximumActive, 1);
    });
} finally {
    await browser.close();
    assert.equal(browser.isConnected(), false);
    await server.stop(true);
    store.close();
    const reopened = NotesStore.open(dbPath);
    try {
        if (lastId) assert.equal(reopened.read(lastId).text, lastText);
    } finally {
        reopened.close();
        rmSync(directory, { recursive: true, force: true });
    }
    console.log('Browser closed, server stopped, and persisted store reopened.');
}

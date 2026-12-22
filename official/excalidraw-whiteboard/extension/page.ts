// The page server transpiles this file alone and resolves no imports, so it stays one file.
const UNTITLED_TIME = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const UNTITLED_DATE = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

// The time comes first because a narrow tab cuts the end of its label.
export function untitledName(now: Date): string {
    return `Untitled · ${UNTITLED_TIME.format(now)}, ${UNTITLED_DATE.format(now)}`;
}

interface ContextItem {
    readonly label: string;
    readonly text: string;
}

interface PageDesktop {
    setContextProvider(provider: (() => Promise<ContextItem | undefined>) | undefined): void;
    recordVisit(query: Readonly<Record<string, string>>, options?: { readonly replace?: boolean }): void;
}

interface PageContext {
    readonly api: string;
    readonly page: string;
    readonly desktop: PageDesktop;
}

interface ContextElement {
    readonly id: string;
    readonly type: string;
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
    readonly isDeleted?: boolean;
    readonly text?: string;
}

interface BoardHandle {
    elements(): ContextElement[];
    appState(): { readonly selectedElementIds: Readonly<Record<string, boolean>> };
}

interface BoardRow {
    readonly id: string;
    readonly title: string;
    readonly rev: number;
    readonly created_by: string;
    readonly updated_at: number;
    readonly starred: number;
}

interface BoardList {
    readonly boards: BoardRow[];
    readonly total: number;
}

const EMPTY_LIST: BoardList = { boards: [], total: 0 };

interface BoardOptions {
    api: string;
    boardId: string;
    author: string;
    onReady: (handle: BoardHandle) => void;
}

interface BoardModule {
    mountBoard(root: HTMLElement, options: BoardOptions): () => void;
}

const LIST_LIMIT = 200;
const MINUTE_MS = 60_000;
const CARD_CSS = "display: flex; flex-direction: column; gap: 10px; min-width: 0; padding: 14px; border-radius: 12px; background: var(--vera-surface-panel);";
const LOAD_FAILED = "Could not load drawings.";
const SAVE_FAILED = "Could not save that change.";
const MUTED_CSS = "color: var(--vera-text-muted); font-size: 13px;";
const LINK_CSS = "display: flex; flex-direction: column; gap: 8px; min-width: 0; text-decoration: none;";
const PREVIEW_CSS = "display: block; width: 100%; aspect-ratio: 16 / 10; border-radius: 8px; background: var(--vera-surface-raised); object-fit: contain;";

export function mount(root: HTMLElement, context: PageContext): () => void {
    fillHeight(heightChain(root));
    root.style.fontFamily = "var(--vera-font-ui)";
    const url = new URL(location.href);
    if (url.searchParams.get("new") === "1") {
        return openNewDrawing(root, context);
    }
    const boardId = url.searchParams.get("board");
    if (boardId) context.desktop.recordVisit({ board: boardId }, { replace: true });
    return boardId ? openDrawing(root, context.api, boardId, context.desktop) : showList(root, context.api);
}

// Replaces ?new=1 with ?board=<id> in place, so Back does not return to the request. The desktop is told the new
// address, or it keeps matching the tab to ?new=1 and opens the same drawing again from its card.
function openNewDrawing(root: HTMLElement, context: PageContext): () => void {
    let disposed = false;
    let stop: () => void = () => {};
    createDrawing(context.api)
        .then((id) => {
            if (disposed) {
                return;
            }
            const url = new URL(location.href);
            url.searchParams.delete("new");
            url.searchParams.set("board", id);
            history.replaceState(history.state, "", url.href);
            context.desktop.recordVisit({ board: id }, { replace: true });
            stop = openDrawing(root, context.api, id, context.desktop);
        })
        .catch(() => {
            if (!disposed) {
                root.textContent = "This drawing could not be created.";
            }
        });
    return () => {
        disposed = true;
        stop();
        root.replaceChildren();
    };
}

function openDrawing(root: HTMLElement, api: string, boardId: string, desktop: PageDesktop): () => void {
    let disposed = false;
    let unmount: (() => void) | undefined;
    void (import(`${api}bundle`) as Promise<BoardModule>)
        .then((module) => {
            if (!disposed) {
                const options = boardOptions(api.replace(/\/$/, ""), boardId, (handle) => {
                    desktop.setContextProvider(() => drawingContext(api, boardId, handle));
                });
                unmount = module.mountBoard(root, options);
            }
        })
        .catch(() => {
            if (!disposed) {
                root.textContent = "This drawing could not be loaded.";
            }
        });
    return () => {
        disposed = true;
        desktop.setContextProvider(undefined);
        unmount?.();
        root.replaceChildren();
    };
}

// A percentage height resolves only against a parent with a height, so every element from the root down is set.
export function heightChain<T extends { parentElement: T | null }>(root: T): T[] {
    const chain: T[] = [];
    for (let element: T | null = root; element; element = element.parentElement) {
        chain.unshift(element);
    }
    return chain;
}

export function fillHeight(elements: readonly { style: { height: string } }[]): void {
    for (const element of elements) {
        element.style.height = "100%";
    }
}

export function boardOptions(api: string, boardId: string, onHandle: (handle: BoardHandle) => void): BoardOptions {
    return {
        api,
        boardId,
        author: "person",
        onReady: (handle) => {
            Object.assign(window, { board: handle });
            onHandle(handle);
        },
    };
}

async function drawingContext(api: string, boardId: string, handle: BoardHandle): Promise<ContextItem | undefined> {
    const response = await fetch(`${api}board?id=${encodeURIComponent(boardId)}`);
    if (!response.ok) {
        throw new Error(`board failed: ${response.status}`);
    }
    const { title } = (await response.json()) as { title: string };
    return describeDrawing({
        id: boardId,
        title,
        elements: handle.elements(),
        selected: handle.appState().selectedElementIds,
    });
}

// Keeps the text under the 64 KiB context limit with room for the label.
export const CONTEXT_TEXT_BYTES = 60 * 1024;
const encoder = new TextEncoder();

export interface DrawingSnapshot {
    readonly id: string;
    readonly title: string;
    readonly elements: readonly ContextElement[];
    readonly selected: Readonly<Record<string, boolean>>;
}

// Selected elements come first; the text says how many elements were left out.
export function describeDrawing(snapshot: DrawingSnapshot): ContextItem {
    const live = snapshot.elements.filter((element) => element.isDeleted !== true);
    const picked = live.filter((element) => snapshot.selected[element.id] === true);
    const rest = live.filter((element) => snapshot.selected[element.id] !== true);
    const ordered = [...picked.map((element) => ({ element, selected: true })), ...rest.map((element) => ({ element, selected: false }))];
    const head = `Whiteboard drawing ${JSON.stringify(snapshot.title)} (id ${snapshot.id}), ${live.length} elements, ${picked.length} selected.`;
    const lines = [head];
    let used = encoder.encode(head).length;
    let shown = 0;
    for (const { element, selected } of ordered) {
        const line = `- ${selected ? "selected " : ""}${elementLine(element)}`;
        const size = encoder.encode(line).length + 1;
        if (used + size > CONTEXT_TEXT_BYTES) {
            break;
        }
        lines.push(line);
        used += size;
        shown += 1;
    }
    const left = ordered.length - shown;
    if (left > 0) {
        lines.push(`${left} elements left out to keep this under 60 KiB.`);
    }
    return { label: `Whiteboard: ${snapshot.title}`, text: lines.join("\n") };
}

function elementLine(element: ContextElement): string {
    const at = `(${Math.round(element.x)}, ${Math.round(element.y)})`;
    const size = `${Math.round(element.width)} x ${Math.round(element.height)}`;
    const text = element.text ? `: ${JSON.stringify(element.text)}` : "";
    return `${element.type} at ${at}, size ${size}${text}`;
}

// Each section is filled from the server's list on every change, so the cards always match the store.
type Section = { element: HTMLElement; grid: HTMLElement; note: HTMLElement };

type Home = {
    readonly api: string;
    readonly message: HTMLElement;
    readonly saved: Section;
    readonly recent: Section;
    starred: BoardList;
    all: BoardList;
    confirming: string | null;
    loaded: boolean;
    disposed: boolean;
};

function showList(root: HTMLElement, api: string): () => void {
    const home: Home = {
        api,
        message: statusLine(),
        saved: createSection("Saved"),
        recent: createSection("Recent"),
        starred: EMPTY_LIST,
        all: EMPTY_LIST,
        confirming: null,
        loaded: false,
        disposed: false,
    };
    const toolbar = document.createElement("div");
    toolbar.style.padding = "12px 16px";
    const newButton = document.createElement("button");
    newButton.textContent = "New drawing";
    newButton.style.cssText = "padding: 6px 12px; border: thin solid var(--vera-border-input); border-radius: 6px; background: var(--vera-surface-raised); color: var(--vera-text); font: inherit; font-size: 13px; cursor: pointer;";
    newButton.addEventListener("click", () => {
        home.message.textContent = "";
        createDrawing(api).then((id) => {
            const url = new URL(location.href);
            url.searchParams.set("board", id);
            location.assign(url.href);
        }).catch(() => {
            home.message.textContent = SAVE_FAILED;
        });
    });
    toolbar.append(newButton, home.message);
    const body = document.createElement("div");
    body.style.cssText = "padding: 0 16px 16px; color: var(--vera-text);";
    body.append(home.saved.element, home.recent.element);
    root.append(toolbar, body);
    void reload(home);
    return () => {
        home.disposed = true;
        root.replaceChildren();
    };
}

function statusLine(): HTMLElement {
    const message = document.createElement("p");
    message.style.cssText = "margin: 8px 0 0; color: var(--vera-text);";
    message.setAttribute("role", "status");
    return message;
}

function createSection(title: string): Section {
    const element = document.createElement("section");
    element.style.marginTop = "24px";
    const heading = document.createElement("h2");
    heading.textContent = title;
    heading.style.cssText = "margin: 0 0 12px; font-size: 15px; font-weight: 600; color: var(--vera-text);";
    const grid = document.createElement("div");
    grid.style.cssText = "display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 12px;";
    const note = document.createElement("p");
    note.style.cssText = `margin: 12px 0 0; ${MUTED_CSS}`;
    element.append(heading, grid, note);
    return { element, grid, note };
}

async function refresh(home: Home): Promise<void> {
    const [starred, all] = await Promise.all([loadList(home.api, true), loadList(home.api, false)]);
    if (home.disposed) {
        return;
    }
    home.starred = starred;
    home.all = all;
    home.loaded = true;
    home.message.textContent = "";
    render(home);
}

// A failed reload keeps the last good render and says so in the status line.
function reload(home: Home): Promise<void> {
    return refresh(home).catch(() => {
        if (!home.disposed) {
            home.message.textContent = LOAD_FAILED;
        }
    });
}

async function loadList(api: string, starredOnly: boolean): Promise<BoardList> {
    const filter = starredOnly ? "starred=1&" : "";
    const response = await fetch(`${api}boards?${filter}limit=${LIST_LIMIT}`);
    if (!response.ok) {
        throw new Error(`list failed: ${response.status}`);
    }
    return (await response.json()) as BoardList;
}

function render(home: Home): void {
    renderSection(home, home.saved, home.starred, "Star a drawing to keep it here.", "saved drawings");
    renderSection(home, home.recent, home.all, "No drawings yet.", "drawings");
}

function renderSection(home: Home, section: Section, list: BoardList, emptyText: string, noun: string): void {
    section.grid.replaceChildren(...list.boards.map((row) => card(home, row)));
    const left = list.total - list.boards.length;
    if (!home.loaded) {
        section.note.textContent = "";
    } else if (list.total === 0) {
        section.note.textContent = emptyText;
    } else if (left > 0) {
        section.note.textContent = `${left} more ${noun} not shown.`;
    } else {
        section.note.textContent = "";
    }
}

function card(home: Home, row: BoardRow): HTMLElement {
    const element = document.createElement("div");
    element.style.cssText = CARD_CSS;
    if (home.confirming === row.id) {
        element.append(confirmation(home, row));
    } else {
        element.append(summary(home, row), actions(home, row));
    }
    return element;
}

function summary(home: Home, row: BoardRow): HTMLElement {
    const element = document.createElement("div");
    element.style.cssText = "display: flex; flex-direction: column; gap: 6px; min-width: 0;";
    const link = document.createElement("a");
    link.href = `?board=${encodeURIComponent(row.id)}`;
    link.style.cssText = LINK_CSS;
    const title = document.createElement("span");
    title.textContent = row.title;
    title.style.cssText = "color: var(--vera-link); font-weight: 600; overflow-wrap: anywhere;";
    link.append(previewImage(home.api, row), title);
    const when = document.createElement("span");
    when.style.cssText = MUTED_CSS;
    when.textContent = `${madeBy(row.created_by)} · ${relativeTime(row.updated_at, Date.now())}`;
    element.append(link, when);
    return element;
}

// The address changes with the revision, so the browser keeps each preview until the drawing changes.
function previewImage(api: string, row: BoardRow): HTMLImageElement {
    const image = document.createElement("img");
    image.src = `${api}preview?id=${encodeURIComponent(row.id)}&rev=${row.rev}`;
    image.alt = "";
    image.loading = "lazy";
    image.style.cssText = PREVIEW_CSS;
    return image;
}

function actions(home: Home, row: BoardRow): HTMLElement {
    const element = document.createElement("div");
    element.style.cssText = "display: flex; justify-content: flex-end; gap: 4px;";
    const starred = row.starred === 1;
    const star = actionButton(starred ? "★" : "☆", () => void setStar(home, row, !starred), false);
    star.title = starred ? "Unstar" : "Star";
    star.setAttribute("aria-label", starred ? "Unstar" : "Star");
    element.append(star, actionButton("Delete", () => openConfirmation(home, row.id), false));
    return element;
}

function confirmation(home: Home, row: BoardRow): HTMLElement {
    const element = document.createElement("div");
    element.style.cssText = "display: flex; flex-direction: column; gap: 10px;";
    const question = document.createElement("p");
    question.style.cssText = "margin: 0; color: var(--vera-text); overflow-wrap: anywhere;";
    question.textContent = `Delete "${row.title}"? Its history goes too.`;
    const buttons = document.createElement("div");
    buttons.style.cssText = "display: flex; justify-content: flex-end; gap: 4px;";
    buttons.append(
        actionButton("Delete", () => void deleteDrawing(home, row.id), true),
        actionButton("Cancel", () => closeConfirmation(home), false),
    );
    element.append(question, buttons);
    return element;
}

function actionButton(label: string, onClick: () => void, danger: boolean): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    const colour = danger ? "var(--vera-danger)" : "var(--vera-text-muted)";
    button.style.cssText = `background: none; border: 0; border-radius: 6px; padding: 4px 8px; font: inherit; font-size: 13px; cursor: pointer; color: ${colour};`;
    button.addEventListener("click", onClick);
    return button;
}

function openConfirmation(home: Home, id: string): void {
    home.confirming = id;
    render(home);
}

function closeConfirmation(home: Home): void {
    home.confirming = null;
    render(home);
}

async function setStar(home: Home, row: BoardRow, starred: boolean): Promise<void> {
    try {
        await postJson(home.api, "star", { id: row.id, starred });
    } catch {
        home.message.textContent = SAVE_FAILED;
        return;
    }
    await reload(home);
}

async function deleteDrawing(home: Home, id: string): Promise<void> {
    try {
        await postJson(home.api, "delete", { id });
    } catch {
        home.message.textContent = SAVE_FAILED;
        return;
    }
    home.confirming = null;
    await reload(home);
}

async function postJson(api: string, path: string, body: unknown): Promise<void> {
    const response = await fetch(`${api}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
    });
    if (!response.ok) {
        throw new Error(`${path} failed: ${response.status}`);
    }
}

// Under a day shows elapsed time; older drawings show their date.
export function relativeTime(updatedAt: number, now: number): string {
    const minutes = Math.floor((now - updatedAt) / MINUTE_MS);
    if (minutes < 1) {
        return "just now";
    }
    if (minutes < 60) {
        return `${minutes} min ago`;
    }
    const hours = Math.floor(minutes / 60);
    if (hours < 24) {
        return `${hours} h ago`;
    }
    return new Date(updatedAt).toLocaleDateString();
}

export function madeBy(createdBy: string): string {
    if (createdBy === "agent") {
        return "Made by the agent";
    }
    if (createdBy === "person") {
        return "Made by you";
    }
    return `Made by ${createdBy}`;
}

export async function createDrawing(api: string): Promise<string> {
    const response = await fetch(`${api}boards`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: untitledName(new Date()) }),
    });
    if (!response.ok) {
        throw new Error(`could not create the drawing: ${response.status}`);
    }
    const { id } = (await response.json()) as { id: string };
    return id;
}

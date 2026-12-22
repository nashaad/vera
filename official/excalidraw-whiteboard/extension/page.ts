interface PageContext {
    readonly api: string;
    readonly page: string;
}

interface BoardRow {
    readonly id: string;
    readonly title: string;
    readonly rev: number;
}

interface BoardOptions {
    api: string;
    boardId: string;
    author: string;
    onReady: (handle: unknown) => void;
}

interface BoardModule {
    mountBoard(root: HTMLElement, options: BoardOptions): () => void;
}

const NEW_TITLE = "Untitled drawing";
const LIST_LIMIT = 200;

export function mount(root: HTMLElement, context: PageContext): () => void {
    fillHeight(heightChain(root));
    root.style.fontFamily = "var(--vera-font-ui)";
    const boardId = new URL(location.href).searchParams.get("board");
    return boardId ? openDrawing(root, context.api, boardId) : showList(root, context.api);
}

function openDrawing(root: HTMLElement, api: string, boardId: string): () => void {
    let disposed = false;
    let unmount: (() => void) | undefined;
    void (import(`${api}bundle`) as Promise<BoardModule>)
        .then((module) => {
            if (!disposed) {
                unmount = module.mountBoard(root, boardOptions(api.replace(/\/$/, ""), boardId));
            }
        })
        .catch(() => {
            if (!disposed) {
                root.textContent = "This drawing could not be loaded.";
            }
        });
    return () => {
        disposed = true;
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

export function boardOptions(api: string, boardId: string): BoardOptions {
    return {
        api,
        boardId,
        author: "person",
        onReady: (handle) => {
            Object.assign(window, { board: handle });
        },
    };
}

function showList(root: HTMLElement, api: string): () => void {
    let disposed = false;
    const toolbar = document.createElement("div");
    toolbar.style.padding = "12px 16px";
    const message = document.createElement("p");
    message.style.cssText = "margin: 8px 0 0; color: var(--vera-text);";
    message.setAttribute("role", "status");
    const newButton = document.createElement("button");
    newButton.textContent = "New drawing";
    newButton.addEventListener("click", () => {
        message.textContent = "";
        createDrawing(api).catch(() => {
            message.textContent = "The drawing could not be created. Try again.";
        });
    });
    toolbar.append(newButton, message);
    const list = document.createElement("ul");
    list.style.cssText = "list-style: none; margin: 0; padding: 0 16px; color: var(--vera-text);";
    root.append(toolbar, list);
    loadRows(api)
        .then((rows) => {
            if (!disposed) {
                renderRows(list, rows);
            }
        })
        .catch(() => {
            if (!disposed) {
                message.textContent = "The drawings could not be listed. Reload the page to try again.";
            }
        });
    return () => {
        disposed = true;
        root.replaceChildren();
    };
}

async function loadRows(api: string): Promise<BoardRow[]> {
    const response = await fetch(`${api}boards`);
    const rows = (await response.json()) as BoardRow[];
    return rows.slice().reverse();
}

function renderRows(list: HTMLElement, rows: BoardRow[]): void {
    if (rows.length === 0) {
        const empty = document.createElement("li");
        empty.textContent = "No drawings yet.";
        list.append(empty);
        return;
    }
    const shown = rows.slice(0, LIST_LIMIT);
    for (const row of shown) {
        const item = document.createElement("li");
        item.style.padding = "6px 0";
        const link = document.createElement("a");
        link.href = `?board=${encodeURIComponent(row.id)}`;
        link.textContent = row.title;
        link.style.color = "var(--vera-link)";
        item.append(link);
        list.append(item);
    }
    if (rows.length > shown.length) {
        const more = document.createElement("li");
        more.style.padding = "6px 0";
        more.textContent = `${rows.length - shown.length} more drawings not shown.`;
        list.append(more);
    }
}

async function createDrawing(api: string): Promise<void> {
    const response = await fetch(`${api}boards`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: NEW_TITLE }),
    });
    if (!response.ok) {
        throw new Error(`could not create the drawing: ${response.status}`);
    }
    const { id } = (await response.json()) as { id: string };
    const url = new URL(location.href);
    url.searchParams.set("board", id);
    location.assign(url.href);
}

import { EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { Facet, type EditorState, type Extension } from "@codemirror/state";
import { ensureSyntaxTree } from "@codemirror/language";
import type { InsertItem } from "./insert-items";
import type { MenuSettings, ShownMenu } from "./insert-menu-popup";

export { arcInsertItems, markdownTable } from "./insert-items";
export type { InsertItem, MarkdownTable, TableInsertItem, TextInsertItem } from "./insert-items";

export interface InsertMenuOptions {
    items: InsertItem[];
    // Shows a + on the empty line that holds the cursor. Default true.
    plus?: boolean;
    // Typing "/" at the start of an empty line opens the menu and the text after it filters. Default false.
    slash?: boolean;
    // Shows one tab per group above the list. Default false.
    groupTabs?: boolean;
}

export interface OpenOptions {
    // On a non-empty line, insert the choice on a new line under it instead of replacing the line.
    below?: boolean;
}

interface MenuConfig extends MenuSettings {
    plus: boolean;
    slash: boolean;
}

const menuConfig = Facet.define<MenuConfig, MenuConfig>({
    combine: (values) => values[0] ?? { items: [], groupTabs: false, plus: false, slash: false },
});

const SLASH_LINE = /^\/[^/\s]*$/;

const PLUS_SIZE = 18;
const PLUS_GAP = 2;

class InsertMenuPlugin {
    private plus: HTMLButtonElement | null = null;
    private open: ShownMenu | null = null;
    private openedBySlash = false;
    private opening = 0;
    // Start of the line whose "/" menu was closed with Escape.
    private dismissedLineStart: number | null = null;

    constructor(private view: EditorView) {
        if (view.state.facet(menuConfig).plus) this.plus = this.createPlus();
        this.showPlusOnEmptyLine();
    }

    private createPlus() {
        const plus = document.createElement("button");
        plus.type = "button";
        plus.className = "md-insert-plus";
        plus.hidden = true;
        plus.title = "Insert";
        plus.setAttribute("aria-label", "Insert");
        plus.addEventListener("mousedown", (event) => event.preventDefault());
        plus.addEventListener("click", () => this.openAt(this.view.state.selection.main.head, {}));
        // Inside the scroller, so it moves with the text when the editor scrolls.
        this.view.scrollDOM.append(plus);
        return plus;
    }

    update(update: ViewUpdate) {
        this.showPlusOnEmptyLine();
        // Typing while a + menu is open means the user moved on.
        if (update.docChanged && this.open && !this.openedBySlash) this.closeOpenMenu();
        // A click outside the editor's frame never reaches the menu's outside-click check, but it does take the focus.
        const lostFocus = update.focusChanged && !this.view.hasFocus;
        if (lostFocus && this.open && !this.openedBySlash) this.closeOpenMenu();
        if (update.docChanged || update.selectionSet || update.focusChanged) this.followSlashLine(update.docChanged);
    }

    destroy() {
        this.opening++;
        this.open?.close();
        this.plus?.remove();
    }

    // The menu code is fetched the first time any menu opens.
    async openAt(position: number, options: OpenOptions) {
        const config = this.view.state.facet(menuConfig);
        if (this.view.state.readOnly || config.items.length === 0) return;
        const attempt = this.startOpening();
        const { showInsertMenu } = await import("./insert-menu-popup");
        if (attempt !== this.opening) return;
        const mode = { below: options.below ?? false, slash: false, query: "" };
        this.open = showInsertMenu(this.view, position, config, mode, () => {
            this.open = null;
        });
        this.openedBySlash = false;
    }

    private startOpening() {
        this.open?.close();
        this.open = null;
        return ++this.opening;
    }

    // The "/" menu follows the line: it opens when typing makes the line match, filters as the text changes and closes when the line stops matching.
    // Moving the caret onto a "/..." line never opens it.
    private followSlashLine(typed: boolean) {
        if (!this.view.state.facet(menuConfig).slash) return;
        const query = this.slashQuery();
        if (query === null) {
            if (this.openedBySlash) this.closeOpenMenu();
            return;
        }
        if (this.open && !this.openedBySlash) return;
        if (!this.open) {
            if (typed) void this.openSlashMenu();
            return;
        }
        if (!this.open.filter(query)) this.closeOpenMenu();
    }

    private closeOpenMenu() {
        this.opening++;
        this.open?.close();
    }

    private async openSlashMenu() {
        const config = this.view.state.facet(menuConfig);
        const attempt = this.startOpening();
        const { showInsertMenu } = await import("./insert-menu-popup");
        const query = this.slashQuery();
        if (attempt !== this.opening || query === null) return;
        const mode = { below: false, slash: true, query };
        const shown = showInsertMenu(this.view, this.view.state.selection.main.head, config, mode, (escaped) => {
            this.open = null;
            if (escaped) this.dismissedLineStart = this.currentLine().from;
        });
        if (!shown.filter(query)) return shown.close();
        this.open = shown;
        this.openedBySlash = true;
    }

    // The text after "/" when the caret ends a "/..." line that is not dismissed; otherwise null.
    private slashQuery(): string | null {
        const state = this.view.state;
        const caret = state.selection.main;
        const line = this.currentLine();
        this.forgetDismissalAwayFrom(line);
        const dismissed = this.dismissedLineStart === line.from;
        const matches = caret.empty && caret.head === line.to && SLASH_LINE.test(line.text);
        if (!matches || !this.view.hasFocus || state.readOnly || dismissed || inCodeBlock(state, line.from)) return null;
        return line.text.slice(1);
    }

    // An Escape holds while the caret stays on a line that starts with "/".
    private forgetDismissalAwayFrom(line: { from: number; text: string }) {
        if (this.dismissedLineStart === null) return;
        if (this.dismissedLineStart !== line.from || !line.text.startsWith("/")) this.dismissedLineStart = null;
    }

    private currentLine() {
        return this.view.state.doc.lineAt(this.view.state.selection.main.head);
    }

    private showPlusOnEmptyLine() {
        const state = this.view.state;
        const selection = state.selection.main;
        const onEmptyLine = selection.empty && state.doc.lineAt(selection.head).length === 0;
        const config = state.facet(menuConfig);
        const shown = onEmptyLine && this.view.hasFocus && !state.readOnly && config.items.length > 0;
        if (!this.plus) return;
        const plus = this.plus;
        plus.hidden = !shown;
        if (!shown) return;
        this.view.requestMeasure({
            key: this,
            read: (view) => ({
                caret: view.coordsAtPos(selection.head),
                scroller: view.scrollDOM.getBoundingClientRect(),
                scrolled: { top: view.scrollDOM.scrollTop, left: view.scrollDOM.scrollLeft },
            }),
            write: ({ caret, scroller, scrolled }) => {
                if (!caret) return;
                const middle = (caret.top + caret.bottom) / 2 - scroller.top + scrolled.top;
                plus.style.top = `${middle - PLUS_SIZE / 2}px`;
                plus.style.left = `${caret.left - scroller.left + scrolled.left - PLUS_SIZE - PLUS_GAP}px`;
            },
        });
    }
}

// True when the position is inside a fenced or indented code block, where "/" is literal text.
function inCodeBlock(state: EditorState, position: number) {
    const tree = ensureSyntaxTree(state, position + 1, 50);
    for (let node = tree?.resolveInner(position, 1) ?? null; node; node = node.parent) {
        if (node.name === "FencedCode" || node.name === "CodeBlock") return true;
    }
    return false;
}

const plugin = ViewPlugin.fromClass(InsertMenuPlugin);

// Opens the insert menu at a document position. The empty line there is replaced by the choice.
export function openInsertMenu(view: EditorView, position: number, options: OpenOptions = {}): Promise<void> {
    return view.plugin(plugin)?.openAt(position, options) ?? Promise.resolve();
}

export function insertMenu(options: InsertMenuOptions): Extension {
    const config = {
        items: options.items,
        plus: options.plus ?? true,
        slash: options.slash ?? false,
        groupTabs: options.groupTabs ?? false,
    };
    return [menuConfig.of(config), plugin];
}

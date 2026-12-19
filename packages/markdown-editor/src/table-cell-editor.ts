import {undo, redo, isolateHistory} from "@codemirror/commands";
import {emphasisEdit,hasFormattingText} from "./inline-format";
import {openTableToolbar, type TableToolbar} from "./table-toolbar";
import {EditorView} from "@codemirror/view";

const openEditors = new WeakMap<EditorView, () => void>();

export const closeCellEditorOnReadOnly = EditorView.updateListener.of(update => {
    if (update.state.readOnly && !update.startState.readOnly) openEditors.get(update.view)?.();
});

export function editTableCell(view: EditorView, cell: HTMLTableCellElement, start: number, initial: string) {
    if (view.state.readOnly) return;
    openEditors.get(view)?.();
    const wrapper = cell.closest<HTMLElement>(".notes-table")!;
    const tableStart = wrapper.dataset.from;
    const row = (cell.parentElement as HTMLTableRowElement).rowIndex;
    const column = cell.cellIndex;
    const input = document.createElement("input");
    input.className="notes-cell-input";
    input.setAttribute("aria-label", "Edit table cell");
    const style = getComputedStyle(cell);
    const rect = cell.getBoundingClientRect();
    Object.assign(input.style, {
        position: "fixed", zIndex: "4", top: rect.top + "px", left: rect.left + "px",
        height: rect.height + "px", width: rect.width + "px", boxSizing: "border-box",
        background: "var(--paper)", color: "var(--ink)", font: style.font,
        textAlign: style.textAlign, padding: style.padding, border: "0",
        outline: "1px solid var(--line)"
    });
    // The input lives outside the editor, so the colours the host sets on the editor are copied onto it.
    const hostStyle = getComputedStyle(view.dom);
    for (const name of ["--paper", "--ink", "--line"]) {
        const value = hostStyle.getPropertyValue(name);
        if (value) input.style.setProperty(name, value);
    }
    input.value = initial;
    // Inside a modal layer the input must live in that layer, or the layer covers it.
    (wrapper.closest("dialog,[popover],.overlay-sheet") ?? document.body).append(input);
    let previous = initial;
    let firstEdit = true;
    let toolbar: TableToolbar | undefined;
    // A table preview re-renders after every edit, so the cell under the input can move or resize.
    const targetCell = () => {
        const table = view.contentDOM.querySelector<HTMLTableElement>(`.notes-table[data-from="${tableStart}"] table`);
        return table?.rows[row]?.cells[column] ?? null;
    };
    // The rendered text of the edited cell is hidden so only the input's text shows.
    const hideCell = () => {
        const next = targetCell();
        next?.classList.add("notes-cell-editing");
        const nextWrapper = next?.closest<HTMLElement>(".notes-table");
        if (nextWrapper && nextWrapper !== currentWrapper) { currentWrapper = nextWrapper; toolbar?.reposition(nextWrapper); }
    };
    let currentWrapper = wrapper;
    // An input centers its text; the cells keep theirs at the top, so the lower padding takes the rest of the height.
    const alignText = (height: number) => {
        const lineHeight = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.5;
        const top = parseFloat(style.paddingTop);
        input.style.paddingBottom = Math.max(0, height - top - lineHeight) + "px";
    };
    const place = () => view.requestMeasure({
        key: place,
        // A measure queued by the last keystroke can run after close; it must not hide the cell again.
        read: () => {
            if (!input.isConnected) return null;
            hideCell();
            return targetCell()?.getBoundingClientRect() ?? null;
        },
        write: next => {
            if (!next || !input.isConnected) return;
            Object.assign(input.style, {
                top: next.top + "px", left: next.left + "px", height: next.height + "px", width: next.width + "px",
            });
            alignText(next.height);
        },
    });
    // Text longer than the input scrolls the input itself; only the page moving closes the editor.
    const onScroll = (event: Event) => { if (event.target !== input) close(); };
    const close = () => {
        if (openEditors.get(view) === close) openEditors.delete(view);
        input.onblur = null;
        input.remove();
        toolbar?.remove();
        for (const hidden of view.contentDOM.querySelectorAll(".notes-cell-editing")) hidden.classList.remove("notes-cell-editing");
        window.removeEventListener("resize", close);
        window.removeEventListener("scroll", onScroll, true);
    };
    input.onblur = close;
    input.oninput = () => {
        if (view.state.readOnly || view.state.sliceDoc(start, start + previous.length) !== previous) { close(); return; }
        const text = input.value.replace(/(?<!\\)\|/g, "\\|");
        let prefix=0, suffix=0;
        while(prefix<previous.length && prefix<text.length && previous[prefix]===text[prefix]) prefix++;
        while(suffix<previous.length-prefix && suffix<text.length-prefix && previous[previous.length-1-suffix]===text[text.length-1-suffix]) suffix++;
        view.dispatch({changes:{from:start+prefix,to:start+previous.length-suffix,insert:text.slice(prefix,text.length-suffix)},annotations:firstEdit?isolateHistory.of("before"):[],userEvent:"input.type"});
        firstEdit=false;
        previous = text;
        place();
    };
    input.onkeydown = event => {
        const key=event.key.toLowerCase();
        if ((event.metaKey || event.ctrlKey) && key==="z" && !event.altKey) {
            event.preventDefault();
            const before=view.state.doc;
            if (!(event.shiftKey ? redo : undo)(view)) return;
            const after=view.state.doc;
            const end=start+previous.length+after.length-before.length;
            if(end<start || before.sliceString(0,start)!==after.sliceString(0,start) ||
                before.sliceString(start+previous.length)!==after.sliceString(end)) { close(); return; }
            previous=after.sliceString(start,end);
            input.value=previous;
            place();
            input.focus({preventScroll:true});
            return;
        }
        if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && (key==="b" || key==="i")) {
            const from=input.selectionStart, to=input.selectionEnd;
            if (from===null || to===null || from===to) return;
            event.preventDefault();
            if(!hasFormattingText(input.value.slice(from,to))) return;
            const edit=emphasisEdit(input.value,from,to,key==="b"?"**":"*");
            input.setRangeText(edit.insert,edit.from,edit.to);
            input.setSelectionRange(edit.anchor,edit.head);
            input.dispatchEvent(new Event("input"));
            return;
        }
        const table = view.contentDOM.querySelector<HTMLTableElement>(`.notes-table[data-from="${tableStart}"] table`);
        const rows = table?.rows;
        const collapsed = input.selectionStart === input.selectionEnd;
        const left = collapsed && event.key === "ArrowLeft" && input.selectionStart === 0;
        const right = collapsed && event.key === "ArrowRight" && input.selectionEnd === input.value.length;
        const vertical = event.key === "ArrowUp" || event.key === "ArrowDown";
        if (rows && (vertical || left || right) && !event.shiftKey && !event.metaKey && !event.altKey && !event.ctrlKey) {
            const nextRow = row + (vertical ? (event.key === "ArrowUp" ? -1 : 1) : 0);
            const next = rows[nextRow]?.cells[column + (left ? -1 : right ? 1 : 0)];
            if (next) {
                event.preventDefault();
                close();
                next.dispatchEvent(new Event("edit-cell"));
                return;
            }
            if (vertical) {
                event.preventDefault();
                const edge = table.closest<HTMLElement>(".notes-table")!.dataset;
                const pos = nextRow < 0 ? Math.max(0, Number(edge.from)-1) : Math.min(view.state.doc.length, Number(edge.to)+1);
                close();
                view.dispatch({selection:{anchor:pos}});
                view.focus();
                return;
            }
        }
        if (event.key === "Escape" || event.key === "Enter") {
            event.preventDefault();
            close();
            view.focus();
        }
    };
    window.addEventListener("resize", close);
    window.addEventListener("scroll", onScroll, true);
    openEditors.set(view, close);
    toolbar = openTableToolbar(view, wrapper, { row, column }, close);
    cell.classList.add("notes-cell-editing");
    place();
    input.focus({preventScroll:true});
}

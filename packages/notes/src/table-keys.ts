export type TableEdge = "start" | "end" | "same";

export interface TableNavigation {
    row: number;
    column: number;
    rows: number;
    columns: number;
    move: (row: number, column: number, edge: TableEdge) => void;
    addRow: () => void;
    leave: (direction: "before" | "after") => void;
    history: (redo: boolean) => void;
    focusToolbar: () => void;
}

export function handleTableKey(event: KeyboardEvent, input: HTMLInputElement, navigation: TableNavigation): void {
    if (event.isComposing) return;
    const { row, column, rows, columns } = navigation;
    const shortcut = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    if (event.altKey && !shortcut && !event.shiftKey && key === "f10") {
        event.preventDefault();
        navigation.focusToolbar();
        return;
    }
    if (shortcut && !event.altKey && key === "z") {
        event.preventDefault();
        navigation.history(event.shiftKey);
        return;
    }
    if (shortcut && !event.altKey && !event.shiftKey && key === "a") {
        event.preventDefault();
        input.select();
        return;
    }
    if (shortcut || event.altKey) return;
    if (event.key === "Tab") {
        event.preventDefault();
        if (event.shiftKey) {
            if (column > 0) navigation.move(row, column - 1, "end");
            else if (row > 0) navigation.move(row - 1, columns - 1, "end");
            else navigation.leave("before");
        } else if (column + 1 < columns) navigation.move(row, column + 1, "start");
        else if (row + 1 < rows) navigation.move(row + 1, 0, "start");
        else navigation.addRow();
        return;
    }
    if (event.key === "Enter") {
        event.preventDefault();
        if (row + 1 < rows) navigation.move(row + 1, column, "same");
        else navigation.leave("after");
        return;
    }
    if (event.key === "Escape") {
        event.preventDefault();
        navigation.leave("after");
        return;
    }
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
        event.preventDefault();
        const next = row + (event.key === "ArrowUp" ? -1 : 1);
        if (next < 0) navigation.leave("before");
        else if (next >= rows) navigation.leave("after");
        else navigation.move(next, column, "same");
        return;
    }
    if (event.shiftKey || input.selectionStart !== input.selectionEnd) return;
    if (event.key === "ArrowLeft" && input.selectionStart === 0) {
        event.preventDefault();
        if (column > 0) navigation.move(row, column - 1, "end");
        else if (row > 0) navigation.move(row - 1, columns - 1, "end");
        else navigation.leave("before");
    } else if (event.key === "ArrowRight" && input.selectionEnd === input.value.length) {
        event.preventDefault();
        if (column + 1 < columns) navigation.move(row, column + 1, "start");
        else if (row + 1 < rows) navigation.move(row + 1, 0, "start");
        else navigation.leave("after");
    }
}

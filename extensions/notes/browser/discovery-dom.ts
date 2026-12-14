export function button(label: string, run: (event: MouseEvent) => void, className?: string): HTMLButtonElement {
    const element = document.createElement("button");
    element.type = "button";
    element.textContent = label;
    if (className !== undefined) element.className = className;
    element.addEventListener("click", run);
    return element;
}

export function select<T extends string>(label: string, options: readonly (readonly [T, string])[]): HTMLSelectElement {
    const element = document.createElement("select");
    element.setAttribute("aria-label", label);
    for (const [value, text] of options) element.add(Object.assign(document.createElement("option"), { value, textContent: text }));
    return element;
}

export function text(tag: string, content: string, className?: string): HTMLElement {
    const element = document.createElement(tag);
    element.textContent = content;
    if (className !== undefined) element.className = className;
    return element;
}

export function marked(parent: HTMLElement, snippet: string): void {
    for (const part of snippet.split(/(⟦[^⟧]*⟧)/g)) {
        if (part.startsWith("⟦")) parent.append(text("mark", part.slice(1, -1)));
        else if (part) parent.append(part);
    }
}

export function message(error: unknown): string {
    return error instanceof Error && error.message ? error.message : "Please try again.";
}

// Resolves true only when the action button is pressed.
export function askConfirm(host: HTMLElement, question: string, detail: string, action: string): Promise<boolean> {
    const dialog = document.createElement("dialog");
    dialog.className = "notes-name-dialog";
    dialog.setAttribute("aria-label", question);
    const footer = document.createElement("footer");
    const confirm = button(action, () => dialog.close("yes"), "notes-button notes-button-primary");
    footer.append(button("Cancel", () => dialog.close(), "notes-button"), confirm);
    dialog.append(text("p", question), text("p", detail), footer);
    host.append(dialog);
    dialog.showModal();
    confirm.focus();
    return new Promise(resolve => {
        dialog.addEventListener("close", () => {
            dialog.remove();
            resolve(dialog.returnValue === "yes");
        });
    });
}

// Resolves to the trimmed name, or null when cancelled or left empty.
export function askName(host: HTMLElement, label: string, initial = ""): Promise<string | null> {
    const dialog = document.createElement("dialog");
    dialog.className = "notes-name-dialog";
    dialog.setAttribute("aria-label", label);
    const form = document.createElement("form");
    const name = document.createElement("label");
    name.textContent = label;
    const input = document.createElement("input");
    input.required = true;
    input.maxLength = 240;
    input.value = initial;
    name.append(input);
    const save = document.createElement("button");
    save.textContent = "Save";
    save.className = "notes-button notes-button-primary";
    const footer = document.createElement("footer");
    footer.append(button("Cancel", () => dialog.close(), "notes-button"), save);
    form.append(name, footer);
    form.addEventListener("submit", event => {
        event.preventDefault();
        dialog.close("save");
    });
    dialog.append(form);
    host.append(dialog);
    dialog.showModal();
    input.focus();
    input.select();
    return new Promise(resolve => {
        dialog.addEventListener("close", () => {
            dialog.remove();
            const value = input.value.trim();
            resolve(dialog.returnValue === "save" && value ? value : null);
        });
    });
}

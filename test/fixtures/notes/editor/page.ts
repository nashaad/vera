interface EditorContext {
    readonly api: string;
}

export function mount(root: HTMLElement, context: EditorContext): void {
    const location = root.ownerDocument.defaultView?.location;
    const id = location ? new URL(location.href).searchParams.get("note") : null;
    if (id === null || !/^note_[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(id)) {
        root.textContent = "Invalid note ID";
        return;
    }
    const request = async (name: string, body: object): Promise<unknown> => {
        const response = await fetch(`${context.api}${name}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
        });
        if (!response.ok) throw new Error("Editor request failed");
        return response.json();
    };
    const status = root.ownerDocument.createElement("p");
    status.textContent = "Loading";
    root.replaceChildren(status);
    void request("read", { id }).then((value) => {
        const note = value as { text: string; rev: number };
        let baseRev = note.rev;
        const input = root.ownerDocument.createElement("textarea");
        input.value = note.text;
        const save = root.ownerDocument.createElement("button");
        save.textContent = "Save";
        save.addEventListener("click", () => {
            status.textContent = "Saving";
            void request("save", { id, base_rev: baseRev, text: input.value }).then((result) => {
                baseRev = (result as { rev: number }).rev;
                status.textContent = "Saved";
            }).catch(() => { status.textContent = "Editor request failed"; });
        });
        status.textContent = "Ready";
        root.replaceChildren(input, save, status);
    }).catch(() => { status.textContent = "Editor request failed"; });
}

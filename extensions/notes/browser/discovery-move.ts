import type { NotesApi } from "./api.ts";
import { PAGE_SIZE, ROOT_TITLE, type Entry, type EntryKind, type FolderStep } from "./discovery-types.ts";

export interface MoveSubject {
    readonly id: string;
    readonly title: string;
    readonly kind: EntryKind;
    readonly parent: string;
}

export interface MoveRequest {
    readonly api: NotesApi;
    readonly host: HTMLElement;
    readonly subject: MoveSubject;
    readonly others?: readonly MoveSubject[];
    moved(destination: string): void;
    closed(): void;
}

export interface LibraryCall {
    readonly action: string;
    readonly options: object;
}

export function moveRequest(subject: MoveSubject, destination: string, from: string): LibraryCall {
    return subject.kind === "folder"
        ? { action: "moveFolder", options: { folder: subject.id, parent: destination || null, from } }
        : { action: "moveNote", options: { id: subject.id, folder: destination, from } };
}

export function pickMove(request: MoveRequest): void {
    const { api, subject } = request;
    const subjects = [subject, ...request.others ?? []];
    const doc = request.host.ownerDocument;
    const dialog = doc.createElement("dialog");
    dialog.className = "notes-move-dialog";
    const heading = doc.createElement("h3");
    heading.id = `notes-move-${subject.id}`;
    heading.textContent = subjects.length > 1 ? `Move ${subjects.length} items` : `Move ${subject.title}`;
    dialog.setAttribute("aria-labelledby", heading.id);
    let destination = subject.parent;
    let offset = 0;
    let generation = 0;
    const button = (label: string, run: () => void): HTMLButtonElement => {
        const element = doc.createElement("button");
        element.type = "button";
        element.textContent = label;
        element.addEventListener("click", run);
        return element;
    };
    const go = (folder: string, page = 0): void => {
        destination = folder;
        offset = page;
        void paint();
    };
    const paint = async (): Promise<void> => {
        const current = ++generation;
        const [steps, children] = await Promise.all([
            destination ? api.library<FolderStep[]>("path", { folder: destination }) : Promise.resolve([]),
            api.library<Entry[]>("folders", { folder: destination, offset }),
        ]);
        if (current !== generation || !dialog.open) return;
        const titles = [ROOT_TITLE, ...steps.map(step => step.title)];
        const where = doc.createElement("p");
        where.className = "notes-dialog-text";
        where.textContent = `Destination: ${titles.join(" / ")}`;
        const picks = doc.createElement("div");
        picks.className = "notes-dialog-picks";
        if (destination) picks.append(button("↑ Parent", () => go(steps.at(-2)?.id ?? "")));
        for (const child of children.slice(0, PAGE_SIZE)) {
            if (!subjects.some(each => each.id === child.id)) picks.append(button(child.title, () => go(child.id)));
        }
        if (offset) picks.append(button("Previous", () => go(destination, offset - PAGE_SIZE)));
        if (children.length > PAGE_SIZE) picks.append(button("Next", () => go(destination, offset + PAGE_SIZE)));
        const status = doc.createElement("p");
        status.className = "notes-error";
        status.setAttribute("role", "alert");
        status.hidden = true;
        const actions = doc.createElement("div");
        actions.className = "notes-dialog-actions";
        const confirm = button(`Move to ${titles.at(-1)}`, () => {
            confirm.disabled = true;
            const target = destination;
            const move = async (): Promise<void> => {
                for (const each of subjects) {
                    if (subjects.length > 1 && each.parent === target) continue;
                    const call = moveRequest(each, target, each.parent);
                    await api.library(call.action, call.options);
                }
            };
            void move().then(() => {
                dialog.close();
                request.moved(target);
            }, (error: unknown) => {
                confirm.disabled = false;
                status.hidden = false;
                status.textContent = error instanceof Error && error.message ? error.message : "Choose a valid destination or reopen the item.";
            });
        });
        confirm.classList.add("notes-button-primary");
        confirm.disabled = subjects.every(each => each.parent === destination);
        actions.append(button("Cancel", () => dialog.close()), confirm);
        dialog.replaceChildren(heading, where, picks, status, actions);
    };
    dialog.addEventListener("close", () => {
        dialog.remove();
        request.closed();
    });
    dialog.append(heading);
    request.host.append(dialog);
    dialog.showModal();
    void paint().catch((error: unknown) => {
        const status = doc.createElement("p");
        status.className = "notes-error";
        status.setAttribute("role", "alert");
        status.textContent = error instanceof Error && error.message ? error.message : "Please try again.";
        dialog.append(status, button("Cancel", () => dialog.close()));
    });
}

import { useEffect, useRef, useState } from "react";

import type { ArcTaskSummary, TodoStatus } from "../../../../../../packages/arc/src/types.ts";
import { useArcDesktop } from "../ArcDesktop.tsx";
import { ArcDisplay } from "../ArcDisplay.tsx";
import { ArcNewButton, ScreenHeading } from "../ArcHeader.tsx";
import { focusAddField } from "./focus-add-field.ts";
import { ArcPlaceFilter, arcAge } from "../ArcList.tsx";
import { useArcPageVisibility, useOnShownAgain } from "../live-controls.tsx";
import { useArcSources } from "../sources.tsx";
import { ListStatus } from "../task/ListStatus.tsx";
import type { ArcDisplaySettings, ArcTodosPageSource } from "../types.ts";
import { TodoPageController, type TodoPageSnapshot } from "./controller.ts";
import { TodoWhen } from "./TodoWhen.tsx";
import { TodoTitle } from "./TodoTitle.tsx";
import { visibleTodoRows } from "./rows.ts";

interface LiveTodosPageProps {
    readonly source: ArcTodosPageSource;
    readonly display: ArcDisplaySettings;
    readonly onDisplayChange: (value: ArcDisplaySettings) => void;
    readonly now?: number;
}

interface TodoPageView {
    readonly source: ArcTodosPageSource;
    readonly controller: TodoPageController;
    readonly state: TodoPageSnapshot;
}

interface TodoFocusRecovery {
    origin: Element;
    targets: HTMLInputElement[];
    moved: boolean;
}

function newView(source: ArcTodosPageSource): TodoPageView {
    const controller = new TodoPageController(source);
    return { source, controller, state: controller.snapshot() };
}

function useTodoPage(source: ArcTodosPageSource): TodoPageView {
    const [view, setView] = useState(() => newView(source));
    useEffect(() => {
        const next = newView(source);
        const update = () => setView({ ...next, state: next.controller.snapshot() });
        const unsubscribe = next.controller.subscribe(update);
        update();
        void next.controller.start();
        return () => {
            unsubscribe();
            next.controller.dispose();
        };
    }, [source]);
    return view.source === source ? view : newView(source);
}

export function LiveTodosPage({ source, display, onDisplayChange, now = Date.now() }: LiveTodosPageProps) {
    const desktop = useArcDesktop();
    const [place, setPlace] = useState("");
    const [title, setTitle] = useState("");
    const addInput = useRef<HTMLInputElement | null>(null);
    const titleRef = useRef("");
    const pending = useRef(false);
    const adding = useRef(false);
    const recovery = useRef<TodoFocusRecovery | null>(null);
    useEffect(() => {
        const onFocus = (event: FocusEvent) => {
            if (recovery.current && event.target !== recovery.current.origin) recovery.current.moved = true;
        };
        document.addEventListener("focusin", onFocus);
        return () => document.removeEventListener("focusin", onFocus);
    }, []);
    useEffect(() => {
        const pendingFocus = recovery.current;
        if (!pendingFocus || state.refreshing || state.busy.size > 0) return;
        recovery.current = null;
        if (pendingFocus.moved) return;
        const target = pendingFocus.targets.find((item) => item.isConnected && !item.disabled);
        (target ?? addInput.current)?.focus();
    });
    const { controller, state } = useTodoPage(source);
    const availability = useArcSources().availability?.state;
    const previousAvailability = useRef(availability);
    useEffect(() => {
        if (previousAvailability.current !== undefined && previousAvailability.current !== "ready" && availability === "ready") {
            void controller.reconnect();
        }
        previousAvailability.current = availability;
    }, [availability, controller]);
    useOnShownAgain(useArcPageVisibility(), () => void controller.reload());
    const loadedPlaces = [...state.open.items, ...state.done.items].map((row) => row.place);
    const places = [...new Set(place ? [...loadedPlaces, place] : loadedPlaces)].sort((a, b) => a.localeCompare(b));
    const visible = (status: TodoStatus) => visibleTodoRows(
        status === "ready" ? state.open.items : state.done.items,
        status,
        place,
    );
    const updateTitle = (value: string): void => {
        titleRef.current = value;
        setTitle(value);
    };
    const add = async (): Promise<void> => {
        if (controller.snapshot().uncertain || controller.snapshot().refreshing) return;
        if (adding.current) {
            pending.current = true;
            return;
        }
        if (!titleRef.current.trim()) return;
        adding.current = true;
        let next: string | undefined = titleRef.current;
        while (next !== undefined) {
            updateTitle("");
            const succeeded = await controller.add(next);
            if (!succeeded) {
                pending.current = false;
                if (!titleRef.current) updateTitle(next);
                else controller.nameFailedAdd(next);
                break;
            }
            next = pending.current && titleRef.current.trim() ? titleRef.current : undefined;
            pending.current = false;
        }
        adding.current = false;
    };
    const renderRows = (items: readonly ArcTaskSummary[]) => <div className="arc-items">
        {items.map((row) => <div className="arc-todo-row" data-arc-todo={row.id} key={row.id}>
            <input
                type="checkbox"
                aria-label={`Complete ${row.title}`}
                checked={row.status === "done"}
                disabled={state.busy.has(row.id)}
                onChange={(event) => {
                    const origin = event.currentTarget;
                    if (document.activeElement === origin) {
                        const inputs = Array.from(origin.closest(".arc-items")?.querySelectorAll<HTMLInputElement>('input[type="checkbox"]') ?? []);
                        const index = inputs.indexOf(origin);
                        recovery.current = { origin, targets: [origin, ...inputs.slice(index + 1), ...inputs.slice(0, index).reverse()], moved: false };
                    }
                    void controller.toggle(row, event.target.checked);
                }}
            />
            {desktop ? <TodoTitle title={row.title} done={row.status === "done"} busy={state.busy.has(row.id)}
                save={(title) => controller.update(row, { title })} /> : <span className="arc-task-title">{row.title}</span>}
            {display.properties.includes("priority") && row.priority > 0 ? <span className="badge">P{row.priority}</span> : null}
            {display.properties.includes("place") ? <span className="arc-meta">{row.place}</span> : null}
            {display.properties.includes("age") ? <span className="arc-meta">{arcAge(Date.parse(row.createdAt), now)}</span> : null}
            {desktop && row.status !== "done" && <TodoWhen title={row.title} dueAt={row.dueAt} busy={state.busy.has(row.id)}
                save={(dueAt) => controller.update(row, { dueAt })} />}
        </div>)}
    </div>;
    return <div className="arc-page-scroll">
        <main className={desktop ? "arc-page arc-todos-workspace" : "arc-page"}>
            <ScreenHeading
                title="Todos"
                controls={desktop ? <ArcPlaceFilter places={places} value={place} onChange={setPlace} /> : <ArcDisplay
                    page="todos"
                    value={display}
                    onChange={onDisplayChange}
                    queryUnavailableReason="Grouping and ordering are not available."
                />}
                action={<ArcNewButton label="New todo" onClick={() => focusAddField(addInput.current)} />} />
            {!desktop && <div className="arc-toolbar">
                <ArcPlaceFilter places={places} value={place} onChange={setPlace} />
            </div>}
            <form className={desktop ? "search-field arc-quick-add" : "arc-quick-add"} onSubmit={(event) => {
                event.preventDefault();
                addInput.current?.focus();
                void add();
            }}>
                <span aria-hidden="true">+</span>
                <input
                    ref={addInput}
                    aria-label="Add a todo"
                    maxLength={500}
                    placeholder="Add a todo"
                    value={title}
                    onChange={(event) => {
                        updateTitle(event.target.value);
                        controller.clearAddError();
                    }}
                />
                <span>Enter</span>
            </form>
            {state.error ? <p className="arc-meta" role="alert">{state.error}</p> : null}
            {state.uncertain ? <button type="button" className="ghost-btn" disabled={state.refreshing} onClick={(event) => {
                if (document.activeElement === event.currentTarget) recovery.current = { origin: event.currentTarget, targets: [], moved: false };
                void controller.refreshAfterUnknown();
            }}>
                {state.refreshing ? "Refreshing..." : "Refresh todos"}
            </button> : null}
            {state.feedback ? <p className="arc-meta" role="status">{state.feedback}</p> : null}
            <div className="arc-groups" data-layout={desktop ? "list" : display.layout}>
                <section className="arc-group" aria-label="Open todos">
                    {renderRows(visible("ready"))}
                    <ListStatus
                        label="Open todos"
                        empty={place ? "No loaded todos match this place." : "No open todos."}
                        list={controller.open}
                        state={{ ...state.open, items: visible("ready") }}
                    />
                </section>
                <details
                    className="arc-group"
                    open={state.doneOpen}
                    onToggle={(event) => controller.setDoneOpen(event.currentTarget.open)}
                >
                    <summary className={desktop ? "arc-group-summary" : undefined}>Done</summary>
                    {state.doneOpen ? <>
                        {renderRows(visible("done"))}
                        <ListStatus
                            label="Done todos"
                            empty={place ? "No loaded todos match this place." : "No done todos."}
                            list={controller.done}
                            state={{ ...state.done, items: visible("done") }}
                        />
                    </> : null}
                </details>
            </div>
        </main>
    </div>;
}

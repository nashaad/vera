import { useEffect, useState } from "react";

import type { Page } from "../../../../../../packages/arc/src/types.ts";
import { ARC_TASK_LIST_MAX_ITEMS, ARC_TASK_LIST_PAGE_SIZE } from "../../../state/frameBudget.ts";
import { TaskPageList } from "./paged-list.ts";
import type { TaskPageListSnapshot } from "./paged-list.ts";

interface TaskPageListView<T> {
    state: TaskPageListSnapshot<T>;
    list: TaskPageList<T>;
    fetchPage: (cursor: string | null, limit: number) => Promise<Page<T>>;
    keyOf: (item: T) => string | number;
    enabled: boolean;
}

function createList<T>(
    fetchPage: (cursor: string | null, limit: number) => Promise<Page<T>>,
    keyOf: (item: T) => string | number,
): TaskPageList<T> {
    return new TaskPageList(fetchPage, ARC_TASK_LIST_PAGE_SIZE, ARC_TASK_LIST_MAX_ITEMS, keyOf);
}

export function useTaskPageList<T>(
    fetchPage: (cursor: string | null, limit: number) => Promise<Page<T>>,
    enabled: boolean,
    keyOf: (item: T) => string | number,
): TaskPageListView<T> {
    const [view, setView] = useState<TaskPageListView<T>>(() => {
        const list = createList(fetchPage, keyOf);
        return { list, state: list.snapshot(), fetchPage, keyOf, enabled };
    });

    useEffect(() => {
        const list = createList(fetchPage, keyOf);
        const update = () => setView({ list, state: list.snapshot(), fetchPage, keyOf, enabled });
        const unsubscribe = list.subscribe(update);
        update();
        if (enabled) void list.load();
        return () => {
            unsubscribe();
            list.dispose();
        };
    }, [fetchPage, enabled, keyOf]);

    if (view.fetchPage !== fetchPage || view.keyOf !== keyOf || view.enabled !== enabled) {
        const list = createList(fetchPage, keyOf);
        return { list, state: list.snapshot(), fetchPage, keyOf, enabled };
    }
    return view;
}

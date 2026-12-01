import { useEffect, useState, type RefObject } from "react";

import type { ArcSource } from "./arc-source.ts";
import { windowArcRequestBudget } from "./request-budget.ts";

export function useArchiveNotice(
    pageRoot: RefObject<HTMLDivElement | null>,
    heading: RefObject<HTMLHeadingElement | null>,
    archiveLookup: Pick<ArcSource, "getEpic" | "getProject"> | undefined,
): string | null {
    const [archiveNotice, setArchiveNotice] = useState<string | null>(null);
    useEffect(() => {
        const root = pageRoot.current;
        if (!root || !archiveLookup) return;
        let focused: { element: Element; epic: number; project: number } | null = null;
        let generation = 0;
        let mounted = true;
        let pending: AbortController | null = null;
        const stopTracking = () => {
            focused = null;
            observer.disconnect();
        };
        const trackFocus = (target: Element | null) => {
            generation++;
            pending?.abort();
            pending = null;
            let editor = target?.closest?.('[data-arc-epic] form, [data-arc-epic] [role="alertdialog"]');
            const action = target?.getAttribute("data-arc-epic-action");
            if (!editor && (action === "rename" || action === "archive" || action === "complete")) {
                const row = target?.closest("[data-arc-epic]");
                editor = row?.querySelector(action === "rename" ? "form" : '[role="alertdialog"]') ?? null;
            }
            const epic = editor?.closest<HTMLElement>("[data-arc-epic]");
            const project = editor?.closest<HTMLElement>("[data-arc-project]");
            focused = editor && epic && project && root.contains(editor)
                ? { element: editor, epic: Number(epic.dataset.arcEpic), project: Number(project.dataset.arcProject) }
                : null;
            if (focused) {
                setArchiveNotice(null);
                observer.observe(root, { childList: true, subtree: true });
            } else observer.disconnect();
        };
        const onFocus = (event: FocusEvent) => trackFocus(event.target as Element | null);
        const onEpicCompleted = (event: Event) => {
            const detail = (event as CustomEvent<{ name: string; focused: boolean }>).detail;
            setArchiveNotice(`Epic "${detail.name}" was completed.`);
            if (detail.focused) heading.current?.focus();
        };
        const onAction = (event: Event) => {
            const target = event.target as Element | null;
            if (event.type === "click" && target?.matches('[data-arc-epic-action]') && root.ownerDocument.activeElement === target) {
                const epic = target.closest<HTMLElement>("[data-arc-epic]");
                const project = target.closest<HTMLElement>("[data-arc-project]");
                if (epic && project) {
                    setArchiveNotice(null);
                    pending?.abort();
                    pending = null;
                    generation++;
                    focused = { element: epic, epic: Number(epic.dataset.arcEpic), project: Number(project.dataset.arcProject) };
                    observer.observe(root, { childList: true, subtree: true });
                }
            }
            if ((event.type === "submit" && target?.matches('[data-arc-epic] form'))
                || (event.type === "click" && target?.closest('[data-arc-epic] [role="alertdialog"] button, [data-arc-epic] form button[type="button"]'))) {
                stopTracking();
                pending?.abort();
                pending = null;
                generation++;
            }
        };
        const observer = new root.ownerDocument.defaultView!.MutationObserver(() => {
            if (!focused) return;
            if (focused.element.isConnected) {
                const active = root.ownerDocument.activeElement;
                const action = active?.getAttribute("data-arc-epic-action");
                if (focused.element === active?.closest("[data-arc-epic]") && action) {
                    const editor = focused.element.querySelector(action === "rename" ? "form" : '[role="alertdialog"]');
                    if (editor) focused = { ...focused, element: editor };
                }
                return;
            }
            const missing = focused;
            stopTracking();
            const current = ++generation;
            const controller = new AbortController();
            pending = controller;
            void (async () => {
                let lease: Awaited<ReturnType<typeof windowArcRequestBudget.acquire>> | null = null;
                try {
                    lease = await windowArcRequestBudget.acquire(controller.signal);
                    if (!mounted || current !== generation) return;
                    const project = await archiveLookup.getProject(missing.project);
                    if (!mounted || current !== generation) return;
                    const epic = project?.archivedAt ? null : await archiveLookup.getEpic(missing.epic);
                    if (!mounted || current !== generation) return;
                    const message = project?.archivedAt
                        ? `Project "${project.name}" was archived.`
                        : epic?.archivedAt ? `Epic "${epic.name}" was archived.` : null;
                    if (!message) return;
                    setArchiveNotice(message);
                    heading.current?.focus();
                } catch {
                    // A missing row does not establish that it was archived.
                } finally {
                    lease?.release();
                    if (pending === controller) pending = null;
                }
            })();
        });
        document.addEventListener("focusin", onFocus);
        root.addEventListener("arc-epic-completed", onEpicCompleted);
        root.addEventListener("click", onAction);
        root.addEventListener("submit", onAction);
        return () => {
            mounted = false;
            pending?.abort();
            observer.disconnect();
            document.removeEventListener("focusin", onFocus);
            root.removeEventListener("arc-epic-completed", onEpicCompleted);
            root.removeEventListener("click", onAction);
            root.removeEventListener("submit", onAction);
        };
    }, [archiveLookup, pageRoot, heading]);
    return archiveNotice;
}

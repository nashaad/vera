import { useCallback, useLayoutEffect, useRef, type ReactNode } from "react";

import { SessionTitleTools } from "../session/SessionTitleTools.tsx";
import { BackgroundTasks } from "../session/BackgroundTasks.tsx";
import type { DropTarget } from "../workbench/drag.tsx";
import { HeaderToggle } from "./HeaderToggle.tsx";
import { HistoryButtons } from "./HistoryButtons.tsx";

export interface TitleBarProps {
    readonly title: ReactNode;
    // While the sidebar is hidden its toggle, back and forward, and the room for the window controls move here.
    readonly sidebarShown: boolean;
    // Off beside a full page, which has no chat for these to act on.
    readonly showChatControls: boolean;
    readonly dropTarget?: DropTarget;
    readonly onElement?: (element: HTMLElement | null) => void;
    readonly onHeight?: (height: number) => void;
}

// The header of the main area. The sidebar's top row has the same height, so one report serves both.
export function TitleBar({ title, sidebarShown, showChatControls, dropTarget, onElement, onHeight }: TitleBarProps) {
    const ref = useRef<HTMLElement | null>(null);
    const setRef = useCallback((element: HTMLElement | null): void => {
        ref.current = element;
        onElement?.(element);
    }, [onElement]);
    // Density tokens change the bar height with the theme, so keep reporting it.
    useLayoutEffect(() => {
        const element = ref.current;
        if (element === null || onHeight === undefined) return;
        const report = (): void => onHeight(element.getBoundingClientRect().height);
        report();
        const observer = new ResizeObserver(report);
        observer.observe(element);
        return () => observer.disconnect();
    }, [onHeight]);
    return (
        <header ref={setRef} className="titlebar" data-sidebar={sidebarShown ? "shown" : "hidden"}
            data-content-drop-region="center" data-content-drop-active={dropTarget?.active ? "true" : undefined}
            {...dropTarget?.props}>
            {sidebarShown ? null : (
                <span className="titlebar-controls">
                    <HeaderToggle location="sidebar" />
                    <HistoryButtons />
                </span>
            )}
            {title}
            <span className="spacer" />
            {showChatControls ? <>
                <BackgroundTasks />
                <SessionTitleTools />
                <HeaderToggle location="rightPane" lit />
            </> : null}
        </header>
    );
}

import { useEffect, useRef, type RefObject } from "react";

import type { DesktopBridge } from "../protocol/bridge.ts";

const CHANNEL = "vera-pane-save-v1";
const TIMEOUT_MS = 120_000;
const SAVE_ERROR = "This file could not be saved.";

type Identity = Awaited<ReturnType<DesktopBridge["verifyPageServerFrame"]>>;

function sameFrame(a: Identity, b: Identity): boolean {
    return a !== undefined && b !== undefined && a.identity === b.identity
        && a.generation === b.generation && a.documentGeneration === b.documentGeneration;
}

interface Save {
    readonly id: string;
    timer?: ReturnType<typeof setTimeout>;
    identity?: Identity;
    ticket?: string;
    phase: "begin" | "ready" | "complete";
}

export function usePageServerFileSave(frame: RefObject<HTMLIFrameElement | null>, pageServerUrl: string, path: string, entry: string, name: string, visible: boolean, round: number): { loaded: () => void } {
    const onLoad = useRef<() => void>(() => {});
    useEffect(() => setupPageServerFileSave(frame, pageServerUrl, path, entry, name, visible, onLoad), [frame, pageServerUrl, path, entry, name, visible, round]);
    return { loaded: () => onLoad.current() };
}

export function setupPageServerFileSave(frame: RefObject<HTMLIFrameElement | null>, pageServerUrl: string, path: string, entry: string, name: string, visible: boolean, onLoad: { current: () => void }): (() => void) | undefined {
        const element = frame.current;
        const bridge = window.veraDesktop as DesktopBridge | undefined;
        if (element === null || bridge === undefined || !visible) return;
        const origin = new URL(pageServerUrl).origin;
        let alive = true;
        let pending: Save | undefined;
        const used = new Set<string>();
        const valid = (): boolean => alive && frame.current === element && element.isConnected
            && element.closest("[hidden]") === null && document.visibilityState !== "hidden";
        const post = (id: string, kind: string, error?: string): void => {
            if (valid()) element.contentWindow?.postMessage({ channel: CHANNEL, id, kind, ...(error === undefined ? {} : { error }) }, origin);
        };
        const cancel = (reason?: string): void => {
            const current = pending;
            if (current === undefined) return;
            pending = undefined;
            clearTimeout(current.timer);
            if (current.ticket !== undefined) void bridge.cancelPageServerFileSave(current.ticket).catch(() => {});
            if (reason !== undefined) post(current.id, "error", reason);
        };
        const verify = (): Promise<Identity> => bridge.verifyPageServerFrame(name, path).catch(() => undefined);
        const receive = (event: MessageEvent): void => {
            if (!valid() || event.source !== element.contentWindow || event.origin !== origin) return;
            const message = event.data;
            if (typeof message !== "object" || message === null || Array.isArray(message) || message.channel !== CHANNEL
                || typeof message.id !== "string" || !/^[a-f0-9-]{36}$/i.test(message.id)) return;
            if (message.kind === "begin") {
                if (pending !== undefined || used.has(message.id) || used.size >= 1024 || typeof message.name !== "string" || message.name.length === 0 || message.name.length > 255) return;
                used.add(message.id);
                const current: Save = { id: message.id, phase: "begin" };
                pending = current;
                const rect = element.getBoundingClientRect();
                const before = verify();
                const started = bridge.beginPageServerFileSave(name, path, message.name, { x: rect.x, y: rect.y, width: rect.width, height: rect.height }, document.activeElement === element).then(async (ticket) => {
                    if (pending !== current || !valid()) {
                        if (ticket !== undefined) await bridge.cancelPageServerFileSave(ticket).catch(() => {});
                        return undefined;
                    }
                    current.ticket = ticket;
                    if (ticket !== undefined) current.timer = setTimeout(() => cancel("File save timed out."), TIMEOUT_MS);
                    return ticket;
                });
                void Promise.all([before, started]).then(async ([identity, ticket]) => {
                    if (pending !== current) return;
                    if (!valid()) { cancel(); return; }
                    const after = await verify();
                    if (pending !== current) return;
                    if (!valid() || !sameFrame(identity, after)) { cancel("This page changed before the save was ready."); return; }
                    if (ticket === undefined) {
                        pending = undefined;
                        clearTimeout(current.timer);
                        post(current.id, "cancelled");
                        return;
                    }
                    current.identity = after;
                    current.phase = "ready";
                    post(current.id, "ready");
                }).catch(() => { if (pending === current) cancel(SAVE_ERROR); });
                return;
            }
            const current = pending;
            if (current === undefined || current.id !== message.id) return;
            if (message.kind === "cancel") { cancel(); return; }
            if (message.kind !== "prepared" || current.phase !== "ready" || typeof message.url !== "string" || current.ticket === undefined) return;
            current.phase = "complete";
            void (async () => {
                const url = new URL(message.url);
                const page = new URL(entry, pageServerUrl);
                if (url.origin !== origin || !url.pathname.startsWith(`${page.pathname.replace(/\/$/, "")}/api/`) || url.username || url.password || url.hash) throw new Error("Invalid save URL.");
                if (!valid() || !sameFrame(current.identity, await verify()) || pending !== current) throw new Error("This page changed before the save completed.");
                await bridge.completePageServerFileSave(current.ticket!, url.href);
                if (!valid() || !sameFrame(current.identity, await verify()) || pending !== current) throw new Error("This page changed before the save completed.");
                pending = undefined;
                clearTimeout(current.timer);
                post(current.id, "saved");
            })().catch(() => { if (pending === current) cancel(SAVE_ERROR); });
        };
        const visibility = (): void => { if (!valid()) cancel("This page is no longer visible."); };
        window.addEventListener("message", receive);
        document.addEventListener("visibilitychange", visibility);
        onLoad.current = () => cancel("This page navigated.");
        return () => {
            cancel("This page is no longer visible.");
            alive = false;
            onLoad.current = () => {};
            window.removeEventListener("message", receive);
            document.removeEventListener("visibilitychange", visibility);
        };
}

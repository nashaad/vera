import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

import type { ArcSource } from "./arc-source.ts";
import type { ArcSavedFilterSource } from "./saved-filters.ts";
import type { ArcTodosPageSource } from "./types.ts";

export type ArcAvailability = { state: "pending" } | { state: "ready" } | { state: "unavailable"; reason: string };

export interface ArcSources {
    readonly arc?: ArcSource;
    readonly availability?: ArcAvailability;
    readonly todos?: ArcTodosPageSource;
    readonly savedFilters?: ArcSavedFilterSource;
    readonly storeRecreatedAt?: string;
    readonly dismissStoreNotice?: () => void;
}

const ArcSourcesContext = createContext<ArcSources>({});

export function ArcSourcesProvider({ sources, children }: { readonly sources: ArcSources; readonly children: ReactNode }) {
    const [status, setStatus] = useState<{ source?: ArcSource; value: ArcAvailability }>({ value: { state: "pending" } });
    const [replacement, setReplacement] = useState<string>();
    const [dismissed, setDismissed] = useState<string>();
    useEffect(() => {
        const source = sources.arc;
        if (!source) return;
        let active = true;
        let sequence = 0;
        const check = () => {
            const current = ++sequence;
            setStatus({ source, value: { state: "pending" } });
            void source.status().then((result) => {
                if (active && current === sequence) {
                    setStatus({ source, value: result });
                    const details = result as typeof result & { recreatedAt?: string | null; recreatedThisRun?: boolean };
                    setReplacement(details.recreatedThisRun && details.recreatedAt ? details.recreatedAt : undefined);
                }
            }, (error: unknown) => {
                if (active && current === sequence) {
                    setStatus({ source, value: { state: "unavailable", reason: error instanceof Error ? error.message : String(error) } });
                }
            });
        };
        const unsubscribe = window.veraDesktop?.onEvent?.((event) => {
            if (event.type === "ready") check();
            if (event.type === "disconnected") {
                sequence += 1;
                setStatus({ source, value: { state: "unavailable", reason: event.reason } });
            }
        });
        check();
        return () => {
            active = false;
            sequence += 1;
            unsubscribe?.();
        };
    }, [sources.arc]);
    const value = useMemo(() => {
        if (!sources.arc) return sources;
        const availability: ArcAvailability = status.source === sources.arc ? status.value : { state: "pending" };
        return {
            ...sources,
            availability,
            savedFilters: availability.state === "ready" ? sources.savedFilters : undefined,
            storeRecreatedAt: replacement !== dismissed ? replacement : undefined,
            dismissStoreNotice: () => setDismissed(replacement),
        };
    }, [sources, status, replacement, dismissed]);
    return <ArcSourcesContext.Provider value={value}>{children}</ArcSourcesContext.Provider>;
}

export function useArcSources(): ArcSources {
    return useContext(ArcSourcesContext);
}

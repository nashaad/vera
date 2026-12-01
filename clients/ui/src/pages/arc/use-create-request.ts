import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";

import { ArcCreateRequest, type ArcCreateRequestOptions, type ArcCreateState } from "./create-request.ts";

export interface ArcCreateBinding<Input, Result> {
    readonly options: ArcCreateRequestOptions<Input, Result>;
    readonly source: object;
}

export function bindArcCreateRequest<Input, Result>(
    binding: ArcCreateBinding<Input, Result>,
    current: () => ArcCreateBinding<Input, Result>,
): ArcCreateRequestOptions<Input, Result> {
    return {
        ...binding.options,
        onCreated: (result) => {
            const latest = current();
            if (latest.source === binding.source) {
                latest.options.onCreated(result);
            }
        },
    };
}

export function useArcCreateRequest<Input, Result>(
    options: ArcCreateRequestOptions<Input, Result>,
    source: object,
): { request: ArcCreateRequest<Input, Result>; state: ArcCreateState } {
    const current = useRef({ options, source });
    current.current = { options, source };
    const request = useMemo(() => new ArcCreateRequest<Input, Result>(
        bindArcCreateRequest({ options, source }, () => current.current),
    ), [source, options.kind, options.budget, options.clock]);
    const state = useSyncExternalStore(
        (listener) => request.subscribe(listener),
        () => request.getState(),
        () => request.getState(),
    );
    useEffect(() => {
        request.start();
        return () => request.stop();
    }, [request]);
    return { request, state };
}

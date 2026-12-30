import { useRef, type ReactNode } from "react";

import { useComposerFit } from "./useComposerFit.ts";

// The quiet row under the composer box: where the session runs on the left, its model on the right.
export function ComposerFooter({ children }: { readonly children: ReactNode }) {
    const bar = useRef<HTMLDivElement>(null);
    useComposerFit(bar);
    return <div className="composer-footer" ref={bar}>{children}</div>;
}

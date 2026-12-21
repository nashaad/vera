import type { HomeWritePlace, HomeWrites } from "./use-home-writes.ts";

// Shows a write's result in the place whose button was pressed.
export function WriteNotice({ place, writes }: { readonly place: HomeWritePlace; readonly writes: HomeWrites }) {
    const failure = writes.error?.place === place ? writes.error.message : null;
    const status = writes.status?.place === place ? writes.status.text : null;
    return <>
        {status === null ? null : <p className="arc-home-muted" role="status">{status}</p>}
        {failure === null ? null : <p className="arc-home-error" role="alert">{failure}</p>}
    </>;
}

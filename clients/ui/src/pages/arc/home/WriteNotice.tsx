import type { ArcHomeSection } from "../../../protocol/arcHomeSettings.ts";
import type { HomeWrites } from "./use-home-writes.ts";

// Shows a write's result in the section whose button was pressed.
export function WriteNotice({ section, writes }: { readonly section: ArcHomeSection; readonly writes: HomeWrites }) {
    const failure = writes.error?.section === section ? writes.error.message : null;
    const status = writes.status?.section === section ? writes.status.text : null;
    return <>
        {status === null ? null : <p className="arc-home-muted" role="status">{status}</p>}
        {failure === null ? null : <p className="arc-home-error" role="alert">{failure}</p>}
    </>;
}

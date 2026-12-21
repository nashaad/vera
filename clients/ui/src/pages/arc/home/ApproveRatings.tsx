export interface HighPriorityItem {
    readonly taskId: string;
    readonly title: string;
    readonly priority: number;
}

export function ApproveButtons({ items, disabled, cancel, approve }: {
    readonly items: readonly HighPriorityItem[];
    readonly disabled: boolean;
    cancel(): void;
    approve(): void;
}) {
    return <>
        <button type="button" className="session-button" autoFocus onClick={cancel}>Cancel</button>
        <button type="button" className="session-button session-button-primary" disabled={disabled} onClick={approve}>{approveLabel(items)}</button>
    </>;
}

export function HighPriorityList({ items }: { readonly items: readonly HighPriorityItem[] }) {
    return <ul className="arc-home-dialog-list">
        {items.map((item) => <li key={item.taskId}><b>{`P${item.priority}`}</b>{` · ${item.title}`}</li>)}
    </ul>;
}

function approveLabel(items: readonly HighPriorityItem[]): string {
    const [only] = items;
    return items.length === 1 && only !== undefined ? `Approve P${only.priority}` : "Approve ratings";
}

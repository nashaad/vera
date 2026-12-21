export interface PriorityChipProps {
    readonly priority: number;
    readonly count: number;
    readonly onOpen: () => void;
}

// Opens the filtered list. A priority with no tasks has nothing to open.
export function PriorityChip({ priority, count, onOpen }: PriorityChipProps) {
    const label = <>{`P${priority} `}<b>{count}</b></>;
    if (count === 0) return <span className="arc-home-chip">{label}</span>;
    return <button type="button" className="arc-home-chip" onClick={onOpen}>{label}</button>;
}

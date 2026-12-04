import { ArcPicker } from "./ArcPicker.tsx";

export function RecordStatusPicker<Status extends string>({ value, statuses, disabled, change }: {
    value: Status; statuses: readonly Status[]; disabled: boolean; change: (status: Status) => void;
}) {
    const choices = statuses.map((status) => ({
        value: status,
        label: status === "completed" ? "Done" : status.charAt(0).toUpperCase() + status.slice(1).replaceAll("_", " "),
        status,
    }));
    const label = choices.find((item) => item.value === value)?.label ?? value;
    return <div className="arc-create-field arc-state-control" data-status={value}><span>Status</span>
        <ArcPicker label="Status" display={label}
            icon={<span className="arc-status-badge" aria-hidden="true"><span className="arc-status" />{label}</span>} value={value} choices={choices} disabled={disabled}
            onChange={(next) => { const status = statuses.find((item) => item === next); if (status) change(status); }} />
    </div>;
}

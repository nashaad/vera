import { useArcDesktop } from "./ArcDesktop.tsx";
import { ArcPicker, type ArcPickerProps } from "./ArcPicker.tsx";

export function ArcChoice(props: ArcPickerProps) {
    const desktop = useArcDesktop();
    if (desktop) return <ArcPicker {...props} />;
    return <select
        aria-label={props.label}
        value={props.value}
        disabled={props.disabled}
        title={props.title}
        onChange={(event) => props.onChange(event.target.value)}
    >
        {props.choices.map((choice) => <option key={choice.value} value={choice.value} disabled={choice.disabled} title={choice.title}>
            {choice.label}
        </option>)}
    </select>;
}

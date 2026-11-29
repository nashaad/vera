import { PageIcon, XIcon } from "../components/Icons.tsx";
import type { PaneTextContext } from "./usePaneOffers.ts";

export interface PaneContextChipsProps {
    readonly items: readonly PaneTextContext[];
    readonly onRemove: (id: string) => void;
}

export function PaneContextChips({ items, onRemove }: PaneContextChipsProps) {
    if (items.length === 0) return null;
    return (
        <div className="context-chips attached">
            {items.map((item) => (
                <span className="chip chip-file" key={item.id} title={item.label}>
                    <PageIcon className="chip-icon" />
                    <span className="chip-label">{item.label}</span>
                    <button type="button" className="chip-x" title={`Remove ${item.label}`} aria-label={`Remove ${item.label}`} onClick={() => onRemove(item.id)}>
                        <XIcon className="chip-x-icon" />
                    </button>
                </span>
            ))}
        </div>
    );
}

export interface TaskIdLinksProps {
    readonly ids: readonly string[];
    readonly openTask: (id: string) => void;
}

export function TaskIdLinks({ ids, openTask }: TaskIdLinksProps) {
    return (
        <span className="arc-home-ids">
            {ids.map((id, index) => (
                <button key={`${index}-${id}`} type="button" className="arc-home-id" onClick={() => openTask(id)}>{id}</button>
            ))}
        </span>
    );
}

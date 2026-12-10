export function ThreadResolvedBar({ reopening, onReopen }: {
    readonly reopening: boolean;
    readonly onReopen: () => void;
}) {
    return <div className="thread-resolved-bar" role="status">
        <span>This thread is resolved. Send a message to reopen it.</span>
        <button type="button" className="thread-resolved-reopen" disabled={reopening} onClick={onReopen}>
            Reopen
        </button>
    </div>;
}

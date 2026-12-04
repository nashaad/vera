interface TaskResultFooterProps {
    count: number;
    total?: number;
    paged?: boolean;
}

export function TaskResultFooter({ count, total, paged }: TaskResultFooterProps) {
    const compared = total !== undefined && total > count;
    const noun = (compared ? total : count) === 1 ? "task" : "tasks";
    return <footer className="arc-task-foot">
        <span>{count}{compared && ` of ${total}`} {noun}{paged && " on this page"}</span>
        <span><kbd>F</kbd> Filter</span>
    </footer>;
}

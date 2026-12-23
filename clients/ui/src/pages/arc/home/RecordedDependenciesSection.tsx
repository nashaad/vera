import type { RecordedDependencies } from "../../../../../../packages/arc/src/health/recorded.ts";
import { LargestChains } from "./LargestChains.tsx";
import { OutsideGroup } from "./OutsideGroup.tsx";

export interface RecordedDependenciesSectionProps {
    readonly dependencies: RecordedDependencies;
    readonly openTask: (id: string) => void;
}

export function RecordedDependenciesSection({ dependencies, openTask }: RecordedDependenciesSectionProps) {
    const { chains, outside, tasks } = dependencies;
    if (chains.length === 0 && outside.length === 0) {
        return <p className="arc-home-muted">No open task has two or more tasks waiting behind it.</p>;
    }
    return <div className="arc-home-content">
        <LargestChains chains={chains} tasks={new Map(tasks.map((task) => [task.taskId, task]))} openTask={openTask} />
        <OutsideGroup heading="Waiting on other work" outside={outside} openTask={openTask} />
    </div>;
}

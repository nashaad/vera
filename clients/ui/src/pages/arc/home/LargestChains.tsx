import { useId, useState } from "react";

import type { NamedTask } from "../../../../../../packages/arc/src/health/report-types.ts";
import type { HealthRankedChain } from "../../../../../../packages/arc/src/health/types.ts";
import { ArrowUpIcon, ChevronRightIcon } from "../../../components/Icons.tsx";
import { ShortList } from "./ShortList.tsx";
import { TaskIdLinks } from "./TaskIdLinks.tsx";

export interface LargestChainsProps {
    readonly chains: readonly HealthRankedChain[];
    readonly tasks: ReadonlyMap<string, NamedTask>;
    readonly openTask: (id: string) => void;
}

// Chains come largest first. Each row shows its size, and its steps open on request.
export function LargestChains({ chains, tasks, openTask }: LargestChainsProps) {
    if (chains.length === 0) return null;
    const largest = Math.max(...chains.map((chain) => chain.waiting));
    return (
        <>
            <div className="arc-home-group-row">
                <h3 className="arc-home-group">Largest chains</h3>
                <span className="arc-home-muted">Recorded in Arc</span>
            </div>
            <ShortList items={chains} keyOf={(chain) => chain.tasks[0]!}
                renderItem={(chain) => <ChainRow chain={chain} first={chain === chains[0]} largest={largest} tasks={tasks} openTask={openTask} />} />
        </>
    );
}

interface ChainRowProps {
    readonly chain: HealthRankedChain;
    readonly first: boolean;
    readonly largest: number;
    readonly tasks: ReadonlyMap<string, NamedTask>;
    readonly openTask: (id: string) => void;
}

function ChainRow({ chain, first, largest, tasks, openTask }: ChainRowProps) {
    const [expanded, setExpanded] = useState(first);
    const panelId = useId();
    const headId = chain.tasks[0]!;
    const title = tasks.get(headId)?.title;
    return (
        <div className="arc-home-chain-row">
            <button type="button" className="arc-home-chain-toggle" aria-expanded={expanded} aria-controls={panelId}
                onClick={() => setExpanded(!expanded)}>
                <ChevronRightIcon />
                <span className="arc-home-chain-name">{title ?? headId}</span>
                {title !== undefined && <span className="arc-home-step-id">{headId}</span>}
            </button>
            <div className="arc-home-chain-meter">
                <div className="arc-home-chain-bar" aria-hidden="true">
                    <span style={{ width: `${barPercent(chain.waiting, largest)}%` }} />
                </div>
                <p className="arc-home-muted">{waitingText(chain.waiting)}</p>
            </div>
            <div id={panelId} hidden={!expanded}>
                {expanded && <ChainSteps chain={chain} tasks={tasks} openTask={openTask} />}
            </div>
        </div>
    );
}

function barPercent(waiting: number, largest: number): number {
    return largest === 0 ? 0 : Math.round((waiting / largest) * 100);
}

function waitingText(waiting: number): string {
    return `${waiting} ${waiting === 1 ? "task" : "tasks"} waiting`;
}

function ChainSteps({ chain, tasks, openTask }: Omit<ChainRowProps, "first" | "largest">) {
    const spoken = chain.tasks.map((id, index) => (index === 0 ? `First ${id}` : `then ${id}`)).join(", ");
    return (
        <div className="arc-home-chain-steps" role="group" aria-label={spoken}>
            {chain.tasks.map((id, index) => (
                <ChainStep key={id} id={id} waitsOn={index === 0 ? null : chain.tasks[index - 1]!} tasks={tasks} openTask={openTask} />
            ))}
            <AlsoWaiting chain={chain} openTask={openTask} />
        </div>
    );
}

function ChainStep({ id, waitsOn, tasks, openTask }: {
    readonly id: string;
    readonly waitsOn: string | null;
    readonly tasks: ReadonlyMap<string, NamedTask>;
    readonly openTask: (id: string) => void;
}) {
    const title = tasks.get(id)?.title;
    return (
        <>
            {waitsOn !== null && <p className="arc-home-waits"><ArrowUpIcon />{`Waits on ${waitsOn}`}</p>}
            <button type="button" className="arc-home-step" onClick={() => openTask(id)}>
                <span className="arc-home-step-id">{id}</span>
                {title === undefined ? null : <span className="arc-home-step-title">{title}</span>}
                <ChevronRightIcon />
            </button>
        </>
    );
}

// Tasks that wait behind the chain but are not on its path. Ids are listed; the rest are counted.
function AlsoWaiting({ chain, openTask }: { readonly chain: HealthRankedChain; readonly openTask: (id: string) => void }) {
    const onPath = chain.tasks.length - 1;
    const more = Math.max(0, chain.waiting - onPath - chain.others.length);
    if (chain.others.length === 0 && more === 0) return null;
    const hasIds = chain.others.length > 0;
    return (
        <p className="arc-home-also">
            <span>Also waiting:</span>
            {hasIds && <TaskIdLinks ids={chain.others} openTask={openTask} />}
            {more > 0 && <span>{moreText(more, hasIds)}</span>}
        </p>
    );
}

function moreText(more: number, hasIds: boolean): string {
    const noun = more === 1 ? "task" : "tasks";
    return hasIds ? `and ${more} more ${noun}` : `${more} ${noun}`;
}

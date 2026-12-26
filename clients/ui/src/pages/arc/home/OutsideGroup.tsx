import type { HealthOutside } from "../../../../../../packages/arc/src/health/types.ts";
import { ShortList } from "./ShortList.tsx";
import { TaskIdLinks } from "./TaskIdLinks.tsx";

export interface OutsideGroupProps {
    readonly heading: string;
    readonly outside: readonly HealthOutside[];
    readonly openTask: (id: string) => void;
}

export function OutsideGroup({ heading, outside, openTask }: OutsideGroupProps) {
    if (outside.length === 0) return null;
    return (
        <>
            <h3 className="arc-home-group">{heading}</h3>
            <ShortList items={outside} keyOf={(link) => link.id} renderItem={(link) => <OutsideRow link={link} openTask={openTask} />} />
        </>
    );
}

function OutsideRow({ link, openTask }: { link: HealthOutside; openTask: (id: string) => void }) {
    const verb = link.waiting.length === 1 ? "waits" : "wait";
    return (
        <div className="arc-home-row">
            <div className="arc-home-row-text">
                <p className="arc-home-title">
                    <TaskIdLinks ids={link.waiting} openTask={openTask} />
                    {` ${verb} on ${link.id}`}
                </p>
                <p className="arc-home-desc">A todo or a task in another place.</p>
            </div>
        </div>
    );
}

import type { HealthRelated, NamedTask, ReportedLink } from "../../../../../../packages/arc/src/health/report-types.ts";
import { dependencyCount } from "./section-counts.ts";
import type { HomeSectionProps } from "./section-props.ts";
import { LargestChains } from "./LargestChains.tsx";
import { OutsideGroup } from "./OutsideGroup.tsx";
import { ShortList } from "./ShortList.tsx";
import { TaskIdLinks } from "./TaskIdLinks.tsx";

type Props = Pick<HomeSectionProps, "openTask"> & { readonly tasks: ReadonlyMap<string, NamedTask> };

export function DependenciesSection({ report, tasks, openTask }: HomeSectionProps) {
    if (dependencyCount(report) === 0) return <p className="arc-home-muted">No open dependencies.</p>;
    const shared: Props = { tasks, openTask };
    return (
        <div className="arc-home-content">
            <LargestChains key={report.assessedAt} chains={report.chains} tasks={tasks} openTask={openTask} />
            <PossibleGroup links={report.possibleLinks} {...shared} />
            <OutsideGroup heading="Waiting on work outside this report" outside={report.outside} openTask={openTask} />
            <RelatedGroup related={report.related} {...shared} />
        </div>
    );
}

// Links the report only suggests. Nothing here writes a link; "Review link" opens the task that would wait.
function PossibleGroup({ links, ...shared }: Props & { readonly links: readonly ReportedLink[] }) {
    if (links.length === 0) return null;
    return <ShortList items={links} keyOf={(link) => `${link.task} ${link.waitsOn}`}
        renderItem={(link) => <PossibleRow link={link} {...shared} />} />;
}

function PossibleRow({ link, tasks, openTask }: Props & { readonly link: ReportedLink }) {
    return (
        <div className="arc-home-panel">
            <h3 className="arc-home-title">Possible dependency</h3>
            <p className="arc-home-desc">{possibleLinkSentence(link, tasks)}</p>
            <p className="arc-home-desc">{`"${link.quote}"`}</p>
            {link.reason !== null && <p className="arc-home-desc">{link.reason}</p>}
            <TaskIdLinks ids={[link.task, link.waitsOn]} openTask={openTask} />
            <button type="button" className="arc-home-outline-btn arc-home-review" onClick={() => openTask(link.task)}>Review link</button>
        </div>
    );
}

function namedTask(id: string, tasks: ReadonlyMap<string, NamedTask>): string {
    const title = tasks.get(id)?.title;
    return title === undefined ? id : `${id} "${title}"`;
}

function possibleLinkSentence(link: ReportedLink, tasks: ReadonlyMap<string, NamedTask>): string {
    const task = namedTask(link.task, tasks);
    const waitsOn = namedTask(link.waitsOn, tasks);
    return link.verdict === "waits" ? `${task} may wait on ${waitsOn}.` : `${task} and ${waitsOn} may be linked.`;
}

function RelatedGroup({ related, ...shared }: Props & { readonly related: readonly HealthRelated[] }) {
    if (related.length === 0) return null;
    return (
        <>
            <h3 className="arc-home-group">Related tasks</h3>
            <ShortList items={related} keyOf={(item) => item.taskIds.join(" ")} renderItem={(item) => <RelatedRow item={item} {...shared} />} />
        </>
    );
}

function RelatedRow({ item, tasks, openTask }: Props & { readonly item: HealthRelated }) {
    return (
        <div className="arc-home-row">
            <div className="arc-home-row-text">
                <p className="arc-home-related">
                    {item.taskIds.map((id) => (
                        <span key={id} className="arc-home-related-task">
                            <TaskIdLinks ids={[id]} openTask={openTask} />
                            {tasks.has(id) && <span className="arc-home-related-title">{tasks.get(id)?.title}</span>}
                        </span>
                    ))}
                </p>
                <p className="arc-home-desc">{item.reason}</p>
            </div>
        </div>
    );
}

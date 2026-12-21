import type { HealthChain, HealthOutside } from "../../../../../../packages/arc/src/health/types.ts";
import type { HealthRelated, ReportedLink } from "../../../../../../packages/arc/src/health/report-types.ts";
import { ArrowUpIcon, ChevronRightIcon } from "../../../components/Icons.tsx";
import { dependencyCount } from "./section-counts.ts";
import type { HomeSectionProps } from "./section-props.ts";
import { ShortList } from "./ShortList.tsx";
import { TaskIdLinks } from "./TaskIdLinks.tsx";

type Props = Pick<HomeSectionProps, "openTask"> & { readonly taskTitles: ReadonlyMap<string, string> };

export function DependenciesSection({ report, taskTitles, openTask }: HomeSectionProps) {
    if (dependencyCount(report) === 0) return <p className="arc-home-muted">No open dependencies.</p>;
    const shared: Props = { taskTitles, openTask };
    return (
        <div className="arc-home-content">
            <ChainGroup chains={report.chains} {...shared} />
            <PossibleGroup links={report.possibleLinks} {...shared} />
            <OutsideGroup outside={report.outside} openTask={openTask} />
            <RelatedGroup related={report.related} {...shared} />
        </div>
    );
}

// Each chain has its own label, then its steps in work order. Each step after the first says what it waits on.
function ChainGroup({ chains, ...shared }: Props & { readonly chains: readonly HealthChain[] }) {
    if (chains.length === 0) return null;
    return <ShortList items={chains} keyOf={(chain) => chain.tasks.join(" ")}
        renderItem={(chain) => <ChainRow chain={chain} {...shared} />} />;
}

function ChainRow({ chain, ...shared }: Props & { readonly chain: HealthChain }) {
    const downstream = chain.tasks.length - 1;
    const spoken = chain.tasks.map((id, index) => (index === 0 ? `First ${id}` : `then ${id}`)).join(", ");
    return (
        <div className="arc-home-chain" role="group" aria-label={spoken}>
            <p className="arc-home-group">{`Recorded in Arc · ${downstream} downstream`}</p>
            {chain.tasks.map((id, index) => (
                <ChainStep key={id} id={id} waitsOn={index === 0 ? null : chain.tasks[index - 1]!} {...shared} />
            ))}
        </div>
    );
}

function ChainStep({ id, waitsOn, taskTitles, openTask }: Props & { readonly id: string; readonly waitsOn: string | null }) {
    const title = taskTitles.get(id);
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

// Links the report only suggests. Nothing here writes a link; "Review link" opens the task that would wait.
function PossibleGroup({ links, ...shared }: Props & { readonly links: readonly ReportedLink[] }) {
    if (links.length === 0) return null;
    return <ShortList items={links} keyOf={(link) => `${link.task} ${link.waitsOn}`}
        renderItem={(link) => <PossibleRow link={link} {...shared} />} />;
}

function PossibleRow({ link, taskTitles, openTask }: Props & { readonly link: ReportedLink }) {
    return (
        <div className="arc-home-panel">
            <h3 className="arc-home-title">Possible dependency</h3>
            <p className="arc-home-desc">{possibleLinkSentence(link, taskTitles)}</p>
            <p className="arc-home-desc">{`"${link.quote}"`}</p>
            {link.reason !== null && <p className="arc-home-desc">{link.reason}</p>}
            <TaskIdLinks ids={[link.task, link.waitsOn]} openTask={openTask} />
            <button type="button" className="arc-home-outline-btn arc-home-review" onClick={() => openTask(link.task)}>Review link</button>
        </div>
    );
}

function namedTask(id: string, taskTitles: ReadonlyMap<string, string>): string {
    const title = taskTitles.get(id);
    return title === undefined ? id : `${id} "${title}"`;
}

function possibleLinkSentence(link: ReportedLink, taskTitles: ReadonlyMap<string, string>): string {
    const task = namedTask(link.task, taskTitles);
    const waitsOn = namedTask(link.waitsOn, taskTitles);
    return link.verdict === "waits" ? `${task} may wait on ${waitsOn}.` : `${task} and ${waitsOn} may be linked.`;
}

function OutsideGroup({ outside, openTask }: { outside: readonly HealthOutside[]; openTask: (id: string) => void }) {
    if (outside.length === 0) return null;
    return (
        <>
            <h3 className="arc-home-group">Waiting on work outside this report</h3>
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

function RelatedGroup({ related, ...shared }: Props & { readonly related: readonly HealthRelated[] }) {
    if (related.length === 0) return null;
    return (
        <>
            <h3 className="arc-home-group">Related tasks</h3>
            <ShortList items={related} keyOf={(item) => item.taskIds.join(" ")} renderItem={(item) => <RelatedRow item={item} {...shared} />} />
        </>
    );
}

function RelatedRow({ item, taskTitles, openTask }: Props & { readonly item: HealthRelated }) {
    return (
        <div className="arc-home-row">
            <div className="arc-home-row-text">
                <p className="arc-home-related">
                    {item.taskIds.map((id) => (
                        <span key={id} className="arc-home-related-task">
                            <TaskIdLinks ids={[id]} openTask={openTask} />
                            {taskTitles.has(id) && <span className="arc-home-related-title">{taskTitles.get(id)}</span>}
                        </span>
                    ))}
                </p>
                <p className="arc-home-desc">{item.reason}</p>
            </div>
        </div>
    );
}

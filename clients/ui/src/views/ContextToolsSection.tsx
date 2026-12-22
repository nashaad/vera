import { useState } from "react";

import type { ContextPageItem, ContextToolGroup } from "../../../../src/core-extensions/context/context-data.ts";
import { tokenCount } from "../session/notices.ts";
import {
    alwaysSentLine, limitingAgent, offGroupReason, offGroupsHaveAgentReason, offGroupsLabel, partlyOffNote, partlyOnDemandNote, smallerGroupsNote,
    reasonLabel, smallerGroupsLabel, splitToolGroups, toolCountLabel, tokensSent, toolsSent,
} from "./context-tools.ts";
import type { OpenGroup, OpenGroupStatus, OpenToolGroup } from "./useOpenToolGroup.ts";

export interface ContextToolsSectionProps {
    readonly groups: readonly ContextToolGroup[];
    readonly omitted: number;
    readonly tools: OpenToolGroup;
}

export function ContextToolsSection({ groups, omitted, tools }: ContextToolsSectionProps) {
    const [expanded, setExpanded] = useState(true);
    const [smallerExpanded, setSmallerExpanded] = useState(false);
    // Until the user clicks, Off opens when a group is off for an agent reason, and follows later group changes.
    const [offChoice, setOffChoice] = useState<boolean | undefined>(undefined);
    const offExpanded = offChoice ?? offGroupsHaveAgentReason(groups);
    const sections = splitToolGroups(groups, omitted);
    const agent = limitingAgent(groups);
    return (
        <section className="context-view-section context-tools">
            <h3 className="context-tools-heading">
                <button type="button" className="context-section-toggle" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? "▾" : "▸"} Tools</button>
                {expanded ? null : <span className="context-tools-heading-total">{tokenCount(tokensSent(groups))}</span>}
            </h3>
            {expanded ? <>
                {agent === undefined ? null : <p className="context-view-note">Running as {agent}</p>}
                <div className="context-tools-total"><span>Always sent</span><span>{tokenCount(tokensSent(groups))}</span></div>
                <p className="context-view-note">{alwaysSentLine(groups)}<br />System tools plus Extension tools above</p>
                <div className="context-tools-list">
                    {sections.largest.map((group) => <GroupRow key={groupId(group)} group={group} tools={tools} />)}
                    {sections.smaller.length === 0 && sections.omitted === 0 ? null : <SmallerGroups sections={sections} smallerExpanded={smallerExpanded} onToggle={() => setSmallerExpanded(!smallerExpanded)} tools={tools} />}
                </div>
                {sections.onDemand.length === 0 ? null : <div className="context-tools-list context-tools-off">
                    <div className="context-tools-head"><span className="context-tools-arrow" aria-hidden="true" /><span className="context-tools-head-label">On demand</span></div>
                    {sections.onDemand.map((group) => <OnDemandGroupRow key={groupId(group)} group={group} tools={tools} />)}
                </div>}
                {sections.off.length === 0 ? null : <div className="context-tools-list context-tools-off">
                    <button type="button" className="context-tools-head context-tools-disclosure" aria-expanded={offExpanded} onClick={() => setOffChoice(!offExpanded)}>
                        <span className="context-tools-arrow" aria-hidden="true">{offExpanded ? "▾" : "▸"}</span>
                        <span className="context-tools-head-label">Off</span>
                        {offExpanded ? null : <span className="context-tools-head-count">{offGroupsLabel(sections.off.length)}</span>}
                    </button>
                    {offExpanded ? sections.off.map((group) => <OffGroupRow key={groupId(group)} group={group} tools={tools} />) : null}
                </div>}
            </> : null}
        </section>
    );
}

function SmallerGroups({ sections, smallerExpanded, onToggle, tools }: {
    readonly sections: ReturnType<typeof splitToolGroups>;
    readonly smallerExpanded: boolean;
    readonly onToggle: () => void;
    readonly tools: OpenToolGroup;
}) {
    return <>
        <button type="button" className="context-tools-row context-tools-disclosure" aria-expanded={smallerExpanded} onClick={onToggle}>
            <span className="context-tools-arrow" aria-hidden="true">{smallerExpanded ? "▾" : "▸"}</span>
            <span className="context-tools-name">{smallerGroupsLabel(sections)}</span>
            <span className="context-tools-count">{toolCountLabel(toolsSent(sections.smaller))}</span>
            <span className="context-tools-tokens">{tokenCount(tokensSent(sections.smaller))}</span>
            {smallerExpanded ? null : <SmallerGroupsNote groups={sections.smaller} />}
        </button>
        {smallerExpanded ? <div className="context-tools-nested">
            {sections.smaller.map((group) => <GroupRow key={groupId(group)} group={group} tools={tools} />)}
        </div> : null}
    </>;
}

function SmallerGroupsNote({ groups }: { readonly groups: readonly ContextToolGroup[] }) {
    const note = smallerGroupsNote(groups);
    return note === undefined ? null : <span className="context-tools-note">{note}</span>;
}

function groupId(group: ContextToolGroup): string {
    return `${group.kind}:${group.key}`;
}

function isOpen(group: ContextToolGroup, tools: OpenToolGroup): boolean {
    return tools.open?.key === group.key && tools.open.kind === group.kind;
}

function GroupRow({ group, tools }: { readonly group: ContextToolGroup; readonly tools: OpenToolGroup }) {
    const open = isOpen(group, tools);
    const note = [partlyOnDemandNote(group), partlyOffNote(group)].filter((part) => part !== undefined).join(", ") || undefined;
    const target: OpenGroup = { key: group.key, kind: group.kind };
    return <div>
        <button type="button" className="context-tools-row context-tools-disclosure" aria-expanded={open} onClick={() => tools.toggle(target)}>
            <span className="context-tools-arrow" aria-hidden="true">{open ? "▾" : "▸"}</span>
            <span className="context-tools-name">{group.name}</span>
            <span className="context-tools-count">{toolCountLabel(group.always)}</span>
            <span className="context-tools-tokens">{tokenCount(group.estimatedTokens)}</span>
            {note === undefined ? null : <span className="context-tools-note">{note}</span>}
        </button>
        {open ? <OpenedTools status={tools.status} items={tools.tools} /> : null}
    </div>;
}

function OnDemandGroupRow({ group, tools }: { readonly group: ContextToolGroup; readonly tools: OpenToolGroup }) {
    const open = isOpen(group, tools);
    const target: OpenGroup = { key: group.key, kind: group.kind };
    return <div>
        <button type="button" className="context-tools-row context-tools-disclosure context-tools-quiet" aria-expanded={open} onClick={() => tools.toggle(target)}>
            <span className="context-tools-arrow" aria-hidden="true">{open ? "▾" : "▸"}</span>
            <span className="context-tools-name">{group.name}</span>
            <span className="context-tools-count">{toolCountLabel(group.onDemand ?? 0)}</span>
            <span className="context-tools-tokens" />
        </button>
        {open ? <OpenedTools status={tools.status} items={tools.tools} /> : null}
    </div>;
}

function OffGroupRow({ group, tools }: { readonly group: ContextToolGroup; readonly tools: OpenToolGroup }) {
    const open = isOpen(group, tools);
    const reason = offGroupReason(group);
    const target: OpenGroup = { key: group.key, kind: group.kind };
    return <div>
        <button type="button" className="context-tools-row context-tools-disclosure context-tools-quiet" aria-expanded={open} onClick={() => tools.toggle(target)}>
            <span className="context-tools-arrow" aria-hidden="true">{open ? "▾" : "▸"}</span>
            <span className="context-tools-name">{group.name}</span>
            <span className="context-tools-count">{toolCountLabel(offCount(group))}</span>
            <span className="context-tools-tokens" />
            {reason === undefined ? null : <span className="context-tools-note">{reasonLabel(reason.reason, reason.agents)}</span>}
        </button>
        {open ? <OpenedTools status={tools.status} items={tools.tools} /> : null}
    </div>;
}

function offCount(group: ContextToolGroup): number {
    return group.off.reduce((total, entry) => total + entry.count, 0);
}

function ToolDetail({ item }: { readonly item: ContextPageItem }) {
    if (item.state === "off" && item.reason !== undefined) {
        return <span className="context-tools-note">{reasonLabel(item.reason, item.agents)}</span>;
    }
    if (item.state === "on_demand") return <span className="context-tools-note">On demand</span>;
    return <span className="context-tools-tokens">{tokenCount(item.estimatedTokens)}</span>;
}

function OpenedTools({ status, items }: { readonly status: OpenGroupStatus; readonly items: readonly ContextPageItem[] }) {
    if (status === "unavailable") return <p className="context-tools-fill context-view-note">Details are unavailable.</p>;
    if (status === "loading" && items.length === 0) return <p className="context-tools-fill context-view-note">Loading tools.</p>;
    return <ul className="context-tools-fill">
        {items.map((item, index) => <li className="context-tools-tool" key={`${item.group}-${item.name}-${index}`}>
            <span className="context-tools-name">{item.name}</span>
            <ToolDetail item={item} />
        </li>)}
    </ul>;
}

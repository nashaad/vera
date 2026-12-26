import { useRef, useState, type DragEvent, type ReactNode } from "react";

import { BoltIcon, BranchIcon, ChecklistIcon, ListIcon } from "../../../components/Icons.tsx";
import type { ArcHomeSection } from "../../../protocol/arcHomeSettings.ts";
import { HomeSection, SECTION_MIME } from "./HomeSection.tsx";
import { moveSection, type SectionPlacement } from "./section-order.ts";
import type { SectionTail } from "./section-counts.ts";

export interface HomeSectionsProps {
    readonly order: readonly ArcHomeSection[];
    readonly open: readonly ArcHomeSection[];
    readonly visible: readonly ArcHomeSection[];
    readonly titles: Readonly<Record<ArcHomeSection, string>>;
    readonly tails: Readonly<Record<ArcHomeSection, SectionTail | null>>;
    renderSection(section: ArcHomeSection): ReactNode;
    onToggle(section: ArcHomeSection): void;
    onMove(section: ArcHomeSection, target: ArcHomeSection, placement: SectionPlacement): void;
}

interface DropTarget {
    readonly section: ArcHomeSection;
    readonly placement: SectionPlacement;
}

const ICONS: Readonly<Record<ArcHomeSection, ReactNode>> = {
    warnings: <ChecklistIcon />,
    dependencies: <BranchIcon />,
    suggested: <BoltIcon />,
    priorities: <ListIcon />,
};

export function HomeSections(props: HomeSectionsProps) {
    const source = useRef<ArcHomeSection | null>(null);
    const [dragging, setDragging] = useState<ArcHomeSection | null>(null);
    const [drop, setDrop] = useState<DropTarget | null>(null);
    const shown = props.order.filter((section) => props.visible.includes(section));

    const clearDrag = () => {
        source.current = null;
        setDragging(null);
        setDrop(null);
    };
    const changes = (section: ArcHomeSection, target: DropTarget): boolean => {
        const moved = moveSection(props.order, section, target.section, target.placement);
        return moved.filter((item) => shown.includes(item)).join() !== shown.join();
    };
    const startDrag = (section: ArcHomeSection, event: DragEvent<HTMLButtonElement>) => {
        source.current = section;
        event.dataTransfer.setData(SECTION_MIME, section);
        event.dataTransfer.effectAllowed = "move";
        const row = event.currentTarget.closest<HTMLElement>(".arc-home-section");
        if (row && typeof event.dataTransfer.setDragImage === "function") {
            const rect = row.getBoundingClientRect();
            event.dataTransfer.setDragImage(row, Math.max(0, event.clientX - rect.left), Math.max(0, event.clientY - rect.top));
        }
        requestAnimationFrame(() => {
            if (source.current === section) setDragging(section);
        });
    };
    const hover = (section: ArcHomeSection, placement: SectionPlacement | null) => {
        if (placement === null || source.current === null) {
            setDrop((current) => (current?.section === section ? null : current));
            return;
        }
        const target: DropTarget = { section, placement };
        setDrop(changes(source.current, target) ? target : null);
    };
    const dropOn = (section: ArcHomeSection, placement: SectionPlacement) => {
        const from = source.current;
        clearDrag();
        if (from !== null && changes(from, { section, placement })) props.onMove(from, section, placement);
    };
    const step = (section: ArcHomeSection, direction: "up" | "down") => {
        const index = shown.indexOf(section);
        if (direction === "up" && index > 0) props.onMove(section, shown[index - 1]!, "before");
        if (direction === "down" && index < shown.length - 1) props.onMove(section, shown[index + 1]!, "after");
    };

    return <div className="arc-home-sections">
        {shown.map((section, index) => <HomeSection key={section} section={section} title={props.titles[section]}
            icon={ICONS[section]} tail={props.tails[section]} open={props.open.includes(section)}
            position={index + 1} total={shown.length} movable={shown.length > 1}
            dragging={dragging === section} drop={drop?.section === section ? drop.placement : null}
            onToggle={() => props.onToggle(section)}
            onStep={(direction) => step(section, direction)}
            onDragStart={(event) => startDrag(section, event)}
            onDragEnd={clearDrag}
            onDragHover={(placement) => hover(section, placement)}
            onDropOn={(placement) => dropOn(section, placement)}>
            {props.renderSection(section)}
        </HomeSection>)}
    </div>;
}

import type { CSSProperties, DragEvent, KeyboardEvent, ReactNode } from "react";

import { ChevronDownIcon } from "../../../components/Icons.tsx";
import type { ArcHomeSection } from "../../../protocol/arcHomeSettings.ts";
import type { SectionTail } from "./section-counts.ts";
import type { SectionPlacement } from "./section-order.ts";

export const SECTION_MIME = "application/x-vera-arc-home-section";

export interface HomeSectionFrameProps {
    readonly section: ArcHomeSection;
    readonly title: string;
    readonly icon: ReactNode;
    readonly tail: SectionTail | null;
    readonly open: boolean;
    readonly position: number;
    readonly total: number;
    readonly movable: boolean;
    readonly dragging: boolean;
    readonly drop: SectionPlacement | null;
    readonly children: ReactNode;
    onToggle(): void;
    onStep(direction: "up" | "down"): void;
    onDragStart(event: DragEvent<HTMLButtonElement>): void;
    onDragEnd(): void;
    onDragHover(placement: SectionPlacement | null): void;
    onDropOn(placement: SectionPlacement): void;
}

export function HomeSection(props: HomeSectionFrameProps) {
    const { section, title, icon, tail, open, position, total, dragging, drop } = props;
    const bodyId = `arc-home-body-${section}`;
    return <section className="arc-home-section" data-section={section}
        data-dragging={dragging || undefined} data-drop={drop ?? undefined}
        onDragOver={(event) => dragOver(event, props)}
        onDragLeave={() => props.onDragHover(null)}
        onDrop={(event) => dropped(event, props)}>
        <div className="arc-home-section-head">
            {props.movable ? <button type="button" className="arc-home-grip" data-grip={section} draggable
                title="Drag to move, or use the arrow keys" aria-label={`Move ${title}, position ${position} of ${total}`}
                onDragStart={props.onDragStart} onDragEnd={props.onDragEnd}
                onKeyDown={(event) => keyMoved(event, props)}>
                <GripIcon />
            </button> : null}
            <button type="button" className="arc-home-toggle" aria-expanded={open} aria-controls={bodyId}
                onClick={props.onToggle}>
                <span className="arc-home-section-icon" aria-hidden="true">{icon}</span>
                <span className="arc-home-section-title">{title}</span>
                {tail === null ? null : <span className="arc-home-section-count">{tail.text}</span>}
                {tail?.progress ? <Meter done={tail.progress.done} total={tail.progress.total} /> : null}
                <ChevronDownIcon className={open ? "arc-home-chevron open" : "arc-home-chevron"} />
            </button>
        </div>
        <div id={bodyId} className="arc-home-section-body" hidden={!open}>{props.children}</div>
    </section>;
}

// A thin bar for done against total. The fill is a ratio, so the width stays in theme units.
function Meter({ done, total }: { readonly done: number; readonly total: number }) {
    const ratio = total === 0 ? 0 : done / total;
    return <span className="arc-home-meter" aria-hidden="true">
        <span className="arc-home-meter-fill" style={{ "--arc-meter": ratio } as CSSProperties} />
    </span>;
}

const DOTS: ReadonlyArray<readonly [number, number]> = [[5, 5], [11, 5], [5, 10], [11, 10], [5, 15], [11, 15]];

function GripIcon() {
    return <svg viewBox="0 0 16 20" aria-hidden="true" focusable="false">
        {DOTS.map(([x, y]) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.4" fill="currentColor" />)}
    </svg>;
}

function isSectionDrag(event: DragEvent<HTMLElement>): boolean {
    return Array.from(event.dataTransfer.types).includes(SECTION_MIME);
}

// The half of the row the pointer is in decides the side.
export function placementAt(event: DragEvent<HTMLElement>): SectionPlacement {
    const rect = event.currentTarget.getBoundingClientRect();
    return event.clientY < rect.top + rect.height / 2 ? "before" : "after";
}

function dragOver(event: DragEvent<HTMLElement>, props: HomeSectionFrameProps): void {
    if (!isSectionDrag(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    props.onDragHover(placementAt(event));
}

function dropped(event: DragEvent<HTMLElement>, props: HomeSectionFrameProps): void {
    if (!isSectionDrag(event)) return;
    event.preventDefault();
    props.onDropOn(placementAt(event));
}

function keyMoved(event: KeyboardEvent<HTMLButtonElement>, props: HomeSectionFrameProps): void {
    if (event.key === "ArrowUp") {
        event.preventDefault();
        props.onStep("up");
    } else if (event.key === "ArrowDown") {
        event.preventDefault();
        props.onStep("down");
    }
}

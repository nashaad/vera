import { ARC_HOME_SECTIONS, DEFAULT_ARC_HOME_SETTINGS, type ArcHomeSection } from "../../../protocol/arcHomeSettings.ts";

export const ARC_HOME_TITLES: Readonly<Record<ArcHomeSection, string>> = {
    warnings: "Things to do",
    dependencies: "Dependencies",
    suggested: "Suggested next",
    priorities: "Priorities",
};

export type SectionPlacement = "before" | "after";

// Places `section` before or after `target`. Both are named, so sections hidden from the list do not shift the result.
export function moveSection(
    order: readonly ArcHomeSection[],
    section: ArcHomeSection,
    target: ArcHomeSection,
    placement: SectionPlacement,
): ArcHomeSection[] {
    if (section === target) return [...order];
    const rest = order.filter((item) => item !== section);
    const index = rest.indexOf(target);
    const at = placement === "before" ? index : index + 1;
    return [...rest.slice(0, at), section, ...rest.slice(at)];
}

export function isDefaultOrder(order: readonly ArcHomeSection[]): boolean {
    return order.length === ARC_HOME_SECTIONS.length && order.every((section, index) => section === DEFAULT_ARC_HOME_SETTINGS.order[index]);
}

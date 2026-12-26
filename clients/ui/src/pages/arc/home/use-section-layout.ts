import { useEffect, useRef, useState, type RefObject } from "react";

import { DEFAULT_ARC_HOME_SETTINGS, type ArcHomeSection } from "../../../protocol/arcHomeSettings.ts";
import { ARC_HOME_TITLES, isDefaultOrder, moveSection, type SectionPlacement } from "./section-order.ts";
import type { HomeSettingsState } from "./use-home-settings.ts";

export interface SectionLayout {
    // Read out after a move or a reset.
    readonly announcement: string;
    readonly orderChanged: boolean;
    toggle(section: ArcHomeSection): void;
    place(section: ArcHomeSection, target: ArcHomeSection, placement: SectionPlacement): void;
    resetOrder(): void;
}

// The order and the open sections, saved with the Home settings. Focus follows a moved section.
export function useSectionLayout(
    { settings, update }: HomeSettingsState,
    visible: readonly ArcHomeSection[],
    root: RefObject<HTMLElement | null>,
): SectionLayout {
    const focusAfterMove = useRef<ArcHomeSection | null>(null);
    const [announcement, setAnnouncement] = useState("");
    useEffect(() => {
        const section = focusAfterMove.current;
        if (section === null) return;
        focusAfterMove.current = null;
        root.current?.querySelector<HTMLElement>(`[data-grip="${section}"]`)?.focus();
    }, [settings.order, root]);

    const toggle = (section: ArcHomeSection) => {
        const open = settings.open.includes(section)
            ? settings.open.filter((item) => item !== section)
            : [...settings.open, section];
        update({ ...settings, open });
    };
    const place = (section: ArcHomeSection, target: ArcHomeSection, placement: SectionPlacement) => {
        const order = moveSection(settings.order, section, target, placement);
        focusAfterMove.current = section;
        update({ ...settings, order });
        const shown = order.filter((item) => visible.includes(item));
        setAnnouncement(`${ARC_HOME_TITLES[section]} moved to position ${shown.indexOf(section) + 1} of ${shown.length}.`);
    };
    // The button leaves the page with its press, so focus goes to the first section.
    const resetOrder = () => {
        const { order } = DEFAULT_ARC_HOME_SETTINGS;
        focusAfterMove.current = order.find((section) => visible.includes(section)) ?? null;
        update({ ...settings, order });
        setAnnouncement("Section order reset.");
    };
    return { announcement, orderChanged: !isDefaultOrder(settings.order, visible), toggle, place, resetOrder };
}

import type { ChatEntry } from "../chat/store.ts";
import type { SavedTabSession } from "../layout/model.ts";
import type { ResolvedTab } from "../layout/resolve.ts";
import { routeTitle } from "../pages/routes.ts";
import { CORE_CONTAINERS } from "../registry/core.ts";
import { ARTIFACTS_PAGE } from "../overlays/search-open.ts";
import { pageFramePath } from "../pagepane/resolve-request.ts";
import type { SessionRow } from "../protocol/sessions.ts";
import { shortSessionId } from "../../../../src/session-id.ts";

export interface ArtifactsPlace {
    readonly session?: string;
    readonly artifact?: string;
}

function nonBlank(value: string | null | undefined): string | undefined {
    return value === undefined || value === null || value.trim() === "" ? undefined : value;
}

// Parses an Artifacts page place such as /x/vera.artifacts/artifacts?session=s&artifact=a. Undefined for other pages.
export function artifactsPlace(place: string | undefined): ArtifactsPlace | undefined {
    if (place === undefined) return undefined;
    const cut = place.indexOf("?");
    const path = cut === -1 ? place : place.slice(0, cut);
    if (pageFramePath(path) !== ARTIFACTS_PAGE) return undefined;
    const query = new URLSearchParams(cut === -1 ? "" : place.slice(cut + 1));
    const session = nonBlank(query.get("session"));
    const artifact = nonBlank(query.get("artifact"));
    return { ...(session === undefined ? {} : { session }), ...(artifact === undefined ? {} : { artifact }) };
}

// The session's name as the sidebar shows it, or its short id when no row names it.
export function sessionTabTitle(id: string, rows: readonly SessionRow[]): string {
    const row = rows.find((candidate) => candidate.id === id);
    return nonBlank(row?.name) ?? shortSessionId(id);
}

// The label of an Artifacts tab: the artifact it shows, else its session's title. Undefined when the place names
// neither, so the caller keeps the page's own label.
export function artifactsTabLabel(place: string | undefined, rows: readonly SessionRow[]): string | undefined {
    const parsed = artifactsPlace(place);
    if (parsed === undefined) return undefined;
    if (parsed.artifact !== undefined) return parsed.artifact;
    if (parsed.session !== undefined) return sessionTabTitle(parsed.session, rows);
    return undefined;
}

// A chat tab's label: the title a mounted view published, else the session's current name, else the title saved with the tab.
export function chatTabLabel(published: string | undefined, rowName: string | undefined, saved: string | undefined): string | undefined {
    return nonBlank(published) ?? nonBlank(rowName) ?? nonBlank(saved);
}

// Gives repeated labels in one strip a number in strip order: the first keeps its name, later ones read "Name (2)", "Name (3)".
// A number already taken by another label is skipped so no two tabs end up with the same text.
export function distinctTabLabels(entries: readonly { readonly id: string; readonly label: string }[]): ReadonlyMap<string, string> {
    const totals = new Map<string, number>();
    for (const { label } of entries) totals.set(label, (totals.get(label) ?? 0) + 1);
    const used = new Set(entries.map(({ label }) => label));
    const seen = new Map<string, number>();
    const result = new Map<string, string>();
    for (const { id, label } of entries) {
        const count = (seen.get(label) ?? 0) + 1;
        seen.set(label, count);
        if ((totals.get(label) ?? 0) <= 1 || count === 1) {
            result.set(id, label);
            continue;
        }
        let number = count;
        let candidate = `${label} (${number})`;
        while (used.has(candidate)) {
            number += 1;
            candidate = `${label} (${number})`;
        }
        used.add(candidate);
        result.set(id, candidate);
    }
    return result;
}

export interface LabelFacts {
    // Titles mounted views published, by tab id.
    readonly published: Readonly<Record<string, string>>;
    // The place each page tab shows now, by tab id.
    readonly place: (tab: string) => string | undefined;
    readonly chats: ReadonlyMap<string, ChatEntry>;
    // The session each tab was saved with, by tab id.
    readonly saved: ReadonlyMap<string, SavedTabSession | undefined>;
    readonly rows: readonly SessionRow[];
}

// A tab's label before repeats are numbered. A chat that was never shown has no published title, so it reads its session.
export function baseTabLabel(tab: ResolvedTab, facts: LabelFacts): string {
    const artifacts = artifactsTabLabel(facts.place(tab.id), facts.rows);
    if (artifacts !== undefined) return artifacts;
    const published = facts.published[tab.id];
    if (tab.container.id === CORE_CONTAINERS.chat) {
        const entry = facts.chats.get(tab.id);
        const saved = facts.saved.get(tab.id);
        const agentId = entry?.agentId ?? saved?.agentId;
        const rowName = agentId === undefined ? undefined : facts.rows.find((row) => row.id === agentId)?.name;
        return chatTabLabel(published, rowName, entry?.title ?? saved?.title) ?? tab.container.title;
    }
    if (nonBlank(published) !== undefined) return published!;
    return tab.route === undefined ? tab.container.title : routeTitle(tab.route);
}

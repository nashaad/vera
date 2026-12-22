import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { openConfigFile } from "../../overlays/store.ts";
import type { DesktopBridge } from "../../protocol/bridge.ts";
import type { ToolLoadingPatch, ToolSettings, ToolSettingsGroup } from "../../../../../src/host/tool-settings.ts";
import { SettingRow } from "./SettingRow.tsx";
import { ToolGroupRow } from "./tools/ToolGroupRow.tsx";
import { ToolsTip } from "./tools/ToolsTip.tsx";
import { ToolsSummary } from "./tools/ToolsSummary.tsx";
import { UnknownTools } from "./tools/UnknownTools.tsx";
import { filterGroup, inShownOrder, omittedLine, sentTotals } from "./tools/tool-settings-logic.ts";
import { barParts } from "./tools/tool-share.ts";

export const TOOLS_DESCRIPTION = "Choose which tools Vera sends to the model. Changes apply to new and resumed sessions.";

const NO_GROUPS: readonly ToolSettingsGroup[] = [];

// A read problem keeps the last list on screen; a save problem leaves the list at the last saved state.
interface Problem {
    readonly kind: "read" | "save";
    readonly reason: string;
}

function reasonOf(error: unknown): string {
    return error instanceof Error && error.message !== "" ? error.message : "The host did not answer.";
}

function problemText(problem: Problem): string {
    return problem.kind === "read"
        ? `Could not read the tool settings: ${problem.reason}`
        : `Could not save the setting: ${problem.reason}`;
}

// The bar's jump to a row: centred, and instant when the system asks for less motion.
function revealRow(row: HTMLElement): void {
    const reduced = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    row.scrollIntoView({ block: "center", behavior: reduced ? "auto" : "smooth" });
}

function toggled(keys: ReadonlySet<string>, key: string): ReadonlySet<string> {
    const next = new Set(keys);
    if (!next.delete(key)) next.add(key);
    return next;
}

export function ToolsSection() {
    const bridge = window.veraDesktop as DesktopBridge | undefined;
    const [settings, setSettings] = useState<ToolSettings | undefined>(undefined);
    const [problem, setProblem] = useState<Problem | undefined>(undefined);
    const waitingSaves = useRef(0);
    const lastSave = useRef<Promise<void>>(Promise.resolve());
    // Set when a save worked but its new list could not be read.
    const unread = useRef(false);
    const [query, setQuery] = useState("");
    const [openKeys, setOpenKeys] = useState<ReadonlySet<string>>(() => new Set());
    // A search opens the groups it finds tools in; this holds the ones closed again since the query changed.
    const [closedInSearch, setClosedInSearch] = useState<ReadonlySet<string>>(() => new Set());
    // Each read or save takes the next number; an answer applies only if no newer request was made since.
    const latest = useRef(0);
    // The block under the pointer or focus. Its group row is highlighted.
    const [pickedKey, setPickedKey] = useState<string | undefined>(undefined);
    // Group rows by key, so a block can scroll its row into view.
    const rowElements = useRef(new Map<string, HTMLElement>());

    const read = useCallback((): void => {
        // A save answers with the list as it stands afterwards, so a read beside it could only be older.
        if (bridge === undefined || waitingSaves.current > 0) return;
        const request = ++latest.current;
        bridge.readToolSettings().then(
            (next) => {
                if (request !== latest.current) return;
                setSettings((previous) => inShownOrder(next, previous));
                setProblem(undefined);
            },
            (error: unknown) => {
                if (request === latest.current) setProblem({ kind: "read", reason: reasonOf(error) });
            },
        );
    }, [bridge]);

    useEffect(() => {
        read();
        window.addEventListener("focus", read);
        return () => {
            window.removeEventListener("focus", read);
            latest.current++;
        };
    }, [read]);

    const sendSave = async (patch: ToolLoadingPatch): Promise<void> => {
        if (bridge === undefined) return;
        const request = ++latest.current;
        try {
            const next = await bridge.setToolLoading(patch);
            if (request !== latest.current) return;
            if (next === undefined) unread.current = true;
            else setSettings((previous) => inShownOrder(next, previous));
        } catch (error) {
            setProblem({ kind: "save", reason: reasonOf(error) });
        }
    };

    // Saves go out one at a time, in the order they were picked.
    const save = (patch: ToolLoadingPatch): void => {
        if (waitingSaves.current === 0) setProblem(undefined);
        waitingSaves.current++;
        lastSave.current = lastSave.current.then(() => sendSave(patch)).then(() => {
            waitingSaves.current--;
            if (waitingSaves.current > 0 || !unread.current) return;
            unread.current = false;
            read();
        });
    };

    const toggle = (key: string, foundBySearch: boolean): void => {
        if (foundBySearch) setClosedInSearch((previous) => toggled(previous, key));
        else setOpenKeys((previous) => toggled(previous, key));
    };

    const groups = settings?.groups ?? NO_GROUPS;
    const loaderTokens = settings?.loaderTokens;
    const totals = useMemo(() => sentTotals(groups, loaderTokens), [groups, loaderTokens]);
    const parts = useMemo(() => barParts(groups, loaderTokens), [groups, loaderTokens]);
    const searching = query.trim() !== "";
    const rows = useMemo(
        () => groups.map((group) => ({ group, filter: filterGroup(group, query) })).filter((row) => row.filter.visible),
        [groups, query],
    );
    const omitted = settings === undefined ? undefined : omittedLine(settings.toolsOmitted);
    const picked = parts.find((part) => part.key === pickedKey);
    const highlighted = picked?.groupKey;

    const rememberRow = (key: string, row: HTMLElement | null): void => {
        if (row === null) rowElements.current.delete(key);
        else rowElements.current.set(key, row);
    };
    const revealGroup = (key: string): void => {
        const row = rowElements.current.get(key);
        if (row !== undefined) revealRow(row);
    };

    return (
        <>
            <div className="tools-page-head">
                <SettingRow id="tools.tool-loading" name="Tools" description={TOOLS_DESCRIPTION} descriptionExtra={<ToolsTip />} />
            </div>
            {bridge === undefined ? <p className="settings-muted">This window is not attached to a host right now.</p> : null}
            {settings === undefined && bridge !== undefined && problem === undefined ? <p className="settings-muted">Reading…</p> : null}
            {settings === undefined ? null : (
                <ToolsSummary totals={totals} parts={parts} picked={picked} onPick={setPickedKey} onReveal={revealGroup} />
            )}
            {settings === undefined ? null : (
                <input
                    type="search"
                    className="tools-search"
                    placeholder="Search tools"
                    aria-label="Search tools"
                    value={query}
                    onChange={(event) => {
                        setQuery(event.currentTarget.value);
                        setClosedInSearch(new Set());
                    }}
                />
            )}
            {rows.length === 0 && searching ? <p className="settings-muted">No tools match</p> : null}
            {rows.length === 0 ? null : (
                <div className="tools-list">
                    {rows.map(({ group, filter }) => (
                        <ToolGroupRow
                            key={group.key}
                            group={group}
                            tools={filter.tools}
                            open={filter.toolsMatch ? !closedInSearch.has(group.key) : openKeys.has(group.key)}
                            onToggle={() => toggle(group.key, filter.toolsMatch)}
                            highlighted={group.key === highlighted}
                            rowRef={(row) => rememberRow(group.key, row)}
                            onSave={save}
                        />
                    ))}
                </div>
            )}
            {omitted === undefined ? null : <p className="settings-muted tools-omitted">{omitted}</p>}
            {settings === undefined ? null : <UnknownTools unknown={settings.unknown} onSave={save} />}
            {problem === undefined ? null : <p className="dialog-note" data-tone="danger">{problemText(problem)}</p>}
            <button type="button" className="tools-config-link" onClick={openConfigFile}>Edit in config.json</button>
        </>
    );
}

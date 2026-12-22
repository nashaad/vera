import type { CSSProperties } from "react";

import { tokenCount } from "../../../session/notices.ts";
import { summaryCountsLine, summaryTokensLine, type ToolTotals } from "./tool-settings-logic.ts";
import { partLabel, shadeDepth, showsName, wholeOfParts, type BarPart } from "./tool-share.ts";

export interface ToolsSummaryProps {
    readonly totals: ToolTotals;
    readonly parts: readonly BarPart[];
    readonly picked: BarPart | undefined;
    readonly onPick: (key: string | undefined) => void;
    readonly onReveal: (groupKey: string) => void;
}

function blockStyle(part: BarPart, index: number): CSSProperties {
    return { flexGrow: part.tokens, "--share-depth": `${shadeDepth(index)}%` } as CSSProperties;
}

export function ToolsSummary({ totals, parts, picked, onPick, onReveal }: ToolsSummaryProps) {
    const whole = wholeOfParts(parts);
    return (
        <div className="tools-summary">
            <div className="tools-summary-title">{summaryTokensLine(totals.tokens)}</div>
            <div className="tools-share-bar" data-picking={picked === undefined ? undefined : ""} onMouseLeave={() => onPick(undefined)}>
                {parts.map((part, index) => (
                    <button
                        key={part.key}
                        type="button"
                        className="tools-share-part"
                        data-waiting={part.waiting ? "" : undefined}
                        data-on={picked?.key === part.key ? "" : undefined}
                        style={blockStyle(part, index)}
                        aria-label={partLabel(part)}
                        onMouseEnter={() => onPick(part.key)}
                        onFocus={() => onPick(part.key)}
                        onBlur={() => onPick(undefined)}
                        onClick={() => {
                            if (part.groupKey !== undefined) onReveal(part.groupKey);
                        }}
                    >
                        {showsName(part, whole) ? <span>{part.name}</span> : null}
                    </button>
                ))}
            </div>
            <div className="tools-summary-sub tools-share-foot">
                <span>{picked === undefined ? summaryCountsLine(totals) : partLabel(picked)}</span>
                {totals.heldTokens > 0 ? (
                    <span className="tools-share-held">
                        <i className="tools-share-key" aria-hidden="true" />
                        {`${tokenCount(totals.heldTokens)} tokens held back until needed`}
                    </span>
                ) : null}
            </div>
        </div>
    );
}

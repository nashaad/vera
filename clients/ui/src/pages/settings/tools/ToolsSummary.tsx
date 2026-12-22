import { LayersIcon } from "../../../components/Icons.tsx";
import { summaryCountsLine, summaryTokensLine, type ToolTotals } from "./tool-settings-logic.ts";

export function ToolsSummary({ totals }: { readonly totals: ToolTotals }) {
    return (
        <div className="tools-summary">
            <span className="tools-summary-icon" aria-hidden="true">
                <LayersIcon />
            </span>
            <div className="tools-summary-text">
                <div className="tools-summary-title">{summaryTokensLine(totals.tokens)}</div>
                <div className="tools-summary-sub">{summaryCountsLine(totals)}</div>
            </div>
        </div>
    );
}

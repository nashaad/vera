import type { UsageModelRow } from "../../src/page-server/usage-report.ts";

interface EstimateBasis {
    readonly hasEstimatedCalls: boolean;
    readonly totals: { readonly spend: { readonly estimated: number } };
    readonly models: readonly Pick<UsageModelRow, "provider" | "model" | "kind">[];
}

export function hasEstimatedSpend(report: EstimateBasis): boolean {
    return report.hasEstimatedCalls
        || report.totals.spend.estimated !== 0
        || report.models.some((row) => row.kind === "estimated");
}

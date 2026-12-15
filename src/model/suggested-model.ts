import type { ModelPricing } from "./catalog-shape.ts";
import type { ReductionReason } from "./catalog-reduction.ts";

export interface SuggestedModel {
    readonly provider: string;
    readonly model: string;
    readonly label: string;
    readonly verified?: boolean;
    readonly verificationError?: string;
    readonly description: string;
    readonly contextWindow?: number;
    readonly pricing?: ModelPricing;
    readonly imageSupport?: boolean;
    readonly refreshable?: boolean;
    readonly created?: number;
    readonly hiddenByDefault?: ReductionReason;
    readonly recommended?: boolean;
}

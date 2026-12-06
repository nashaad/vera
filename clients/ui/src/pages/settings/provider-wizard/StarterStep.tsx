import { useState } from "react";
import { recommendedModels } from "../../../models/recommendations.ts";
import { hasBackgroundRoles } from "../../../models/onboarding-background.ts";
import type { ModelEntry } from "../../../models/settings.ts";
import { ModelStep } from "./ModelStep.tsx";

interface StarterStepProps {
    readonly models: readonly ModelEntry[];
    readonly provider: string;
    readonly providerName: string;
    readonly model: string;
    readonly query: string;
    readonly onModelChange: (model: string) => void;
    readonly onQueryChange: (query: string) => void;
}

export function StarterStep({ models, provider, providerName, model, query, onModelChange, onQueryChange }: StarterStepProps) {
    const [showList, setShowList] = useState(false);
    const starters = recommendedModels(models, new Set([provider]));
    // Reserve the role line only when at least one card has something to put there.
    const hasRoles = starters.some((entry) => entry.role !== undefined && entry.role !== "");
    return <div className="provider-wizard-starters">
        <p className="provider-wizard-overline">Connected to {providerName}</p>
        <h2>Pick a model to start with</h2>
        <p>You can switch any time from the chat box. These are our current picks from what {providerName} offers.</p>
        <div className="provider-wizard-starter-cards" role="radiogroup" aria-label="Starting model">
            {starters.map((entry) => <label className="provider-wizard-starter" key={entry.model} data-selected={model === entry.model}>
                <input type="radio" name="starter-model" checked={model === entry.model} onChange={() => onModelChange(entry.model)} />
                {hasRoles ? <span className="provider-wizard-starter-role">{entry.role ?? ""}</span> : null}
                <strong className="provider-wizard-starter-name">{entry.label}</strong>
                {entry.description === "" || entry.description === undefined ? null : <span className="provider-wizard-starter-blurb">{entry.description}</span>}
            </label>)}
        </div>
        {hasBackgroundRoles(models, provider) ? <p className="provider-wizard-footnote">Vera also sets background models (titles, subagents, summaries) for you. Change them later in Settings › Models.</p> : null}
        {starters.length === 0 && !showList ? <p>No recommended models are available from this provider. Choose another model below.</p> : null}
        {showList || starters.length === 0
            ? <ModelStep models={models} model={model} query={query} onModelChange={onModelChange} onQueryChange={onQueryChange} />
            : <button type="button" className="provider-wizard-link" onClick={() => setShowList(true)}>Choose another model</button>}
    </div>;
}

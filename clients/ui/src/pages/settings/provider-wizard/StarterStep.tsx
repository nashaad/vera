import { recommendedModels } from "../../../models/recommendations.ts";
import type { ModelEntry } from "../../../models/settings.ts";

interface StarterStepProps {
    readonly models: readonly ModelEntry[];
    readonly provider: string;
    readonly model: string;
    readonly onModelChange: (model: string) => void;
}

export function StarterStep({ models, provider, model, onModelChange }: StarterStepProps) {
    const starters = recommendedModels(models, new Set([provider]));
    return <div className="provider-wizard-starters">
        <h3>Pick a model to start with</h3>
        <p>You can switch any time from the chat box.</p>
        <div className="provider-wizard-starter-cards" role="radiogroup" aria-label="Starting model">
            {starters.map((entry) => <label className="provider-wizard-starter" key={entry.model}>
                <input type="radio" name="starter-model" checked={model === entry.model} onChange={() => onModelChange(entry.model)} />
                <span>{entry.role ?? provider}</span><strong>{entry.label}</strong><span>{entry.description ?? "Available from your provider"}</span>
            </label>)}
        </div>
        {starters.length === 0 ? <p>No recommended models are available from this provider. Choose a model below.</p> : null}
    </div>;
}

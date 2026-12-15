import type { ProviderStatus } from "../../../protocol/bridge.ts";
type ProviderWizardStep = "provider" | "key" | "model" | "extras";

interface ProviderWizardFooterProps {
    readonly step: ProviderWizardStep;
    readonly provider?: ProviderStatus;
    readonly replacing: boolean;
    readonly busy: boolean;
    readonly id: string;
    readonly apiKey: string;
    readonly model: string;
    readonly note?: string;
    /** Only first-run setup sends the chosen model a test request before using it. */
    readonly firstRun?: boolean;
}

export function ProviderWizardFooter({ step, provider, replacing, busy, id, apiKey, model, note, firstRun = false }: ProviderWizardFooterProps) {
    const browser = provider?.methods.includes("browser") === true;
    const local = provider !== undefined && provider.methods.length === 0;
    const continueExisting = !browser && (provider?.connected === true || local) && !replacing;
    const canConnect = browser || (apiKey.length > 0 && id.trim().length > 0);
    const showKeyAction = step === "key";
    const keyActionDisabled = busy || (!continueExisting && !canConnect);
    const keyActionLabel = busy ? "Connecting…" : continueExisting || local ? "Continue" : browser ? "Sign in" : "Continue";
    // The provider list has no action of its own; an empty footer would leave a strip at the sheet edge.
    if (note === undefined && !showKeyAction && step !== "model" && step !== "extras") return null;

    return (
        <footer className="provider-wizard-foot">
            {note === undefined ? null : <p className="provider-wizard-foot-note">{note}</p>}
            {showKeyAction ? <button type="submit" autoFocus={continueExisting || browser} className="button button-primary" disabled={keyActionDisabled}>{keyActionLabel}</button> : null}
            {step === "model" ? <button type="submit" className="button button-primary" disabled={busy || model === ""}>{firstRun ? busy ? "Checking…" : "Check and use" : busy ? "Saving…" : "Use this model"}</button> : null}
            {step === "extras" ? <button type="submit" className="button button-primary">Start chatting</button> : null}
        </footer>
    );
}

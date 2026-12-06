interface DiscoverStepProps {
    readonly chosenModel: string;
    readonly showDiscover: boolean;
    readonly onShowDiscoverChange: (shown: boolean) => void;
}

export function DiscoverStep({ chosenModel, showDiscover, onShowDiscoverChange }: DiscoverStepProps) {
    return <div className="provider-wizard-discover">
        <p className="provider-wizard-overline">You're set with {chosenModel}</p>
        <h2>Like comparing models?</h2>
        <p>Discover is an optional side pane with the charts our team posts: which models score best for the cost or time. Pick one there and add it to a chat in one click. Scores stay in the pane and never clutter your chat.</p>
        <label className="provider-wizard-discover-option">
            <input type="checkbox" checked={showDiscover} onChange={(event) => onShowDiscoverChange(event.currentTarget.checked)} />
            <span><strong>Show Discover in the sidebar</strong><small>Off by default. Turn it on or off later from the toolbar.</small></span>
        </label>
    </div>;
}

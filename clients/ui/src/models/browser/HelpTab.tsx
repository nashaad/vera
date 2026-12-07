const MARKS: readonly { readonly glyph: string; readonly name: string; readonly text: string }[] = [
    { glyph: "Images", name: "Images", text: "Whether the model accepts images: Yes, No, or Unknown." },
    { glyph: "Star", name: "Favorites", text: "Starred models are your favorites and offered first in the composer." },
    { glyph: "Verified", name: "Verified", text: "The model answered a probe. A model that has not been probed is taken on the provider's listing." },
    { glyph: "Probe", name: "Probe", text: "Sends one short request to check that the model answers, and reports the result." },
];

export function HelpTab() {
    return (
        <div className="models-plain">
            {MARKS.map((mark) => (
                <div className="models-mark" key={mark.name}>
                    <span className="models-mark-glyph">{mark.glyph}</span>
                    <span>
                        <span className="models-mark-name">{mark.name}</span>
                        <span className="models-mark-text">{mark.text}</span>
                    </span>
                </div>
            ))}
        </div>
    );
}

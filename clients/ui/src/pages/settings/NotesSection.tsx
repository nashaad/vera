import { useEffect, useState } from "react";

import { Segmented } from "./Segmented.tsx";
import { SettingRow } from "./SettingRow.tsx";

const VIEWS = ["tree", "split"] as const;
const LABELS = { tree: "Tree with notes", split: "Tree and list" } as const;

const TREE = ["Projects", "Roadmap", "Meeting notes", "Recipes", "Green curry", "Reading list"] as const;
const FOLDERS = new Set<string>(["Projects", "Recipes"]);
const NESTED = new Set<string>(["Roadmap", "Meeting notes", "Green curry"]);

// A drawing of each view with made-up notes; it reads nothing.
function ViewPreview({ view }: { readonly view: "tree" | "split" }) {
    const rows = view === "tree" ? TREE : TREE.filter((name) => FOLDERS.has(name));
    return (
        <div className="notes-preview" data-view={view} aria-hidden="true">
            <div className="notes-preview-column">
                {rows.map((name) => (
                    <span key={name} className="notes-preview-row" data-folder={FOLDERS.has(name)}
                        data-nested={NESTED.has(name)} data-open={view === "tree" ? name === "Roadmap" : name === "Projects"}>
                        {name}
                    </span>
                ))}
            </div>
            {view === "split" ? (
                <div className="notes-preview-column">
                    {["Roadmap", "Meeting notes"].map((name) => (
                        <span key={name} className="notes-preview-card" data-open={name === "Roadmap"}>
                            {name}
                            <i />
                        </span>
                    ))}
                </div>
            ) : null}
            <div className="notes-preview-page">
                <b>Roadmap</b>
                <i /><i /><i /><i />
            </div>
        </div>
    );
}

// The ⋯ menu in Notes changes the same setting, so the saved view is read again each time the page is shown.
export function NotesSection({ visible = true }: { readonly visible?: boolean }) {
    const bridge = window.veraDesktop;
    const [view, setView] = useState<"tree" | "split" | undefined>();
    const [asked, setAsked] = useState(false);
    useEffect(() => {
        if (!visible) return undefined;
        let current = true;
        void bridge?.notesView?.().then((saved) => {
            if (!current) return;
            setView(saved);
            setAsked(true);
        });
        return () => {
            current = false;
        };
    }, [bridge, visible]);
    const choose = (next: "tree" | "split"): void => {
        void bridge?.notesView?.(next).then(setView);
    };
    return (
        <>
            <h1>Notes</h1>
            <SettingRow id="notes.view" name="Notes view" description="One tree that holds the notes, or a folder tree beside a list of notes.">
                <Segmented
                    label="Notes view"
                    options={VIEWS}
                    labels={LABELS}
                    value={view ?? "tree"}
                    disabled={view === undefined}
                    onChange={choose}
                />
            </SettingRow>
            <ViewPreview view={view ?? "tree"} />
            {asked && view === undefined ? <p className="settings-muted">Notes is not available.</p> : null}
        </>
    );
}

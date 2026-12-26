import { useEffect, useState } from "react";

import { switchTheme } from "../../theme/activate.ts";
import { useImportedThemes } from "../../theme/useImportedThemes.ts";
import { changeAppearance, DENSITIES, MAX_TRANSLUCENCY_AMOUNT, readAppearance, SCALES, type Appearance } from "../../theme/preferences.ts";
import { importedThemeId, THEME_NAMES, type ThemeChoice } from "../../theme/tokens.ts";
import { DENSITY_LABELS, SCALE_LABELS, themeFromAttribute, themeLabel, themeSwatch } from "./appearance.ts";
import { Segmented } from "./Segmented.tsx";
import { SettingRow } from "./SettingRow.tsx";
import { ExtensionRows } from "./ExtensionRows.tsx";
import { MoreThemes } from "./MoreThemes.tsx";

// The theme can also change from the View menu, so the cards follow the root attribute.
function useActiveTheme(): ThemeChoice {
    const [theme, setTheme] = useState<ThemeChoice>(() => themeFromAttribute(document.documentElement.getAttribute("data-theme")));
    useEffect(() => {
        const observer = new MutationObserver(() => {
            setTheme(themeFromAttribute(document.documentElement.getAttribute("data-theme")));
        });
        observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
        return () => observer.disconnect();
    }, []);
    return theme;
}

function ThemeCard({ choice, active, source }: { readonly choice: ThemeChoice; readonly active: boolean; readonly source?: string }) {
    const swatch = themeSwatch(choice);
    return (
        <button
            type="button"
            className="appearance-theme"
            aria-pressed={active}
            data-theme-card={choice}
            title={source}
            onClick={() => switchTheme(choice)}
        >
            <span className="appearance-preview" style={{ background: swatch.surface, borderColor: swatch.border }}>
                <span className="appearance-preview-line" style={{ background: swatch.text }} />
                <span className="appearance-preview-line short" style={{ background: swatch.text }} />
                <span className="appearance-preview-dot" style={{ background: swatch.accent }} />
            </span>
            <span className="appearance-theme-name">{themeLabel(choice)}</span>
        </button>
    );
}

export function AppearanceSection({ visible = true }: { readonly visible?: boolean }) {
    const [appearance, setAppearance] = useState<Appearance>(() => readAppearance());
    const activeTheme = useActiveTheme();
    const imported = useImportedThemes();
    const translucencySupported = window.veraDesktop?.windowTranslucencySupported === true;

    function save(next: Appearance): void {
        changeAppearance(next);
        setAppearance(next);
    }

    return (
        <>
            <h1>Appearance</h1>
            <h2 className="settings-sec">Theme</h2>
            <div className="appearance-themes">
                {THEME_NAMES.map((name) => (
                    <ThemeCard key={name} choice={name} active={name === activeTheme} />
                ))}
                {imported.map((theme) => {
                    const choice = importedThemeId(theme.slug);
                    return <ThemeCard key={choice} choice={choice} active={choice === activeTheme} source={theme.source} />;
                })}
            </div>
            <MoreThemes visible={visible} />
            <ExtensionRows />
            <SettingRow
                id="appearance.translucent-window"
                name="Translucent window"
                description="Lets the desktop show through the window background."
            >
                <button
                    type="button"
                    role="switch"
                    aria-checked={translucencySupported && appearance.translucentWindow}
                    aria-label="Translucent window"
                    className="appearance-switch"
                    disabled={!translucencySupported}
                    title={translucencySupported ? undefined : "Unavailable on this system."}
                    onClick={() => save({ ...appearance, translucentWindow: !appearance.translucentWindow })}
                >
                    <span className="appearance-switch-knob" />
                </button>
            </SettingRow>
            <SettingRow id="appearance.translucency-amount" name="Translucency amount" description="Adjusts how much of the desktop shows through.">
                <div className="appearance-range">
                    <input
                        type="range"
                        min={0}
                        max={MAX_TRANSLUCENCY_AMOUNT}
                        step={1}
                        value={appearance.translucencyAmount}
                        aria-label="Translucency amount"
                        aria-valuetext={`${appearance.translucencyAmount}%`}
                        disabled={!translucencySupported || !appearance.translucentWindow}
                        onChange={(event) => save({ ...appearance, translucencyAmount: event.currentTarget.valueAsNumber })}
                    />
                    <span aria-hidden="true">{appearance.translucencyAmount}%</span>
                </div>
            </SettingRow>
            <SettingRow id="appearance.text-size" name="Text size" description="Scales the text of the interface in this window.">
                <Segmented
                    label="Text size"
                    options={SCALES}
                    labels={SCALE_LABELS}
                    value={appearance.textSize}
                    onChange={(textSize) => save({ ...appearance, textSize })}
                />
            </SettingRow>
            <SettingRow id="appearance.code-size" name="Code size" description="Scales code, diffs and code blocks.">
                <Segmented
                    label="Code size"
                    options={SCALES}
                    labels={SCALE_LABELS}
                    value={appearance.codeSize}
                    onChange={(codeSize) => save({ ...appearance, codeSize })}
                />
            </SettingRow>
            <SettingRow id="appearance.density" name="Density" description="The space between rows and controls.">
                <Segmented
                    label="Density"
                    options={DENSITIES}
                    labels={DENSITY_LABELS}
                    value={appearance.density}
                    onChange={(density) => save({ ...appearance, density })}
                />
            </SettingRow>
            <SettingRow id="appearance.reduce-motion" name="Reduce motion" description="Turns off animated transitions in this window.">
                <button
                    type="button"
                    role="switch"
                    aria-checked={appearance.reduceMotion}
                    aria-label="Reduce motion"
                    className="appearance-switch"
                    onClick={() => save({ ...appearance, reduceMotion: !appearance.reduceMotion })}
                >
                    <span className="appearance-switch-knob" />
                </button>
            </SettingRow>
            <SettingRow id="appearance.past-approvals" name="Past approvals" description="Keeps each approval's full card in the transcript after you answer it.">
                <button
                    type="button"
                    role="switch"
                    aria-checked={appearance.pastApprovals}
                    aria-label="Past approvals"
                    className="appearance-switch"
                    onClick={() => save({ ...appearance, pastApprovals: !appearance.pastApprovals })}
                >
                    <span className="appearance-switch-knob" />
                </button>
            </SettingRow>
            <p className="settings-note">These settings apply to this window and are kept in its own storage.</p>
        </>
    );
}

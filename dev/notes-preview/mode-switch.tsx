import React from 'react';

interface ModeSwitchProps {
    source: boolean;
    onChoose: (source: boolean) => void;
}

export function ModeSwitch({ source, onChoose }: ModeSwitchProps) {
    return (
        <div className="mode-switch" role="group" aria-label="Editor mode">
            <button type="button" aria-pressed={!source} onClick={() => onChoose(false)}>Formatted</button>
            <button type="button" aria-pressed={source} onClick={() => onChoose(true)}>Markdown</button>
        </div>
    );
}

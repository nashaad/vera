export interface ConfigExample {
    readonly title: string;
    readonly description: string;
    /** Key/value lines for the top level of config.json, without the outer braces or a trailing comma. */
    readonly snippet: string;
}

// Keys and values come from docs/configuration-files.md, docs/config-reference.md and src/config.ts.
export const CONFIG_EXAMPLES: readonly ConfigExample[] = [
    {
        title: "Approval mode",
        description: "The host's default approval mode: readonly, ask or auto. A missing approval_mode means auto.",
        snippet: "\"approval_mode\": \"auto\"",
    },
    {
        title: "Provider and model",
        description: "The provider and model new sessions use. The provider is one Vera ships, such as deepseek.",
        snippet: "\"provider\": \"deepseek\",\n\"model\": \"deepseek-v4-pro\"",
    },
    {
        title: "Reasoning effort",
        description: "How much the model reasons. DeepSeek models offer max, high and off, with high as the default.",
        snippet: "\"reasoning_effort\": \"high\"",
    },
    {
        title: "Single-process host",
        description: "Runs every conversation in the host process. Omit host.workers for the default.",
        snippet: "\"host\": { \"workers\": 0 }",
    },
    {
        title: "Set tool loading",
        description: "Turns a tool group off, or switches one tool on. A new session reads the setting when it starts.",
        snippet: "\"tool_loading\": { \"groups\": { \"web\": \"off\" }, \"tools\": { \"note_find\": \"always\" } }",
    },
    {
        title: "Turn off Projects",
        description: "Turns off an included extension that is on by default. Restart the host and the desktop app after the change.",
        snippet: "\"disabled_included_extensions\": [\"vera.projects\"]",
    },
    {
        title: "Desktop center tab limit",
        description: "Sets how many center tabs the desktop keeps open outside a project and inside one. Whole numbers from 1 to 16.",
        snippet: "\"desktop\": { \"centerTabs\": { \"max\": 4, \"projectMax\": 1 } }",
    },
    {
        title: "Outrider guided setup",
        description: "Offers Outrider's guided setup in provider setup. It is off by default.",
        snippet: "\"experimental\": { \"outrider_onboarding\": true }",
    },
    {
        title: "Feedback",
        description: "Turns on the Feedback button and the file_feedback tool. Reports are saved on this computer. It is off by default, and a change takes effect after both the host and the desktop restart.",
        snippet: "\"experimental\": { \"feedback\": true }",
    },
];

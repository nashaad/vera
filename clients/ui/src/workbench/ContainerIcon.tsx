import type { ReactElement } from "react";

import type { IconProps } from "../components/Icons.tsx";
import { AgentIcon, ChangesIcon, ChatIcon, DiffIcon, FileIcon, GaugeIcon, GlobeIcon, ListIcon, OutputIcon, PageIcon, QuestionIcon, SessionsIcon, ViewIcon } from "../components/Icons.tsx";

const ICONS: Readonly<Record<string, (props: IconProps) => ReactElement>> = {
    sessions: SessionsIcon,
    output: OutputIcon,
    review: DiffIcon,
    context: GaugeIcon,
    changes: ChangesIcon,
    plan: ListIcon,
    files: FileIcon,
    browser: GlobeIcon,
    chat: ChatIcon,
    subagents: AgentIcon,
    help: QuestionIcon,
    page: PageIcon,
};

// A container names its icon; one this client does not draw gets the generic view icon.
export function ContainerIcon({ name, className }: { readonly name: string; readonly className?: string }) {
    const Draw = ICONS[name] ?? ViewIcon;
    return <Draw {...(className === undefined ? {} : { className })} />;
}

import { itemPicture, type ItemPicture } from "./itemIconChoice.ts";
import arcHealth from "./item-icons/arc-health.svg";
import arc from "./item-icons/arc.svg";
import artifacts from "./item-icons/artifacts.svg";
import browserAnnotate from "./item-icons/browser-annotate.svg";
import btw from "./item-icons/btw.svg";
import budget from "./item-icons/budget.svg";
import builtIn1 from "./item-icons/built-in-1.svg";
import builtIn2 from "./item-icons/built-in-2.svg";
import builtIn3 from "./item-icons/built-in-3.svg";
import builtIn4 from "./item-icons/built-in-4.svg";
import builtIn5 from "./item-icons/built-in-5.svg";
import builtIn6 from "./item-icons/built-in-6.svg";
import builtIn7 from "./item-icons/built-in-7.svg";
import builtIn8 from "./item-icons/built-in-8.svg";
import builtinBrowser from "./item-icons/builtin-browser.svg";
import cache from "./item-icons/cache.svg";
import commandHooks from "./item-icons/command-hooks.svg";
import context from "./item-icons/context.svg";
import createAgent from "./item-icons/create-agent.svg";
import createSkill from "./item-icons/create-skill.svg";
import customize from "./item-icons/customize.svg";
import deepwiki from "./item-icons/deepwiki.svg";
import diff from "./item-icons/diff.svg";
import discover from "./item-icons/discover.svg";
import feedback from "./item-icons/feedback.svg";
import checkDocs from "./item-icons/check-docs.svg";
import wordCount from "./item-icons/word-count.svg";
import desktopTrial from "./item-icons/desktop-trial.svg";
import tripPlanner from "./item-icons/trip-planner.svg";
import releaseNotes from "./item-icons/release-notes.svg";
import weeklyReview from "./item-icons/weekly-review.svg";
import meetingNotes from "./item-icons/meeting-notes.svg";
import publishPost from "./item-icons/publish-post.svg";
import github from "./item-icons/github.svg";
import linear from "./item-icons/linear.svg";
import notion from "./item-icons/notion.svg";
import builtIn9 from "./item-icons/built-in-9.svg";
import help from "./item-icons/help.svg";
import localHtmlPreview from "./item-icons/local-html-preview.svg";
import mcp from "./item-icons/mcp.svg";
import monitor from "./item-icons/monitor.svg";
import notes from "./item-icons/notes.svg";
import projects from "./item-icons/projects.svg";
import reasoningCycle from "./item-icons/reasoning-cycle.svg";
import sessionIdentity from "./item-icons/session-identity.svg";
import slack from "./item-icons/slack.svg";
import veraHelp from "./item-icons/vera-help.svg";
import viewImage from "./item-icons/view-image.svg";
import theme from "./item-icons/theme.svg";
import webSearch from "./item-icons/web-search.svg";
import whiteboard from "./item-icons/whiteboard.svg";

const PICTURE_URLS: Readonly<Record<ItemPicture, string>> = {
    arc,
    "arc-health": arcHealth,
    artifacts,
    "browser-annotate": browserAnnotate,
    btw,
    budget,
    "built-in-1": builtIn1,
    "built-in-2": builtIn2,
    "built-in-3": builtIn3,
    "built-in-4": builtIn4,
    "built-in-5": builtIn5,
    "built-in-6": builtIn6,
    "built-in-7": builtIn7,
    "built-in-8": builtIn8,
    "builtin-browser": builtinBrowser,
    cache,
    "command-hooks": commandHooks,
    context,
    "create-agent": createAgent,
    "create-skill": createSkill,
    customize,
    deepwiki,
    diff,
    discover,
    feedback,
    "check-docs": checkDocs,
    "word-count": wordCount,
    "desktop-trial": desktopTrial,
    "trip-planner": tripPlanner,
    "release-notes": releaseNotes,
    "weekly-review": weeklyReview,
    "meeting-notes": meetingNotes,
    "publish-post": publishPost,
    github,
    linear,
    notion,
    "built-in-9": builtIn9,
    help,
    "local-html-preview": localHtmlPreview,
    mcp,
    monitor,
    notes,
    projects,
    "reasoning-cycle": reasoningCycle,
    "session-identity": sessionIdentity,
    slack,
    "vera-help": veraHelp,
    "view-image": viewImage,
    theme,
    "web-search": webSearch,
    whiteboard,
};

export type ItemIconSize = "row" | "sheet";

interface ItemIconProps {
    readonly name: string;
    readonly size?: ItemIconSize;
    readonly dimmed?: boolean;
}

export function ItemIcon({ name, size = "row", dimmed = false }: ItemIconProps) {
    const url = PICTURE_URLS[itemPicture(name)];
    return (
        <span className={dimmed ? "item-icon dimmed" : "item-icon"} data-size={size}>
            <img src={url} alt="" aria-hidden="true" draggable={false} />
        </span>
    );
}

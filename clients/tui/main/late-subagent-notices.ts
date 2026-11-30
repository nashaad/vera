import type { AgentUpdate } from "../../../src/engine/protocol.ts";
import { clearLateSubagentUpdates, isLateSubagentUpdate } from "../state.ts";
import { resumeTuiTranscriptFollow } from "../transcript-scroll.ts";
import type { TuiRuntime } from "./runtime.ts";
import {
    captureTranscriptScrollAnchor,
    clearTranscriptAnchorPadding,
    snapTranscriptWindowToTail,
    transcriptFollowsBottom,
} from "./transcript-nodes.ts";

export function holdLateSubagentViewport(rt: TuiRuntime, update: AgentUpdate): void {
    if (!isLateSubagentUpdate(rt.state, update)) return;
    if (rt.state.lateSubagentUpdates === undefined && transcriptFollowsBottom(rt)) {
        rt.pendingTranscriptScrollRestore = undefined;
        captureTranscriptScrollAnchor(rt);
        rt.transcript.stickyScroll = false;
    } else if (rt.pendingTranscriptScrollRestore?.atBottom) {
        rt.pendingTranscriptScrollRestore = undefined;
    }
    rt.followTranscriptAfterUiRequest = false;
}

export function resumeLateSubagentFollow(rt: TuiRuntime): void {
    rt.state = clearLateSubagentUpdates(rt.state);
    rt.pendingTranscriptScrollRestore = undefined;
    rt.pendingTranscriptScrollAnchor = undefined;
    rt.transcriptResizeAnchor = undefined;
    clearTranscriptAnchorPadding(rt);
    if (rt.materializedEntryEnd < rt.state.entries.length) {
        snapTranscriptWindowToTail(rt, rt.state.entries);
    } else {
        resumeTuiTranscriptFollow(rt.transcript);
    }
}

export function lateSubagentIndicator(
    pending: { readonly count: number; readonly attention: number } | undefined,
): string | undefined {
    if (pending === undefined) return undefined;
    return `${pending.count} subagent update${pending.count === 1 ? "" : "s"}`
        + " · Ctrl+End to view"
        + (pending.attention === 0 ? "" : ` · ${pending.attention} needs attention`);
}

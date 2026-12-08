// Text handed to a session's composer to edit, such as the prompt a rewind or fork gave back.
// Keyed by agent id; take removes the entry so the text lands once.

const MAX_DRAFTS = 16;

const drafts = new Map<string, string>();
const notices = new Map<string, string>();
const listeners = new Set<(agentId: string) => void>();

export function offerDraft(agentId: string, text: string, notice?: string): void {
    const existing = drafts.get(agentId);
    drafts.delete(agentId);
    drafts.set(agentId, existing === undefined || existing.length === 0 ? text : `${existing}\n${text}`);
    if (notice !== undefined) notices.set(agentId, notice);
    const oldest = drafts.keys().next().value;
    if (drafts.size > MAX_DRAFTS && oldest !== undefined) {
        drafts.delete(oldest);
        notices.delete(oldest);
    }
    for (const listener of listeners) listener(agentId);
}

export function takeDraft(agentId: string): string | undefined {
    const text = drafts.get(agentId);
    drafts.delete(agentId);
    return text;
}

export function takeDraftNotice(agentId: string): string | undefined {
    const notice = notices.get(agentId);
    notices.delete(agentId);
    return notice;
}

export function subscribeDrafts(listener: (agentId: string) => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

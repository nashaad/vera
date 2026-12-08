/** The source a prompt carries when a project coordinator forwards it to a thread. */
export const PROJECT_CHAT_FORWARDED_SOURCE = "project_chat";

/** Another person's words, carried with the prompt they were forwarded from. */
export interface ForwardedPrompt {
    readonly content: string;
    readonly from: string;
    readonly attachmentIds?: readonly string[];
}

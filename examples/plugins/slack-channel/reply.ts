/** Posts with the bot token, to the DM the message came from. */

export interface PostMessageOptions {
    readonly botToken: string;
    readonly channelId: string;
    readonly text: string;
    readonly threadTs?: string;
    /** Test seam. */
    readonly send?: typeof fetch;
}

export async function postMessage(options: PostMessageOptions): Promise<void> {
    const form = new URLSearchParams({
        channel: options.channelId,
        text: options.text,
        ...(options.threadTs === undefined || options.threadTs.length === 0
            ? {}
            : { thread_ts: options.threadTs }),
    });
    const response = await (options.send ?? fetch)(
        "https://slack.com/api/chat.postMessage",
        {
            method: "POST",
            headers: {
                authorization: `Bearer ${options.botToken}`,
                "content-type": "application/x-www-form-urlencoded",
            },
            body: form.toString(),
        },
    );
    if (!response.ok) {
        throw new Error(`chat.postMessage answered HTTP ${response.status}`);
    }
    const body = await response.json() as { ok?: unknown; error?: unknown };
    if (body.ok !== true) {
        throw new Error(
            "chat.postMessage failed"
            + (typeof body.error === "string" ? `: ${body.error}` : ""),
        );
    }
}

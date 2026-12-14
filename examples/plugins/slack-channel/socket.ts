/**
 * The Socket Mode half: open a connection with an app-level token, acknowledge
 * every envelope the way Slack requires, and hand the rest to the gate.
 */

export interface SocketModeOptions {
    readonly url: string;
    readonly onEnvelope: (envelope: unknown) => void;
    readonly onStatus?: (status: string) => void;
}

export interface SocketModeConnection {
    close(): void;
}

/** Asks Slack for a WebSocket URL. `xapp-` tokens are app-level tokens. */
export async function openSocketUrl(
    appToken: string,
    send: typeof fetch = fetch,
): Promise<string> {
    const response = await send("https://slack.com/api/apps.connections.open", {
        method: "POST",
        headers: {
            authorization: `Bearer ${appToken}`,
            "content-type": "application/x-www-form-urlencoded",
        },
    });
    if (!response.ok) {
        throw new Error(
            `apps.connections.open answered HTTP ${response.status}`,
        );
    }
    const body = await response.json() as {
        ok?: unknown;
        url?: unknown;
        error?: unknown;
    };
    if (body.ok !== true || typeof body.url !== "string") {
        throw new Error(
            "apps.connections.open failed"
            + (typeof body.error === "string" ? `: ${body.error}` : ""),
        );
    }
    return body.url;
}

export function connectSocketMode(
    options: SocketModeOptions,
): SocketModeConnection {
    const socket = new WebSocket(options.url);
    let closing = false;
    socket.addEventListener("open", () => options.onStatus?.("open"));
    socket.addEventListener("message", (message) => {
        let envelope: unknown;
        try {
            envelope = JSON.parse(String(message.data));
        } catch {
            return;
        }
        const id = envelopeId(envelope);
        if (id !== undefined) {
            // Slack closes a connection whose envelope is not acknowledged
            // within three seconds, so this goes first.
            socket.send(JSON.stringify({ envelope_id: id }));
        }
        const type = envelopeType(envelope);
        if (type === "hello") {
            options.onStatus?.("hello");
            return;
        }
        if (type === "disconnect") {
            options.onStatus?.("disconnect");
            return;
        }
        options.onEnvelope(envelope);
    });
    socket.addEventListener("close", () => {
        if (!closing) options.onStatus?.("closed");
    });
    socket.addEventListener("error", () => options.onStatus?.("error"));
    return {
        close() {
            closing = true;
            socket.close();
        },
    };
}

function envelopeId(value: unknown): string | undefined {
    if (typeof value !== "object" || value === null) return undefined;
    const id = (value as { envelope_id?: unknown }).envelope_id;
    return typeof id === "string" && id.length > 0 ? id : undefined;
}

function envelopeType(value: unknown): string | undefined {
    if (typeof value !== "object" || value === null) return undefined;
    const type = (value as { type?: unknown }).type;
    return typeof type === "string" ? type : undefined;
}

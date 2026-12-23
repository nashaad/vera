import { useEffect, useState } from "react";

import { BlocksIcon } from "../components/Icons.tsx";
import { OverlaySheet } from "../overlays/OverlaySheet.tsx";
import type { DesktopBridge, SlackBotState } from "../protocol/bridge.ts";

type Report = { readonly ok: boolean; readonly message: string };

/**
 * Vera's own Slack bot identity. This saves the bot and app tokens privately;
 * the sidecar that connects to Slack and receives messages comes later.
 */
export function SlackBotSection({ bridge }: { readonly bridge: DesktopBridge | undefined }) {
    const [state, setState] = useState<SlackBotState | undefined>(undefined);
    const [open, setOpen] = useState(false);
    const [botToken, setBotToken] = useState("");
    const [appToken, setAppToken] = useState("");
    const [busy, setBusy] = useState(false);
    const [report, setReport] = useState<Report | undefined>(undefined);

    useEffect(() => {
        if (bridge === undefined) return undefined;
        let live = true;
        bridge.readSlackBot().then(
            (result) => { if (live) setState(result); },
            () => { if (live) setState({ configured: false }); },
        );
        return () => {
            live = false;
        };
    }, [bridge]);

    async function save(): Promise<void> {
        if (bridge === undefined || busy) return;
        setBusy(true);
        setReport(undefined);
        try {
            const result = await bridge.saveSlackBot(botToken, appToken);
            if (result.ok) {
                setBotToken("");
                setAppToken("");
                setOpen(false);
                setState(await bridge.readSlackBot());
                // The tool is part of the plugin's host extension, so make sure
                // a host started before the install has loaded it.
                const reconnected = await bridge.reconnectWhenIdle();
                setReport(reconnected.ok
                    ? { ok: true, message: "Vera bot tokens saved privately. Vera reconnected; it can post as its bot with the slack_bot_post_message tool. Incoming messages are not connected." }
                    : { ok: false, message: `Saved the Vera bot tokens, but Vera could not reconnect (${reconnected.reason}). Use Reconnect host (Ctrl+P).` });
            } else {
                setReport({ ok: false, message: result.reason });
            }
        } catch {
            setReport({ ok: false, message: "Vera could not save the bot tokens." });
        } finally {
            setBusy(false);
        }
    }

    async function clear(): Promise<void> {
        if (bridge === undefined || busy) return;
        setBusy(true);
        setReport(undefined);
        try {
            const result = await bridge.clearSlackBot();
            if (result.ok) {
                setState({ configured: false });
                setReport({ ok: true, message: result.cleared ? "Removed the Vera bot tokens." : "No Vera bot tokens were saved." });
            } else {
                setReport({ ok: false, message: result.reason });
            }
        } catch {
            setReport({ ok: false, message: "Vera could not remove the bot tokens." });
        } finally {
            setBusy(false);
        }
    }

    const configured = state?.configured === true;
    return (
        <section className="plugin-detail-section">
            <div className="plugin-detail-section-head">
                <h2>Vera bot</h2>
            </div>
            <div className="plugin-bot-row">
                <span className="catalog-tile"><BlocksIcon /></span>
                <span className="plugin-detail-row-body">
                    <strong>Vera bot in Slack</strong>
                    <span>
                        {configured
                            ? `Bot token ending ${state?.botTokenHint ?? "----"} saved. Vera can post as its bot with the slack_bot_post_message tool. Incoming Slack messages are not connected yet.`
                            : "Not set up. Save the Slack app's bot user token and app-level token so Vera can post as its bot; incoming messages will be added later."}
                    </span>
                </span>
                {configured ? (
                    <button type="button" className="ghost-btn" disabled={busy} onClick={() => { void clear(); }}>Remove</button>
                ) : null}
                <button
                    type="button"
                    className={configured ? "ghost-btn" : "catalog-add"}
                    disabled={busy || bridge === undefined}
                    onClick={() => { setOpen(true); }}
                >
                    {configured ? "Update" : "Set up"}
                </button>
            </div>
            {report === undefined ? null : (
                <p className="catalog-note" role="status" data-tone={report.ok ? undefined : "danger"}>{report.message}</p>
            )}
            {open ? (
                <OverlaySheet
                    name="slack-bot"
                    prompt
                    title="Vera bot in Slack"
                    className="plugins-sheet"
                    onClose={busy ? () => undefined : () => { setOpen(false); }}
                    foot={<>
                        <button className="ghost-btn" type="button" disabled={busy} onClick={() => { setOpen(false); }}>Cancel</button>
                        <button className="plugin-try" type="button" disabled={busy || bridge === undefined} onClick={() => { void save(); }}>
                            {busy ? "Saving..." : "Save tokens"}
                        </button>
                    </>}
                >
                    <p className="plugin-sheet-description">
                        From the same Slack app as the Slack tools, add a bot user with the scopes
                        <code> im:history</code>, <code>chat:write</code> and <code>users:read</code>, enable
                        Socket Mode to get an app-level token with <code>connections:write</code>, then install
                        the app. Save both tokens here; Vera keeps them under its home, never in the plugin.
                    </p>
                    <label className="plugin-bot-field">
                        <span>Bot User OAuth Token</span>
                        <input
                            type="password"
                            autoComplete="off"
                            spellCheck={false}
                            placeholder="xoxb-..."
                            value={botToken}
                            onChange={(event) => setBotToken(event.target.value)}
                        />
                    </label>
                    <label className="plugin-bot-field">
                        <span>App-level token</span>
                        <input
                            type="password"
                            autoComplete="off"
                            spellCheck={false}
                            placeholder="xapp-..."
                            value={appToken}
                            onChange={(event) => setAppToken(event.target.value)}
                        />
                    </label>
                    <p className="plugin-note">
                        Saving the tokens lets Vera post as the bot with the slack_bot_post_message tool.
                        It does not start a listener or receive Slack messages; that is a later step.
                    </p>
                </OverlaySheet>
            ) : null}
        </section>
    );
}

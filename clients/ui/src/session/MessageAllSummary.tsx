import type { MessageAllReport } from "./messageAll.ts";

export function MessageAllSummary({ report }: { readonly report: MessageAllReport }) {
    return (
        <div className="message-all-summary" role="status">
            <div>Sent to {report.sent} {report.sent === 1 ? "session" : "sessions"}</div>
            {report.failures.length === 0 ? null : (
                <details>
                    <summary>{report.failures.length} could not take it</summary>
                    <ul>
                        {report.failures.map((failure) => (
                            <li key={failure.sessionId}>{failure.name}: {failure.reason}</li>
                        ))}
                    </ul>
                </details>
            )}
        </div>
    );
}

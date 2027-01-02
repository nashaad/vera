// The window has the feedback bridge only when experimental.feedback is on in config.json.
export function feedbackAvailable(): boolean {
    return globalThis.window?.veraDesktop?.saveFeedback !== undefined;
}

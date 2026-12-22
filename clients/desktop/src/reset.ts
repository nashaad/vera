// Help > Reset Vera shows these steps and does nothing else. The reset moves the Vera home aside, so it runs
// in a terminal after the app has quit.
export const RESET_STEPS_DIALOG = {
    type: "info",
    message: "Reset Vera",
    detail: [
        "To reset Vera:",
        "1. Quit Vera.",
        "2. In a terminal, run: vera reset",
        "",
        "Your chats, settings and logins are moved aside to a folder next to your Vera home, and nothing is deleted. Vera starts fresh.",
    ].join("\n"),
    buttons: ["OK"],
} as const;

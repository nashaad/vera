// Stands in for the app shell in development, so a link reaches the desktop package the way macOS sends it.
// The link named in VERA_TEST_START_LINK arrives first, as a link that started the app would.
const SHELL_KEY = Symbol.for("vera.desktop.shell");
const SHELL_API = 2;

let deliver;
let held = process.env.VERA_TEST_START_LINK || undefined;

globalThis.veraTestSendLink = (link) => {
    if (deliver === undefined) held = link;
    else deliver(link);
};

globalThis[SHELL_KEY] = {
    shellApi: SHELL_API,
    prefix: process.env.VERA_TEST_SHELL_PREFIX,
    hostBuildId: "open-items-trial",
    desktopVersion: "open-items-trial",
    release() {},
    receiveLinks(onLink) {
        deliver = onLink;
        if (held === undefined) return;
        const link = held;
        held = undefined;
        onLink(link);
    },
};

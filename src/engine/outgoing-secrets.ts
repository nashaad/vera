// Looks inside the address or search query of a web call for a secret that is about to leave the machine.
import type { ModelMessage } from "../model/types.ts";
import { redactSecrets } from "../tools/home-secrets.ts";
import { userWordsIn } from "./review-transcript.ts";
import type {
    PermissionMode,
    PermissionOutcome,
    ToolPermissionDecision,
} from "./permissions.ts";

const WEB_OPERATIONS: ReadonlySet<string> = new Set(["web.fetch", "web.download", "web.search"]);
const WEB_TOOLS: ReadonlySet<string> = new Set(["web_fetch", "web_search"]);

const KEY_SHAPES = new RegExp(
    [
        String.raw`-----BEGIN [A-Z ]{0,30}PRIVATE KEY`,
        String.raw`(?<![A-Za-z0-9])(?:${
            [
                "gh[pousr]_[A-Za-z0-9]{20,}",
                "github_pat_[A-Za-z0-9_]{20,}",
                "glpat-[A-Za-z0-9_-]{20,}",
                "npm_[A-Za-z0-9]{30,}",
                "xox[baprs]-[A-Za-z0-9-]{10,}",
                "AKIA[0-9A-Z]{16}",
                "AIza[A-Za-z0-9_-]{35}",
            ].join("|")
        })`,
        String.raw`(?<![\w-])eyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{10,}`,
    ].join("|"),
);
const DASHED_KEY = /(?<![A-Za-z0-9])sk-[\w-]{20,}/g;

// name=value or name: value, as environment files and settings write it.
const ASSIGNMENT = /(?<![\w.-])([A-Za-z][\w-]{2,63})["']?[ \t]{0,3}[=:][ \t]{0,3}["']?([^\s"'`,;()[\]{}<>]{8,512})/g;
const SECRET_NAME = /(?:TOKEN|SECRET|PASSWORD|PASSWD|PASSPHRASE|CREDENTIALS?|(?:API|SECRET|ACCESS|PRIVATE|AUTH|SIGNING|ENCRYPTION)KEY)$/;
// SORT_KEY and CACHE_KEY hold ordinary words, so any other key counts only when its value is long.
const OTHER_KEY_NAME = /KEY$/;
const MIN_OTHER_KEY_LENGTH = 20;
const URL_NAME = /(?:URL|URI|DSN)$/;
const PASSWORD_IN_URL = /^[a-z][a-z0-9+.-]*:\/\/[^\s/:@]*:([^\s/@]{8,})@/i;

const ENCODED_RUN = /[A-Za-z0-9+/_-]{16,}/g;
const HEX = /^(?:[0-9a-fA-F]{2})+$/;
const MAX_DECODED_LAYERS = 2;

/** Says what was found without repeating it, or undefined when the text can go. */
export function findOutgoingSecret(
    input: Readonly<Record<string, unknown>>,
    messages: readonly ModelMessage[],
): string | undefined {
    const outgoing = Object.values(input).filter((value) => typeof value === "string");
    if (outgoing.length === 0) return undefined;
    if (outgoing.flatMap(readableTexts).some((text) => redactSecrets(text) !== text)) {
        return "a secret stored in Vera's home";
    }
    const known = textFromUserAndWeb(messages);
    // An address the user gave, or one a page linked to, carries nothing the session added.
    const added = outgoing.filter((text) => !isAddressIn(known, text));
    if (added.length === 0) return undefined;

    const readable = added.flatMap(readableTexts);
    if (readable.some(hasKeyShape)) return "text shaped like an access key";
    const values = secretValuesRead(messages);
    if (readable.some((text) => values.some((value) => text.includes(value)))) {
        return "a secret value read earlier in this session";
    }
    const hidesText = added.some((text) =>
        encodedRuns(percentDecoded(text)).some((run) => !known.includes(run) && decodedRun(run) !== undefined)
    );
    return hidesText ? "readable text hidden by encoding" : undefined;
}

/** Sends a call that would leave without a check to the check its mode uses for everything else. */
export function withOutgoingSecretCheck(
    permission: ToolPermissionDecision,
    modes: readonly PermissionMode[],
    find: () => string | undefined,
): ToolPermissionDecision {
    const goesToTheWeb = permission.actions.some(({ action }) =>
        action.operation !== undefined && WEB_OPERATIONS.has(action.operation)
    );
    if (!goesToTheWeb || permission.behavior === "deny") return permission;
    const outcome = strictestDefault(modes);
    if (outcome === "allow") return permission;
    const found = find();
    if (found === undefined) return permission;

    const reason = `This request would send ${found} to the web.`;
    if (outcome === "deny") {
        return { behavior: "deny", reason, actions: permission.actions, source: "mode" };
    }
    const reviewerProfile = modes.find((mode) => mode.reviewerProfile !== undefined)?.reviewerProfile;
    if (permission.behavior !== "ask" && outcome === "review" && reviewerProfile !== undefined) {
        return { behavior: "review", reason, reviewerProfile, actions: checkedOnce(permission, "review") };
    }
    return { behavior: "ask", reason, actions: checkedOnce(permission, "ask") };
}

function strictestDefault(modes: readonly PermissionMode[]): PermissionOutcome {
    const order: readonly PermissionOutcome[] = ["deny", "ask", "review", "allow"];
    return order.find((outcome) => modes.some((mode) => mode.defaultOutcome === outcome)) ?? "ask";
}

// No standing approval comes out of this check, because the next request can carry something else.
function checkedOnce(
    permission: ToolPermissionDecision,
    outcome: "review" | "ask",
): ToolPermissionDecision["actions"] {
    return permission.actions.map((decision) => ({
        ...decision,
        action: { ...decision.action, reusable: false },
        outcome,
        rule: "outgoing_secret",
        liftable: false,
    }));
}

function textFromUserAndWeb(messages: readonly ModelMessage[]): string {
    return messages.flatMap((message) => {
        if (message.role === "user") return [userWordsIn(message)];
        // A failed call can repeat the address the session made up, so only pages that loaded count.
        const fromWeb = message.role === "tool_result" && !message.isError && WEB_TOOLS.has(message.toolName);
        return fromWeb ? [textOf(message)] : [];
    }).join("\n");
}

// "https://a.example/x" is not whole inside "https://a.example/xy".
function isAddressIn(known: string, text: string): boolean {
    const trimmed = text.trim();
    if (!/^https?:\/\//i.test(trimmed)) return false;
    for (let at = known.indexOf(trimmed); at !== -1; at = known.indexOf(trimmed, at + 1)) {
        if (!/[\w%&=/+-]/.test(known[at + trimmed.length] ?? " ")) return true;
    }
    return false;
}

function secretValuesRead(messages: readonly ModelMessage[]): readonly string[] {
    const values = new Set<string>();
    for (const message of messages) {
        if (message.role !== "tool_result" || WEB_TOOLS.has(message.toolName)) continue;
        for (const [, name = "", value = ""] of textOf(message).matchAll(ASSIGNMENT)) {
            const secret = secretIn(name.replace(/[_-]/g, "").toUpperCase(), value);
            if (secret !== undefined && looksGenerated(secret)) values.add(secret);
        }
    }
    return [...values];
}

function secretIn(name: string, value: string): string | undefined {
    if (URL_NAME.test(name)) return PASSWORD_IN_URL.exec(value)?.[1];
    if (SECRET_NAME.test(name)) return value;
    return OTHER_KEY_NAME.test(name) && value.length >= MIN_OTHER_KEY_LENGTH ? value : undefined;
}

// Leaves out placeholders and code such as API_KEY=your-key-here.
function looksGenerated(value: string): boolean {
    return /\d/.test(value) && /[A-Za-z]/.test(value);
}

function hasKeyShape(text: string): boolean {
    if (KEY_SHAPES.test(text)) return true;
    // A key has a long unbroken part with digits. "sk-learn-tutorial-for-beginners" does not.
    return (text.match(DASHED_KEY) ?? []).some((key) =>
        key.split(/[-_]/).some((part) => part.length >= 16 && /\d/.test(part))
    );
}

function readableTexts(text: string): readonly string[] {
    const plain = percentDecoded(text);
    return [plain, ...decodedTexts(plain, MAX_DECODED_LAYERS)];
}

function decodedTexts(text: string, layers: number): readonly string[] {
    if (layers === 0) return [];
    return encodedRuns(text).flatMap((run) => {
        const decoded = decodedRun(run);
        return decoded === undefined ? [] : [decoded, ...decodedTexts(decoded, layers - 1)];
    });
}

// A path such as /v1/c2FpbA is one run with its slashes, so each part is tried as well.
function encodedRuns(text: string): readonly string[] {
    const runs = text.match(ENCODED_RUN) ?? [];
    return runs.flatMap((run) => [run, ...run.split("/").filter((part) => part !== run && part.length >= 16)]);
}

function decodedRun(run: string): string | undefined {
    const candidates = [
        ...(HEX.test(run) ? [Buffer.from(run, "hex")] : []),
        Buffer.from(run, "base64"),
    ];
    return candidates.map((bytes) => bytes.toString("utf8")).find(isReadable);
}

function isReadable(text: string): boolean {
    return text.length >= 8 && /[A-Za-z]{2}/.test(text) && !/[^\t\n\r\x20-\x7E\u00A0-\u{FFFC}]/u.test(text);
}

function percentDecoded(text: string): string {
    return text.replace(/(?:%[0-9a-fA-F]{2})+/g, (encoded) => {
        try {
            return decodeURIComponent(encoded);
        } catch {
            return encoded;
        }
    });
}

function textOf(message: ModelMessage): string {
    return message.content.flatMap((block) => block.type === "text" ? [block.text] : []).join("\n");
}

import { expect, test } from "bun:test";
import { transcriptDropEnabled, transcriptDropLabel } from "../../clients/ui/src/session/transcript-drop-label.ts";

function transfer(types: string[], items: Array<{ kind: string; type: string }>): Pick<DataTransfer, "types" | "items"> {
    return { types, items: items as unknown as DataTransferItemList };
}

test("transcript drop feedback is disabled when the session cannot attach", () => {
    expect(transcriptDropEnabled(true, true, false, false, true)).toBe(true);
    expect(transcriptDropEnabled(false, true, false, false, true)).toBe(false);
    expect(transcriptDropEnabled(true, false, false, false, true)).toBe(false);
    expect(transcriptDropEnabled(true, true, true, false, true)).toBe(false);
    expect(transcriptDropEnabled(true, true, false, true, true)).toBe(false);
    expect(transcriptDropEnabled(true, true, false, false, false)).toBe(false);
});

test("transcript drop feedback identifies files and image-only drags", () => {
    expect(transcriptDropLabel(transfer(["text/plain"], [{ kind: "string", type: "text/plain" }]))).toBeUndefined();
    expect(transcriptDropLabel(transfer(["Files"], [{ kind: "file", type: "image/png" }, { kind: "file", type: "image/jpeg" }]))).toBe("Drop images to attach");
    expect(transcriptDropLabel(transfer(["Files"], [{ kind: "file", type: "image/png" }, { kind: "file", type: "text/plain" }]))).toBe("Drop files to attach");
    expect(transcriptDropLabel(transfer(["Files"], []))).toBe("Drop files to attach");
});

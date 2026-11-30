import { expect, test } from "bun:test";
import { decodeTablePipes, encodeTablePipes } from "../src/table-escaping";

test("table pipe escaping round trips backslash runs", () => {
    for (let count = 0; count <= 12; count++) {
        const value = `before ${"\\".repeat(count)}| after`;
        const encoded = `before ${"\\".repeat(count * 2 + 1)}| after`;
        expect(encodeTablePipes(value)).toBe(encoded);
        expect(decodeTablePipes(encoded)).toBe(value);
    }
    const value = "\\not-a-pipe \\# \\] \\\\ tail";
    expect(encodeTablePipes(value)).toBe(value);
    expect(decodeTablePipes(value)).toBe(value);
    expect(decodeTablePipes("\\\\|")).toBe("\\\\|");
});

test("table wiki targets distinguish a label from a literal title pipe", () => {
    expect(encodeTablePipes("[[Crow|label]]")).toBe("[[Crow\\|label]]");
    expect(encodeTablePipes("[[Crow\\|Map]]")).toBe("[[Crow\\\\\\|Map]]");
    expect(decodeTablePipes("[[Crow\\|label]]")).toBe("[[Crow|label]]");
    expect(decodeTablePipes("[[Crow\\\\\\|Map]]")).toBe("[[Crow\\|Map]]");
});

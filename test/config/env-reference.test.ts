import { describe, expect, it } from "bun:test";
import {
    ConfigEnvReferenceError,
    envReferenceName,
    resolveConfigEnvReference,
} from "../../src/config/env-reference.ts";

describe("config environment references", () => {
    it("@core resolves only exact whole-value references", () => {
        const env = { CROW_URL: "https://example.invalid/key", _crow2: "perch" };
        expect(resolveConfigEnvReference("{env:CROW_URL}", "model_feed_url", env))
            .toBe("https://example.invalid/key");
        expect(resolveConfigEnvReference("{env:_crow2}", "hooks[0].argv[1]", env))
            .toBe("perch");
        for (const literal of [
            "Bearer {env:CROW_URL}", "{ENV:CROW_URL}", "{env:2CROW}",
            "{env:}", "{env:CROW_URL", "${CROW_URL}", " {env:CROW_URL}",
        ]) {
            expect(envReferenceName(literal)).toBeUndefined();
            expect(resolveConfigEnvReference(literal, "setting", env)).toBe(literal);
        }
    });

    it("reports missing and empty variables without environment values", () => {
        for (const env of [{}, { CROW_URL: "" }]) {
            try {
                resolveConfigEnvReference("{env:CROW_URL}", "providers.crow.base_url", env);
                throw new Error("expected reference to fail");
            } catch (error) {
                expect(error).toBeInstanceOf(ConfigEnvReferenceError);
                expect(String(error)).toContain("CROW_URL");
                expect(String(error)).toContain("providers.crow.base_url");
            }
        }
    });

    it("does not recursively expand a resolved value", () => {
        expect(resolveConfigEnvReference("{env:OUTER}", "setting", {
            OUTER: "{env:INNER}",
            INNER: "secret",
        })).toBe("{env:INNER}");
    });
});

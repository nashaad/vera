import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

test("destination picker marks and reveals keyboard focus inside the branch scroller", () => {
    const picker = readFileSync(new URL("../../clients/ui/src/session/DestinationPicker.tsx", import.meta.url), "utf8");
    const styles = readFileSync(new URL("../../clients/ui/src/styles/changes.css", import.meta.url), "utf8");
    expect(picker).toContain('className="changes-branch-row menu-item"');
    expect(picker).toContain("data-focused={index === current}");
    expect(picker).toContain('scrollIntoView({ block: "nearest" })');
    expect(styles.match(/\.changes-branch-list\s*\{[^}]*overflow:\s*auto/s)).not.toBeNull();
    expect(styles.match(/\.changes-destination-menu\s*\{[^}]*overflow:\s*auto/s)).toBeNull();
});

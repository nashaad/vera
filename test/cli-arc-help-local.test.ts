import { expect, test } from "bun:test";
import { renderCommandHelp } from "../clients/cli/help.ts";

test("Arc help describes local store status", () => {
    const help = renderCommandHelp("arc", 160);
    expect(help).toContain("Show the Arc store status");
    expect(help).not.toContain("link status");
    expect(help).toContain("docs/arc.md");
});

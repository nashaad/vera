import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

export function checkBuildPaths(output: string, checkout: string): void {
    const needle = Buffer.from(checkout);
    function visit(directory: string): void {
        for (const entry of readdirSync(directory, { withFileTypes: true })) {
            const path = join(directory, entry.name);
            if (entry.isDirectory()) visit(path);
            else if (entry.isFile() && /\.(?:cjs|js|html)$/.test(entry.name) && readFileSync(path).includes(needle)) {
                throw new Error(`Desktop output ${relative(output, path)} contains the absolute checkout path ${checkout}`);
            }
        }
    }
    visit(output);
}

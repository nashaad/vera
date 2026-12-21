import { mkdirSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";

const OUT_DIR = join(import.meta.dir, "..", "out");
const created: string[] = [];

export function scratchPath(name: string): string {
  mkdirSync(OUT_DIR, { recursive: true });
  const path = join(OUT_DIR, `test-${name}-${crypto.randomUUID()}.sqlite`);
  created.push(path);
  return path;
}

export function removeScratchFiles(): void {
  for (const path of created.splice(0)) {
    for (const suffix of ["", "-wal", "-shm"]) {
      if (existsSync(path + suffix)) {
        rmSync(path + suffix);
      }
    }
  }
}

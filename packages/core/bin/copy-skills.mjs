// prepublishOnly: flattens every SDK's SKILL.md into packages/core/skills/<sdk>/SKILL.md so
// the published package carries them all (the repository layout is not published).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SDKS } from "./skill-installer.mjs";

const core = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repo = path.resolve(core, "../..");
fs.rmSync(path.join(core, "skills"), { recursive: true, force: true });
for (const entry of SDKS) {
  const target = path.join(core, "skills", entry.sdk, "SKILL.md");
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(path.join(repo, entry.source), target);
}
console.log(`Copied ${SDKS.length} skills into packages/core/skills/.`);

#!/usr/bin/env node
// npx i18n-keyless-core init [--sdk react,rails] [--check] [--no-agents-md] [--dir path]
import path from "node:path";
import { installSkills, SDKS } from "./skill-installer.mjs";

const HELP = `Usage: npx i18n-keyless-core init [options]

Copies the i18n-keyless agent skill of your SDK to .claude/skills/<name>/SKILL.md and
.agents/skills/<name>/SKILL.md, and adds one line to AGENTS.md / CLAUDE.md so coding agents
read it. Run it again after an upgrade to refresh the copies.

Options:
  --sdk <list>      ${SDKS.map((s) => s.sdk).join(", ")} (comma-separated). Default: detected
                    from package.json, composer.json, Gemfile, pubspec.yaml, go.mod, ...
  --dir <path>      The project root. Default: the current directory.
  --check           Write nothing; exit 1 if a copy or the line is missing or stale.
  --no-agents-md    Do not touch AGENTS.md or CLAUDE.md.
`;

const args = process.argv.slice(2);
const command = args[0];
if (!command || command === "--help" || command === "-h" || !["init", "skill"].includes(command)) {
  process.stdout.write(HELP);
  process.exit(command && !["--help", "-h"].includes(command) ? 1 : 0);
}

function option(name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

try {
  const check = args.includes("--check");
  const report = installSkills({
    cwd: path.resolve(option("--dir") ?? process.cwd()),
    sdks: option("--sdk")?.split(",").map((s) => s.trim()).filter(Boolean),
    check,
    agentsMd: !args.includes("--no-agents-md"),
  });
  for (const change of report.changes) {
    const verb = check && change.status !== "unchanged" ? `would be ${change.status}` : change.status;
    process.stdout.write(`${verb.padEnd(18)} ${path.relative(process.cwd(), change.file) || change.file}\n`);
  }
  const stale = report.changes.some((c) => c.status !== "unchanged");
  if (check && stale) {
    process.stdout.write("\nRun `npx i18n-keyless-core init` to update.\n");
    process.exit(1);
  }
  process.stdout.write(`\ni18n-keyless skill (${report.sdks.join(", ")}) ${check ? "is up to date" : "installed"}.\n`);
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exit(1);
}

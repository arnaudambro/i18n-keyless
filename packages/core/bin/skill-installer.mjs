// Installs the i18n-keyless agent skill into a project, where coding agents look for it.
//
// A SKILL.md inside node_modules is never read: Claude Code reads `.claude/skills/`, and
// other agents read `.agents/skills/` and `AGENTS.md`. This copies the skill of the SDK the
// project uses into both folders, and adds one pointer line to AGENTS.md / CLAUDE.md.
// Idempotent: a second run changes nothing; after an SDK upgrade it refreshes the copies.
//
// Plain ESM with no dependency, so it runs straight from the published package.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** The published package root (`node_modules/i18n-keyless-core`), or `packages/core` in the repo. */
const PACKAGE_ROOT = path.resolve(HERE, "..");

/**
 * One entry per SDK: where its SKILL.md lives in the repository (and, flattened, under
 * `skills/` in the published core package), and how to recognise a project that uses it.
 */
export const SDKS = [
  { sdk: "react", source: "skills/i18n-keyless/SKILL.md", detect: npmDep("i18n-keyless-react") },
  { sdk: "node", source: "skills/i18n-keyless/SKILL.md", detect: npmDep("i18n-keyless-node") },
  { sdk: "vue", source: "packages/vue/SKILL.md", detect: npmDep("i18n-keyless-vue") },
  { sdk: "angular", source: "packages/angular/SKILL.md", detect: npmDep("i18n-keyless-angular") },
  { sdk: "browser", source: "packages/browser/SKILL.md", detect: npmDep("i18n-keyless-browser") },
  { sdk: "laravel", source: "ports/laravel/SKILL.md", detect: fileHas(["composer.json"], "i18n-keyless/laravel") },
  { sdk: "rails", source: "ports/rails/SKILL.md", detect: fileHas(["Gemfile"], "i18n-keyless-rails") },
  { sdk: "flutter", source: "ports/flutter/SKILL.md", detect: fileHas(["pubspec.yaml"], "i18n_keyless") },
  {
    sdk: "python",
    source: "ports/python/SKILL.md",
    detect: fileHas(["pyproject.toml", "requirements.txt", "setup.cfg", "setup.py", "Pipfile"], /i18n[-_]keyless/),
  },
  { sdk: "go", source: "ports/go/SKILL.md", detect: fileHas(["go.mod"], "github.com/arnaudambro/i18n-keyless/ports/go") },
  { sdk: "swift", source: "ports/swift/SKILL.md", detect: fileHas(["Package.swift"], /i18n-keyless-swift|I18nKeyless/) },
  {
    sdk: "kotlin",
    source: "ports/kotlin/SKILL.md",
    detect: fileHas(["build.gradle.kts", "build.gradle", "app/build.gradle.kts", "app/build.gradle"], "i18n-keyless-kotlin"),
  },
];

/** The line every AGENTS.md / CLAUDE.md gets. The prefix is how an existing line is found. */
export const POINTER_PREFIX = "i18n uses i18n-keyless:";
export function pointerLine(skillNames) {
  const paths = skillNames.map((name) => `.agents/skills/${name}/SKILL.md`).join(" and ");
  return `${POINTER_PREFIX} read ${paths} before working on or judging translations.`;
}

function npmDep(name) {
  return (cwd) => {
    const file = path.join(cwd, "package.json");
    if (!fs.existsSync(file)) return false;
    try {
      const pkg = JSON.parse(fs.readFileSync(file, "utf8"));
      return [pkg.dependencies, pkg.devDependencies, pkg.peerDependencies].some((deps) => deps && name in deps);
    } catch {
      return false;
    }
  };
}

function fileHas(files, needle) {
  return (cwd) =>
    files.some((f) => {
      const file = path.join(cwd, f);
      if (!fs.existsSync(file)) return false;
      const text = fs.readFileSync(file, "utf8");
      return typeof needle === "string" ? text.includes(needle) : needle.test(text);
    });
}

/** The skill file for an SDK: the published flat copy first, then the repository layout. */
export function skillSourceFor(entry) {
  const candidates = [
    path.join(PACKAGE_ROOT, "skills", entry.sdk, "SKILL.md"),
    path.resolve(PACKAGE_ROOT, "../..", entry.source),
  ];
  const found = candidates.find((file) => fs.existsSync(file));
  if (!found) throw new Error(`The skill of "${entry.sdk}" is not in this package (looked in ${candidates.join(", ")}).`);
  return found;
}

/** The `name:` of a SKILL.md frontmatter: the folder the Agent Skills format expects. */
export function skillName(text) {
  const name = /^---\n[\s\S]*?^name:\s*(\S+)\s*$/m.exec(text)?.[1];
  if (!name) throw new Error("SKILL.md has no name in its frontmatter.");
  return name;
}

/** The SDKs a project uses, read from its manifest files. */
export function detectSdks(cwd) {
  return SDKS.filter((entry) => entry.detect(cwd)).map((entry) => entry.sdk);
}

function writeIfChanged(file, content, check, changes) {
  const current = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
  if (current === content) {
    changes.push({ file, status: "unchanged" });
    return;
  }
  changes.push({ file, status: current === null ? "created" : "updated" });
  if (check) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

/** Adds the pointer line, or replaces an older one; never adds a second. */
export function withPointer(text, line) {
  const lines = text.split("\n");
  const index = lines.findIndex((l) => l.trim().startsWith(POINTER_PREFIX));
  if (index >= 0) {
    lines[index] = line;
    return lines.join("\n");
  }
  const body = text.length === 0 ? "" : text.endsWith("\n") ? text : `${text}\n`;
  return `${body}${body.length > 0 && !body.endsWith("\n\n") ? "\n" : ""}${line}\n`;
}

/**
 * Copies the skill(s) and writes the pointer line.
 *
 * @param {{ cwd: string, sdks?: string[], check?: boolean, agentsMd?: boolean }} options
 *   `sdks` overrides detection; `check` reports what would change and writes nothing;
 *   `agentsMd: false` leaves AGENTS.md and CLAUDE.md alone.
 * @returns {{ sdks: string[], skills: string[], changes: { file: string, status: string }[] }}
 */
export function installSkills({ cwd, sdks, check = false, agentsMd = true }) {
  const chosen = sdks && sdks.length > 0 ? sdks : detectSdks(cwd);
  if (chosen.length === 0) {
    throw new Error(
      `No i18n-keyless SDK found in ${cwd}. Install one first, or name it: --sdk ${SDKS.map((s) => s.sdk).join("|")}`,
    );
  }
  const changes = [];
  const skills = [];
  for (const sdk of chosen) {
    const entry = SDKS.find((s) => s.sdk === sdk);
    if (!entry) throw new Error(`Unknown SDK "${sdk}". Known: ${SDKS.map((s) => s.sdk).join(", ")}`);
    const text = fs.readFileSync(skillSourceFor(entry), "utf8");
    const name = skillName(text);
    if (skills.includes(name)) continue; // react and node share one skill
    skills.push(name);
    for (const root of [".claude/skills", ".agents/skills"]) {
      writeIfChanged(path.join(cwd, root, name, "SKILL.md"), text, check, changes);
    }
  }

  if (agentsMd) {
    const line = pointerLine(skills);
    const targets = ["AGENTS.md", "CLAUDE.md"].filter((f) => fs.existsSync(path.join(cwd, f)));
    // No instruction file at all: AGENTS.md is the one every agent reads (Claude Code reads
    // the copy in .claude/skills on its own).
    if (targets.length === 0) targets.push("AGENTS.md");
    for (const target of targets) {
      const file = path.join(cwd, target);
      // Read at the moment of writing: CLAUDE.md is often a symlink to AGENTS.md, and the
      // first write already put the line in.
      const current = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
      writeIfChanged(file, withPointer(current, line), check, changes);
    }
  }

  return { sdks: chosen, skills, changes };
}

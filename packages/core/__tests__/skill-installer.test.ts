import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
// @ts-expect-error plain ESM without types: it ships as-is in the package's bin/.
import { installSkills, POINTER_PREFIX, SDKS, skillName, skillSourceFor, withPointer } from "../bin/skill-installer.mjs";

const BIN = path.resolve(__dirname, "../bin/i18n-keyless-core.mjs");
const REPO = path.resolve(__dirname, "../../..");

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ik-skill-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function write(file: string, text: string) {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
}
const read = (file: string) => fs.readFileSync(path.join(dir, file), "utf8");
const statuses = (report: { changes: { file: string; status: string }[] }) =>
  report.changes.map((c) => `${c.status} ${path.relative(dir, c.file)}`);

describe("npx i18n-keyless-core init", () => {
  it("copies the react skill to .claude and .agents and creates AGENTS.md with one pointer line", () => {
    write("package.json", JSON.stringify({ dependencies: { "i18n-keyless-react": "^3.9.0" } }));
    const report = installSkills({ cwd: dir });

    expect(report.skills).toEqual(["i18n-keyless"]);
    expect(statuses(report)).toEqual([
      "created .claude/skills/i18n-keyless/SKILL.md",
      "created .agents/skills/i18n-keyless/SKILL.md",
      "created AGENTS.md",
    ]);
    const source = fs.readFileSync(path.join(REPO, "skills/i18n-keyless/SKILL.md"), "utf8");
    expect(read(".claude/skills/i18n-keyless/SKILL.md")).toBe(source);
    expect(read("AGENTS.md")).toBe(
      "i18n uses i18n-keyless: read .agents/skills/i18n-keyless/SKILL.md before working on or judging translations.\n",
    );
  });

  it("is idempotent: a second run changes nothing and never duplicates the line", () => {
    write("package.json", JSON.stringify({ dependencies: { "i18n-keyless-node": "3.9.0" } }));
    write("CLAUDE.md", "# My project\n\nRules.\n");
    installSkills({ cwd: dir });
    const second = installSkills({ cwd: dir });

    expect(second.changes.every((c) => c.status === "unchanged")).toBe(true);
    expect(read("CLAUDE.md").split(POINTER_PREFIX)).toHaveLength(2);
    expect(read("CLAUDE.md").startsWith("# My project\n\nRules.\n\n")).toBe(true);
    // CLAUDE.md existed, AGENTS.md did not: only the existing file is touched.
    expect(fs.existsSync(path.join(dir, "AGENTS.md"))).toBe(false);
  });

  it("refreshes a stale copy and an old pointer line in place", () => {
    write("package.json", JSON.stringify({ devDependencies: { "i18n-keyless-vue": "3.0.0" } }));
    write(".claude/skills/i18n-keyless-vue/SKILL.md", "old");
    write("AGENTS.md", "intro\ni18n uses i18n-keyless: read something else.\noutro\n");
    const report = installSkills({ cwd: dir });

    expect(statuses(report)).toContain("updated .claude/skills/i18n-keyless-vue/SKILL.md");
    expect(read("AGENTS.md")).toBe(
      "intro\ni18n uses i18n-keyless: read .agents/skills/i18n-keyless-vue/SKILL.md before working on or judging translations.\noutro\n",
    );
  });

  it("detects the ports from their manifests", () => {
    write("Gemfile", "gem 'i18n-keyless-rails'\n");
    write("go.mod", "require github.com/arnaudambro/i18n-keyless/ports/go/v3 v3.9.0\n");
    const report = installSkills({ cwd: dir, check: true });
    expect(report.sdks).toEqual(["rails", "go"]);
    expect(report.skills).toEqual(["i18n-keyless-rails", "i18n-keyless-go"]);
    expect(read("Gemfile")).toBe("gem 'i18n-keyless-rails'\n");
    expect(fs.existsSync(path.join(dir, ".claude"))).toBe(false); // --check writes nothing
  });

  it("refuses a project with no SDK, naming the --sdk option", () => {
    expect(() => installSkills({ cwd: dir })).toThrow(/--sdk/);
  });

  it("every SDK has a skill whose name the folder can carry", () => {
    for (const entry of SDKS) {
      const name = skillName(fs.readFileSync(skillSourceFor(entry), "utf8"));
      expect(name).toMatch(/^i18n-keyless(-[a-z]+)?$/);
    }
  });

  it("withPointer appends after a blank line and replaces rather than duplicates", () => {
    expect(withPointer("", "L")).toBe("L\n");
    expect(withPointer("a", "L")).toBe("a\n\nL\n");
    expect(withPointer(`a\n${POINTER_PREFIX} x\n`, "L")).toBe("a\nL\n");
  });

  it("the bin runs, and --check exits 1 until init has run", () => {
    write("package.json", JSON.stringify({ dependencies: { "i18n-keyless-browser": "3.9.0" } }));
    expect(() => execFileSync("node", [BIN, "init", "--check", "--dir", dir], { stdio: "pipe" })).toThrow();
    execFileSync("node", [BIN, "init", "--dir", dir], { stdio: "pipe" });
    const out = execFileSync("node", [BIN, "init", "--check", "--dir", dir], { encoding: "utf8" });
    expect(out).toContain("is up to date");
  });
});

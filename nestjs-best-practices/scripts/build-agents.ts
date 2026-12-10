#!/usr/bin/env bun
// Builds AGENTS.md, the compiled copy of this skill's rules.
//
//   bun nestjs-best-practices/scripts/build-agents.ts          write AGENTS.md
//   bun nestjs-best-practices/scripts/build-agents.ts --check  exit 1 when AGENTS.md is out of date
//
// Sections, their order and their impact come from the category table in SKILL.md. Each rule file in rules/ goes into
// the section whose prefix its file name starts with, in file-name order. The output has no run date, so building
// twice gives the same file. Bump VERSION and RELEASED when the rules change.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const VERSION = "1.2.0";
const RELEASED = "December 2026";

const SKILL_DIR = join(import.meta.dir, "..");
const RULES_DIR = join(SKILL_DIR, "rules");
const OUTPUT = join(SKILL_DIR, "AGENTS.md");

interface Section {
  number: number;
  name: string;
  impact: string;
  prefix: string;
}

interface Rule {
  file: string;
  title: string;
  impact: string;
  impactDescription: string;
  body: string;
}

function fail(message: string): never {
  console.error(`build-agents: ${message}`);
  process.exit(1);
}

// Rows of the SKILL.md table: | 2 | Reliability & Async Flows | CRITICAL | `rel-` |
function readSections(): Section[] {
  const skill = readFileSync(join(SKILL_DIR, "SKILL.md"), "utf8");
  const sections: Section[] = [];
  for (const row of skill.matchAll(/^\| (\d+) \| (.+?) \| (.+?) \| `([a-z]+-)` \|$/gm)) {
    sections.push({ number: Number(row[1]), name: row[2], impact: row[3], prefix: row[4] });
  }
  if (sections.length === 0) fail("no category table found in SKILL.md");
  sections.forEach((section, index) => {
    if (section.number !== index + 1) fail(`category "${section.name}" is numbered ${section.number}, expected ${index + 1}`);
  });
  return sections;
}

function readRule(file: string): Rule {
  const text = readFileSync(join(RULES_DIR, file), "utf8");
  const parts = /^---\n([\s\S]*?)\n---\n\n## (.*)\n\n([\s\S]*)$/.exec(text);
  if (parts === null) fail(`${file}: expected front matter, a blank line, then "## <title>"`);
  const meta = new Map<string, string>();
  for (const line of parts[1].split("\n")) {
    const at = line.indexOf(": ");
    if (at > 0) meta.set(line.slice(0, at), line.slice(at + 2));
  }
  const field = (name: string): string => meta.get(name) ?? fail(`${file}: front matter has no "${name}"`);
  if (parts[2] !== field("title")) fail(`${file}: the heading does not match the front matter title`);
  // Links between rule files are relative to rules/; AGENTS.md sits one folder up.
  const body = parts[3].replace(/\]\((?!https?:|rules\/|#)([a-z0-9-]+\.md)\)/g, "](rules/$1)").trimEnd();
  return { file, title: field("title"), impact: field("impact"), impactDescription: field("impactDescription"), body };
}

// The anchor GitHub gives a heading: lower case, punctuation dropped, each space a hyphen.
function anchor(heading: string): string {
  return heading
    .toLowerCase()
    .replace(/[^a-z0-9 _-]/g, "")
    .replace(/ /g, "-");
}

function build(): string {
  const sections = readSections();
  const files = readdirSync(RULES_DIR).filter((file) => file.endsWith(".md")).sort();
  const grouped = sections.map((section) => ({
    section,
    rules: files.filter((file) => file.startsWith(section.prefix)).map(readRule),
  }));
  const placed = grouped.reduce((count, group) => count + group.rules.length, 0);
  if (placed !== files.length) {
    const known = sections.map((section) => section.prefix);
    const strays = files.filter((file) => !known.some((prefix) => file.startsWith(prefix)));
    fail(`rule files with no category in SKILL.md: ${strays.join(", ")}`);
  }

  const critical = sections.filter((section) => section.impact === "CRITICAL").map((section) => section.name.toLowerCase());
  const last = sections[sections.length - 1].name;
  const out: string[] = [
    "# NestJS Best Practices",
    "",
    `**Version ${VERSION}**`,
    "NestJS Best Practices",
    RELEASED,
    "",
    "> **Note:**",
    "> This document is mainly for agents and LLMs to follow when maintaining,",
    "> generating, or refactoring NestJS codebases. Humans may also find it",
    "> useful, but guidance here is optimized for automation and consistency",
    "> by AI-assisted workflows.",
    "",
    "---",
    "",
    "## Abstract",
    "",
    `Comprehensive best practices and architecture guide for NestJS applications, designed for AI agents and LLMs. Contains ${files.length} rules across ${sections.length} categories, in the order of their priority, from critical (${critical.join(", ")}) to ${last}. Each rule explains why it matters and compares incorrect and correct implementations, to guide automated refactoring and code generation.`,
    "",
    "---",
    "",
    "## Table of Contents",
    "",
  ];
  for (const { section, rules } of grouped) {
    const heading = `${section.number}. ${section.name}`;
    out.push(`${section.number}. [${section.name}](#${anchor(heading)}) — **${section.impact}**`);
    rules.forEach((rule, index) => {
      const number = `${section.number}.${index + 1}`;
      out.push(`   - ${number} [${rule.title}](#${anchor(`${number} ${rule.title}`)})`);
    });
  }
  for (const { section, rules } of grouped) {
    out.push("", "---", "", `## ${section.number}. ${section.name}`, "", `**Section Impact: ${section.impact}**`);
    rules.forEach((rule, index) => {
      if (index > 0) out.push("", "---");
      out.push("", `### ${section.number}.${index + 1} ${rule.title}`, "", `**Impact: ${rule.impact}** — ${rule.impactDescription}`, "", rule.body);
    });
  }
  out.push(
    "",
    "---",
    "",
    "## References",
    "",
    "- https://docs.nestjs.com",
    "- https://github.com/nestjs/nest",
    "- https://typeorm.io",
    "- https://github.com/typestack/class-validator",
    "- https://github.com/goldbergyoni/nodebestpractices",
    "",
    "---",
    "",
    `*Generated by scripts/build-agents.ts from SKILL.md and rules/ (version ${VERSION}, ${RELEASED})*`,
    "",
  );
  return out.join("\n");
}

const built = build();
if (process.argv.includes("--check")) {
  const current = readFileSync(OUTPUT, "utf8");
  if (current !== built) fail("AGENTS.md is out of date; run bun nestjs-best-practices/scripts/build-agents.ts");
  console.log("ok: AGENTS.md is up to date");
} else {
  writeFileSync(OUTPUT, built);
  console.log(`wrote AGENTS.md: ${built.split("\n").length} lines`);
}

import "dotenv/config";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";

import { inArray, sql } from "drizzle-orm";

import { db, closeDatabase } from "../src/lib/db";
import { jobs } from "../src/lib/db/schema";
import type { RoleFamily } from "../src/lib/radar/constants";
import { classifyRelevance, professionalPriority, professionalScore } from "../src/lib/radar/relevance";

after(async () => { if (process.env.DATABASE_URL) await closeDatabase(); });

test("SQL and pure TypeScript agree on score and priority for representative inputs", { skip: !process.env.DATABASE_URL }, async () => {
  const cases: { title: string; description: string | null; roleFamily: RoleFamily }[] = [
    { title: "JUNIOR SOFTWARE ENGINEER", description: "Develop React web applications and APIs with TypeScript and PostgreSQL.", roleFamily: "software_engineering" },
    { title: "Junior Software Engineer – Lisboa", description: "Develop React web applications\nand APIs with TypeScript.", roleFamily: "software_engineering" },
    { title: "Staff / Principal Software Engineer", description: "Build React web applications and APIs.", roleFamily: "software_engineering" },
    { title: "Software Engineer II", description: "Build software services; 2026 releases serve 8 million users.", roleFamily: "software_engineering" },
    { title: "Sales Development Representative", description: "Build a customer pipeline. SQL and APIs are a bonus.", roleFamily: "other" },
    { title: "Developer Experience Engineer", description: "<div>Build <b>web</b> applications, APIs &amp; developer tools.</div>", roleFamily: "other" },
    { title: "Product Security Engineer", description: "<p>Build and maintain software services and APIs</p><p>Preferred: 7 years of experience</p>", roleFamily: "other" },
    { title: "Software Engineer", description: "<p>Build React applications.</p><p>At least 7 years of experience.</p>", roleFamily: "software_engineering" },
    { title: "Software Engineer", description: "Build apps.\nNice to have: 7 years of experience.", roleFamily: "software_engineering" },
    { title: "Software Engineer", description: "<p>Build APIs&nbsp;and web software</p>", roleFamily: "other" },
    { title: "Software Engineer", description: null, roleFamily: "software_engineering" },
    { title: "Software Engineer", description: "<div>".repeat(100), roleFamily: "software_engineering" },
    { title: "Sénior software engineer", description: "Develop software services and React web apps.", roleFamily: "software_engineering" },
  ];
  for (const input of cases) {
    const [row] = await db.execute(sql`
      select ${professionalScore} as score, ${professionalPriority} as priority
      from (values (${input.title}, ${input.description}, ${input.roleFamily}::role_family))
        as "jobs"("title", "description", "role_family")
    `) as unknown as { score: number; priority: number }[];
    const expected = classifyRelevance(input);
    assert.equal(row.score, expected.score, input.title + ": score");
    assert.equal(row.priority, { high: 0, review: 1, low: 2 }[expected.priority], input.title + ": priority");
  }
});

test("SQL matches TypeScript for every independent real validation ID", { skip: !process.env.DATABASE_URL }, async () => {
  const ids = readFileSync("test/fixtures/radar-validation.tsv", "utf8").trim()
    .split("\n").slice(1).map((line) => line.split("\t")[0]);
  const rows = await db.select({
    id: jobs.id, title: jobs.title, description: jobs.description,
    roleFamily: jobs.roleFamily, score: professionalScore, priority: professionalPriority,
  }).from(jobs).where(inArray(jobs.id, ids));
  assert.equal(rows.length, ids.length);
  for (const row of rows) {
    const ts = classifyRelevance(row);
    assert.equal(row.score, ts.score, `${row.id}: ${row.title}`);
    assert.equal(row.priority, { high: 0, review: 1, low: 2 }[ts.priority], row.id);
  }
});

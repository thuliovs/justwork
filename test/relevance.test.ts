import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { classifyRelevance } from "../src/lib/radar/relevance";

const audit = readFileSync("test/fixtures/radar-audit.tsv", "utf8");
const has = (id: string, label: string) =>
  audit.split("\n").some((line) => line.startsWith(`${id}\t${label}\t`));

test("audited real IDs stay anchored to independent human labels", () => {
  assert.ok(has("35caead9-4188-49c0-9ad7-c1f76dd5ba73", "negative"));
  assert.ok(has("7856a4fa-ed22-486f-b83f-c0b7a3fa41f3", "positive"));
  assert.ok(has("a2f7c862-9bbd-462f-b7b8-198a6e2938f6", "positive"));
  assert.ok(has("0c587a96-fa2b-4b15-8c83-1ed107fe8b19", "ambiguous"));
  assert.ok(audit.trim().split("\n").length >= 61);
});

const description = "Build and maintain web applications and APIs with TypeScript React and PostgreSQL for customers. Develop product features and integrate external services with the engineering team.";

test("engineering outranks geographically eligible sales and support", () => {
  const sales = classifyRelevance({ title: "Sales Development Representative", roleFamily: "other", description: `Software API SQL ${description}` });
  const junior = classifyRelevance({ title: "Junior Software Developer", roleFamily: "software_engineering", description });
  const fullstack = classifyRelevance({ title: "Full-Stack Engineer", roleFamily: "fullstack", description });
  const support = classifyRelevance({ title: "Support Engineer (EMEA)", roleFamily: "other", description });
  assert.equal(sales.priority, "low");
  assert.equal(support.priority, "low");
  assert.equal(junior.priority, "high");
  assert.equal(fullstack.priority, "high");
  assert.ok(junior.score > sales.score);
});

test("other with genuine development is recoverable, manager and staff are not top priority", () => {
  assert.notEqual(classifyRelevance({ title: "Enterprise Applications Developer", roleFamily: "other", description }).priority, "low");
  assert.equal(classifyRelevance({ title: "Engineering Manager - Data API", roleFamily: "other", description }).priority, "low");
  assert.equal(classifyRelevance({ title: "Staff Software Engineer", roleFamily: "software_engineering", description }).priority, "low");
});

test("Engineer II is not Staff, incomplete evidence cannot produce high fit", () => {
  assert.equal(classifyRelevance({ title: "Software Engineer II", roleFamily: "software_engineering", description }).priority, "high");
  assert.notEqual(classifyRelevance({ title: "Software Engineer", roleFamily: "software_engineering" }).priority, "high");
  assert.equal(classifyRelevance({ title: "Software Engineer", roleFamily: "software_engineering", description: "At least 7 years of professional experience. Build web applications with React." }).priority, "low");
  assert.notEqual(classifyRelevance({ title: "Software Engineer", roleFamily: "software_engineering", description: `${description} Nice to have: 7 years of experience.` }).priority, "low");
  assert.equal(classifyRelevance({ title: "Software Engineer", roleFamily: "software_engineering", description: `${description} Our product serves 8 million users in 2026.` }).priority, "high");
});

import "dotenv/config";
import { readFileSync } from "node:fs";

import { inArray, sql } from "drizzle-orm";

import { closeDatabase, db } from "../src/lib/db";
import { jobs } from "../src/lib/db/schema";
import { listRadarJobs } from "../src/lib/radar/repository";
import { professionalPriority, professionalScore, classifyRelevance } from "../src/lib/radar/relevance";

type Label = { id: string; stratum: string; professional: string; seniority: string; geo: string; reason: string };
const labels: Label[] = readFileSync("test/fixtures/radar-validation.tsv", "utf8").trim()
  .split("\n").slice(1).map((line) => {
    const [id, stratum, professional, seniority, geo, reason] = line.split("\t");
    return { id, stratum, professional, seniority, geo, reason };
  });
async function main() {
  const rows = await db.select({
    id: jobs.id, title: jobs.title, description: jobs.description,
    roleFamily: jobs.roleFamily, eligibility: jobs.eligibility,
    score: professionalScore, priority: professionalPriority,
  }).from(jobs).where(inArray(jobs.id, labels.map((item) => item.id)));
  if (rows.length !== labels.length) throw new Error(`IDs ausentes: ${rows.length}/${labels.length}`);
  const queue = await listRadarJobs({ page: 1, includeAll: false }, { pageSize: 4000 });
  const positions = new Map(queue.items.map((row, i) => [row.id, i + 1]));
  const comparisons = labels.map((label) => {
    const job = rows.find((row) => row.id === label.id)!;
    const relevance = classifyRelevance(job);
    return { ...label, title: job.title, position: positions.get(label.id) ?? null,
      sqlPriority: job.priority, sqlScore: job.score, tsPriority: relevance.priority, tsScore: relevance.score,
      eligible: job.eligibility };
  });
  const count = (items: typeof comparisons, prop: "professional", value: string) =>
    items.filter((x) => x[prop] === value).length;
  for (const [name, group] of [
    ["development", comparisons.filter((x) => x.stratum !== "random" && x.stratum !== "eligible-random")],
    ["random", comparisons.filter((x) => x.stratum === "random" || x.stratum === "eligible-random")],
    ["all", comparisons],
  ] as const) {
    const ranked = group.filter((x) => x.position !== null).sort((a, b) => a.position! - b.position!);
    const positives = group.filter((x) => x.professional === "yes" && x.seniority !== "staff" && x.seniority !== "stretch" && x.seniority !== "intern");
    const pr = (n: number) => ranked.length < n ? null : ranked.slice(0, n).filter((x) => x.professional === "yes").length / n;
    console.log(JSON.stringify({ name, count: group.length, yes: count(group, "professional", "yes"),
      no: count(group, "professional", "no"), uncertain: count(group, "professional", "uncertain"),
      queue: ranked.length, precision10Sample: pr(10), precision20Sample: pr(20),
      precisionIncluded: ranked.filter((x) => x.professional === "yes").length / (ranked.length || 1),
      recallSuitable: positives.length ? positives.filter((x) => x.position !== null).length / positives.length : null,
      falsePositives: ranked.filter((x) => x.professional === "no"),
      falseNegatives: positives.filter((x) => x.position === null),
      otherRecovered: ranked.filter((x) => rows.find((j) => j.id === x.id)?.roleFamily === "other"),
      mismatch: group.filter((x) => x.sqlScore !== x.tsScore || ["high", "review", "low"][x.sqlPriority] !== x.tsPriority),
      top: ranked.slice(0, 20).map(({ id, title, position, professional, seniority }) =>
        ({ id, title, position, professional, seniority })),
    }, null, 2));
  }
  console.log("real-top20", queue.items.slice(0, 20).map((job) => ({
    id: job.id, title: job.title, family: job.roleFamily, geo: job.eligibility,
    score: job.professionalScore, priority: job.relevance.priority,
  })));
  // Avoid accidentally treating a frontend page size or a SQL count as sample size.
  console.log("queue-count", queue.total, "queue-items", queue.items.length, "validation-ids", labels.length,
    "priorities", await db.select({
      high: sql<number>`count(*) filter (where ${professionalPriority} = 0)`.mapWith(Number),
      review: sql<number>`count(*) filter (where ${professionalPriority} = 1)`.mapWith(Number),
      low: sql<number>`count(*) filter (where ${professionalPriority} = 2)`.mapWith(Number),
    }).from(jobs));
}
main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(closeDatabase);

import "dotenv/config";
import { readFileSync } from "node:fs";

import postgres from "postgres";
import { classifyRelevance } from "../src/lib/radar/relevance";

const client = postgres(process.env.DATABASE_URL!, { max: 1 });
const rows = readFileSync("test/fixtures/radar-audit.tsv", "utf8").trim().split("\n").slice(1)
  .map((line) => {
    const [id, label, reason] = line.split("\t");
    return { id, label, reason };
  });

async function main() {
  const ids = rows.map((row) => row.id);
  const actual = await client`select id,title,role_family,eligibility,status from jobs where id in ${client(ids)}`;
  if (actual.length !== ids.length) throw new Error(`Fixture mismatch: ${actual.length}/${ids.length} found`);
  const baseline = await client`select j.id from jobs j left join job_actions a on a.job_id=j.id
    where j.eligibility != 'ineligible' and (a.state is null or a.state != 'dismissed')
    order by case when a.state='saved' then 0 when j.eligibility='eligible' then 1 when j.eligibility='uncertain' then 2 else 3 end,
    j.first_seen_at desc,j.posted_at desc,j.title asc`;
  // Use the production SQL ranking, not a separately implemented sort.
  const { listRadarJobs } = await import("../src/lib/radar/repository");
  const current = await listRadarJobs({ page: 1, includeAll: false }, { pageSize: 4000 });
  const inventory = (await client`select id,title,description,role_family,eligibility from jobs`) as unknown as {
    id: string; title: string; description: string | null; role_family: Parameters<typeof classifyRelevance>[0]["roleFamily"]; eligibility: string;
  }[];
  const full = inventory.map((job) => ({ ...job, relevance: classifyRelevance({
    title: job.title, description: job.description, roleFamily: job.role_family,
  }) }));
  const audit = (name: string, ranked: string[]) => {
    const lookup = new Map(rows.map((row) => [row.id, row]));
    const sample = ranked.filter((id) => lookup.has(id));
    const top = (n: number) => sample.slice(0, n).filter((id) => lookup.get(id)?.label === "positive").length / Math.min(n, sample.length);
    const positive = rows.filter((row) => row.label === "positive" && actual.find((job) => job.id === row.id)?.eligibility !== "ineligible");
    const found = positive.filter((row) => sample.includes(row.id));
    console.log(name, { sampleRanked: sample.length, precision10: top(10), precision20: top(20),
      recall: found.length / positive.length, irrelevantTop20: sample.slice(0, 20).filter((id) => lookup.get(id)?.label === "negative").length,
      falsePositives: sample.slice(0, 20).filter((id) => lookup.get(id)?.label !== "positive").map((id) => [id, lookup.get(id)?.reason]),
      falseNegatives: positive.filter((row) => !sample.includes(row.id)).map((row) => [row.id, row.reason]),
      top20: sample.slice(0, 20).map((id) => [id, lookup.get(id)?.reason]) });
  };
  audit("before", baseline.map((row) => row.id));
  audit("after", current.items.map((row) => row.id));
  console.log("queue", current.total, "priorities", Object.groupBy(full, (job) => job.relevance.priority).high?.length,
    Object.groupBy(full, (job) => job.relevance.priority).review?.length,
    Object.groupBy(full, (job) => job.relevance.priority).low?.length);
  console.log("other", full.filter((job) => job.role_family === "other" && job.relevance.priority !== "low").length);
  console.log("outside", rows.filter((row) => row.label === "positive" && !current.items.some((job) => job.id === row.id)).map((row) => row.id));
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(async () => {
  const { closeDatabase } = await import("../src/lib/db");
  await Promise.all([client.end(), closeDatabase()]);
});

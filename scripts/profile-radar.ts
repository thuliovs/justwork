import "dotenv/config";

import { PgDialect } from "drizzle-orm/pg-core";
import postgres from "postgres";

import { rankedRadarSql } from "../src/lib/radar/daily-query";
import { buildRadarWhere } from "../src/lib/radar/repository";

// EXPLAIN (ANALYZE, BUFFERS) for the actual SQL used by listRadarJobs.
// One warm-up, then five identical runs on one connection.
const query = new PgDialect().sqlToQuery(rankedRadarSql(
  buildRadarWhere({ page: 1, includeAll: false }, new Date()), 1, 20, true,
));
const client = postgres(process.env.DATABASE_URL!, { max: 1 });
type Plan = {
  "Planning Time": number; "Execution Time": number;
  Plan: Record<string, unknown> & { Plans?: Plan["Plan"][] };
};
async function main() {
  try {
    const runs: Plan[] = [];
    for (let i = 0; i < 6; i++) {
      const [row] = await client.unsafe(
        `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${query.sql}`,
        query.params as string[],
      );
      if (i) runs.push((row["QUERY PLAN"] as Plan[])[0]);
    }
    const nodes: { type: unknown; actualMs: unknown; loops: unknown; rows: unknown; buffers: unknown; sort?: unknown }[] = [];
    const walk = (node: Plan["Plan"]) => {
      nodes.push({
        type: node["Node Type"], actualMs: node["Actual Total Time"], loops: node["Actual Loops"],
        rows: node["Actual Rows"], buffers: node["Shared Hit Blocks"],
        sort: node["Sort Method"],
      });
      for (const child of node.Plans ?? []) walk(child);
    };
    walk(runs[0].Plan);
    console.log(JSON.stringify({
      query: "rankedRadarSql(default, 1, 20)", runs: runs.map((run) => ({
        planningMs: run["Planning Time"], executionMs: run["Execution Time"],
        rows: run.Plan["Actual Rows"], sharedHits: run.Plan["Shared Hit Blocks"],
      })), nodes,
    }, null, 2));
  } finally {
    await client.end();
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });

import { sql, type SQL } from "drizzle-orm";

import { db } from "@/lib/db";
import { companies, jobActions, jobs, sourceListings, sources } from "@/lib/db/schema";

import type { Eligibility, JobStatus, RemotePolicy, RoleFamily } from "./constants";
import { normalizedDescriptionSql, professionalPriorityFromScore, professionalScoreFromNormalized } from "./relevance";

export type RankedRow = {
  total: number;
  id: string | null;
  title: string | null;
  companyName: string | null;
  locationText: string | null;
  remotePolicy: RemotePolicy | null;
  roleFamily: RoleFamily | null;
  description: string | null;
  professionalScore: number | null;
  eligibility: Eligibility | null;
  eligibilityReason: string | null;
  status: JobStatus | null;
  postedAt: Date | null;
  firstSeenAt: Date | null;
  actionState: typeof jobActions.$inferSelect.state | null;
  sourceName: string | null;
};

// Filters are applied before materializing the normalized descriptions.
// One score per candidate is shared between sorting and counting, and the
// source listing is looked up only after the paginated selection.
export function rankedRadarSql(where: SQL | undefined, page: number, pageSize: number, daily: boolean) {
  const condition = where ? sql`where ${where}` : sql``;
  const dailyCondition = daily ? sql`where priority <= 1` : sql``;
  return sql`
    with base as materialized (
      select ${jobs.id} as id, ${jobs.title} as title, ${jobs.roleFamily} as role_family,
        ${normalizedDescriptionSql} as description, ${jobs.eligibility} as eligibility,
        ${jobs.firstSeenAt} as first_seen_at, ${jobs.postedAt} as posted_at
      from ${jobs}
      left join ${companies} on ${jobs.companyId} = ${companies.id}
      left join ${jobActions} on ${jobs.id} = ${jobActions.jobId}
      ${condition}
    ), candidates as materialized (
      select ${jobs.id} as id, ${jobs.title} as title,
        ${jobs.eligibility} as eligibility, ${jobs.firstSeenAt} as first_seen_at,
        ${jobs.postedAt} as posted_at, ${professionalScoreFromNormalized} as score
      from base as "jobs"
    ), ranked as materialized (
      select id, eligibility, first_seen_at, posted_at, score,
        ${professionalPriorityFromScore} as priority
      from candidates as "jobs"
    ), visible as materialized (
      select * from ranked ${dailyCondition}
    )
    select totals.total::int as "total",
      j.id as "id", j.title as "title", c.name as "companyName",
      j.location_text as "locationText", j.remote_policy as "remotePolicy",
      j.role_family as "roleFamily", j.description as "description",
      page.score as "professionalScore", j.eligibility as "eligibility",
      j.eligibility_reason as "eligibilityReason", j.status as "status",
      j.posted_at as "postedAt", j.first_seen_at as "firstSeenAt",
      a.state as "actionState",
      (select s.name from ${sourceListings} sl
        join ${sources} s on s.id = sl.source_id
        where sl.job_id = j.id
        order by sl.is_present desc, sl.first_seen_at asc limit 1
      ) as "sourceName"
    from (select count(*) as total from visible) totals
    left join lateral (
      select id, score from visible
      order by priority,
        case when eligibility = 'eligible' then 0 when eligibility = 'uncertain' then 1 else 2 end,
        score desc,
        first_seen_at desc, posted_at desc, id asc
      limit ${pageSize}
      offset (least(${page} - 1, greatest(0, (totals.total - 1) / ${pageSize})) * ${pageSize})
    ) page on true
    left join ${jobs} j on j.id = page.id
    left join ${companies} c on c.id = j.company_id
    left join ${jobActions} a on a.job_id = j.id
  `;
}

export async function queryRankedRadar(where: SQL | undefined, page: number, pageSize: number, daily: boolean) {
  // db.execute returns raw PostgreSQL timestamp strings, unlike Drizzle's typed select().
  type RawRow = Omit<RankedRow, "postedAt" | "firstSeenAt"> & {
    postedAt: string | null;
    firstSeenAt: string | null;
  };
  const rows = await db.execute(rankedRadarSql(where, page, pageSize, daily)) as unknown as RawRow[];
  return rows.map((row): RankedRow => ({
    ...row,
    postedAt: row.postedAt === null ? null : new Date(row.postedAt),
    firstSeenAt: row.firstSeenAt === null ? null : new Date(row.firstSeenAt),
  }));
}

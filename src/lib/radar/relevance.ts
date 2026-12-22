import { sql, type SQL } from "drizzle-orm";

import { jobs } from "@/lib/db/schema";
import { professionalProfile as profile } from "./profile";
import type { RoleFamily } from "./constants";

// Patterns are deliberately shared by the pure evaluator and the SQL ranking.
// POSIX-compatible boundaries avoid PG/JS differences in \b.
const patterns = {
  excluded: "(^|[^a-z])(sales|account executive|business development|marketing|recruit(er|ing|ment)?|talent|human resources|people operations|support|customer success|product manager|product designer|consultant|solutions? engineer|solution architect|pre.sales|director|head of|engineering manager|software engineering manager|manager[, ]+engineering|executive assistant|legal|physiotherapist|pediatrician|translator|specialist|operations coordinator)([^a-z]|$)",
  engineering: "(^|[^a-z])(software (engineer|developer)|software engineering|full[ -]?stack|front[ -]?end|back[ -]?end|product engineer|platform engineer|api engineer|applications? developer|developer experience engineer|engineering productivity engineer|distributed systems engineer|data api engineer|ai engineer|cloud engineer|site reliability engineer|sre|(?:[a-z]+ )?engineer ii|junior software developer)([^a-z]|$)",
  otherEngineering: "(^|[^a-z])(engineer|developer)([^a-z]|$)",
  responsibility: "(build|develop|implement|write|maintain|design|ship|creat|cod)([a-z]*)[^.!?]{0,110}(software|code|applications?|web|apis?|services?|platform|tools?|integrations?|product|systems?)",
  stack: "(^|[^a-z])(typescript|javascript|react|next[.]?js|node[.]?js|postgres(?:ql)?|full[ -]?stack)([^a-z]|$)",
  junior: "(^|[^a-z])(junior|graduate|new grad|associate|engineer i|engineer ii)([^a-z]|$)",
  senior: "(^|[^a-z])(senior|sr[.]?)([^a-z]|$)",
  staff: "(^|[^a-z])(staff|principal|lead engineer|architect)([^a-z]|$)",
  years: "(^|[^0-9])([5-9]|1[0-9])[+]?[ ]+years?[ ]+(of[ ]+)?(professional[ ]+|relevant[ ]+|commercial[ ]+)?experience",
  optionalYears: "(nice to have|preferred|bonus|desirable)[^.!?]{0,65}([5-9]|1[0-9])[+]?[ ]+years?[ ]+(of[ ]+)?experience",
} as const;

export type RelevanceInput = { title: string; description?: string | null; roleFamily: RoleFamily };
export type Relevance = {
  relevance: "relevant" | "review" | "low";
  priority: "high" | "review" | "low";
  score: number;
  positive: string[];
  negative: string[];
  reasons: string[];
  uncertain: boolean;
};

function matches(text: string, pattern: string) {
  return new RegExp(pattern, "iu").test(text);
}

export function classifyRelevance(job: RelevanceInput): Relevance {
  const { title, roleFamily } = job;
  const description = (job.description ?? "").replace(/<[^>]*>/gu, " ").replace(/\s+/gu, " ");
  const w = profile.weights;
  const excluded = matches(title, patterns.excluded);
  const engineering = matches(title, patterns.engineering);
  const responsibility = matches(description, patterns.responsibility);
  const otherEngineering = matches(title, patterns.otherEngineering) && responsibility;
  const short = description.length < 120;
  const positive: string[] = [];
  const negative: string[] = [];
  let score = 0;
  if (excluded) { score += w.nonDevelopmentTitle; negative.push("Título indica função fora de desenvolvimento de software"); }
  if (engineering) { score += w.engineeringTitle; positive.push("Título de engenharia de software"); }
  else if (otherEngineering) { score += w.developmentResponsibility; positive.push("Título técnico e responsabilidade explícita de desenvolvimento"); }
  if (engineering || otherEngineering) {
    if ((profile.priorityFamilies as readonly string[]).includes(roleFamily)) score += w.targetFamily;
    else if ((profile.secondaryFamilies as readonly string[]).includes(roleFamily)) score += w.secondaryFamily;
    if (matches(description, patterns.stack)) { score += w.matchingStack; positive.push("Tecnologias próximas do perfil"); }
  }
  if (matches(title, patterns.junior)) { score += w.juniorTitle; positive.push("Senioridade inicial"); }
  if (matches(title, patterns.senior)) { score += w.seniorTitle; negative.push("Senior: candidatura stretch"); }
  if (matches(title, patterns.staff)) { score += w.staffTitle; negative.push("Staff/Principal/arquitetura: nível avançado"); }
  if (matches(description, patterns.years) && !matches(description, patterns.optionalYears)) {
    score += w.requiredYears;
    negative.push("Descrição menciona 5+ anos de experiência; confirmar se obrigatório");
  }
  if (short) { score += w.insufficientDescription; negative.push("Descrição insuficiente para confirmar compatibilidade"); }
  const priority = !excluded && (engineering || otherEngineering) && score >= profile.priority.high ? "high"
    : !excluded && score >= profile.priority.review ? "review" : "low";
  return {
    relevance: priority === "high" ? "relevant" : priority === "review" ? "review" : "low",
    priority, score, positive, negative,
    reasons: [...positive, ...negative],
    uncertain: short || (!engineering && otherEngineering) || priority === "review",
  };
}

function hit(column: SQL, pattern: string): SQL {
  return sql`(${column} ~* ${pattern})`;
}
const title = sql`${jobs.title}`;
export const normalizedDescriptionSql = sql<string>`regexp_replace(regexp_replace(coalesce(${jobs.description}, ''), '<[^>]*>', ' ', 'g'), '[[:space:]]+', ' ', 'g')`;
const engineering = hit(title, patterns.engineering);
const otherTitle = hit(title, patterns.otherEngineering);
const excluded = hit(title, patterns.excluded);
// A necessary, title-only condition for any job that can reach review/high.
// Applied before the description-heavy score, not a substitute for it.
export const professionalTitleCandidate = sql<boolean>`(not ${excluded} and (${engineering} or ${otherTitle}))`;

// The same weights and patterns as classifyRelevance; evaluated before LIMIT/OFFSET.
const familyScore = sql<number>`case
  when ${jobs.roleFamily} in ('fullstack','frontend','backend','product_engineering','software_engineering') then ${profile.weights.targetFamily}
  when ${jobs.roleFamily} in ('applied_ai','integration_implementation') then ${profile.weights.secondaryFamily}
  else 0 end`;
function scoreFor(description: SQL) {
  const otherEngineering = sql`(${otherTitle} and ${hit(description, patterns.responsibility)})`;
  const stackScore = sql<number>`case when ${hit(description, patterns.stack)} then ${profile.weights.matchingStack} else 0 end`;
  return sql<number>`(
  case when ${excluded} then ${profile.weights.nonDevelopmentTitle} else 0 end +
  case when ${engineering} then ${profile.weights.engineeringTitle} + ${familyScore} + ${stackScore}
       when ${otherEngineering} then ${profile.weights.developmentResponsibility} + ${familyScore} + ${stackScore}
       else 0 end +
  case when ${hit(title, patterns.junior)} then ${profile.weights.juniorTitle} else 0 end +
  case when ${hit(title, patterns.senior)} then ${profile.weights.seniorTitle} else 0 end +
  case when ${hit(title, patterns.staff)} then ${profile.weights.staffTitle} else 0 end +
  case when ${hit(description, patterns.years)} and not ${hit(description, patterns.optionalYears)} then ${profile.weights.requiredYears} else 0 end +
  case when length(${description}) < 120 then ${profile.weights.insufficientDescription} else 0 end
)`;
}
export const professionalScore = scoreFor(normalizedDescriptionSql);
// The daily CTE materializes normalized HTML/whitespace once per candidate.
export const professionalScoreFromNormalized = scoreFor(sql`coalesce(${jobs.description}, '')`);

// CASE enforces a cheap title gate before evaluating any regex on descriptions.
// For remaining candidates, evaluate the threshold once for low-priority rows.
function priorityFor(score: SQL) {
  return sql<number>`case
  when ${excluded} or not (${engineering} or ${otherTitle}) then 2
  when ${score} < ${profile.priority.review} then 2
  when ${score} >= ${profile.priority.high} then 0
  else 1 end`;
}
export const professionalPriority = priorityFor(professionalScore);
export const professionalPriorityFromScore = priorityFor(sql`"jobs"."score"`);

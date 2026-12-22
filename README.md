# JustWork

**A local-first job radar for Software Engineering opportunities in Portugal and Remote Europe/EMEA.**

JustWork turns fragmented career pages into a single, actionable queue. It collects vacancies directly from public Applicant Tracking Systems (ATS), keeps their history in PostgreSQL, removes duplicates conservatively, and explains whether each role appears accessible to someone based in Portugal.

The project was built to solve a real job-search problem: maximize discovery without spending every day checking the same company pages, while keeping the final application decision human.

> **Project status:** functional V1, designed for daily personal use. The current priority is a reliable, free workflow—not a feature-heavy recruitment platform.

## What it does

- Collects public vacancies from **Greenhouse, Lever (Global and Europe), and Ashby**.
- Collects server-rendered careers HTML from **Create IT**; the Blip adapter remains registered but disabled because this environment receives HTTP 403.
- Normalizes different provider payloads into one consistent domain model.
- Persists collection history and updates listings idempotently.
- Deduplicates vacancies using source identity, canonical URLs, and conservative company/title/location matching.
- Classifies roles by family, remote policy, and eligibility for Portugal using deterministic, explainable rules.
- Keeps uncertain results visible for human review instead of silently discarding them.
- Provides a filterable radar to save, dismiss, restore, and inspect opportunities.
- Tracks applications from submission through screening, interview, offer, or rejection.
- Exposes source health, recent runs, failures, and protected collection controls.
- Supports unattended daily collection through Windows Task Scheduler.

## Why it is interesting

The central engineering trade-off is **high recall during discovery and high precision during review**.

JustWork deliberately avoids opaque scoring and premature infrastructure. Geographic eligibility is evidence-based, ambiguous matches are not merged, a single missing collection does not close a job, and personal decisions remain separate from the observed state of a vacancy. This makes the system easier to reason about, test, and evolve from real usage data.

## How it works

```mermaid
flowchart LR
    ATS[Public ATS APIs and allowlisted career HTML] --> C[Provider connectors]
    C --> N[Normalize and validate]
    N --> L[(Source listings)]
    L --> D[Conservative deduplication]
    D --> J[(Canonical jobs)]
    J --> E[Eligibility and role classification]
    E --> R[Review radar]
    R --> A[Application tracker]
```

Each collection run is recorded independently. A failing source does not prevent the remaining sources from completing, and concurrent runs for the same source are blocked at the database level. Raw provider payloads are retained so normalization and classification rules can be improved without fetching the source again.

## Product areas

- **Radar:** searchable, paginated queue with filters for eligibility, role family, company, work model, freshness, source, vacancy status, and personal state.
- **Job details:** sanitized description, eligibility rationale, dates, source provenance, notes, and application form.
- **Applications:** lightweight pipeline for tracking the status of submitted applications.
- **Sources & health:** operational dashboard for source configuration, collection history, failures, and freshness.

## Tech stack

| Area | Technology |
| --- | --- |
| Application | Next.js 16, React 19, TypeScript 6 |
| Database | PostgreSQL 17 (Compose); PostgreSQL 18 on the current Linux host |
| Data access | Drizzle ORM and versioned SQL migrations |
| Validation and tests | Node.js test runner, fixture-based connector tests, PostgreSQL integration tests |
| Local infrastructure | Docker Compose |
| Scheduling | Windows Task Scheduler |

The V1 intentionally uses no paid services, queues, microservices, machine learning, embeddings, or vector database.

## Data model

The model separates three concerns that are often accidentally mixed:

1. **Provider observation** — `source_listings` stores the raw vacancy, content hash, first/last seen dates, and presence history.
2. **Canonical opportunity** — `jobs` represents the deduplicated role and its normalized classification.
3. **Personal workflow** — `job_actions` and `applications` store decisions and application progress without altering source truth.

Supporting tables (`companies`, `sources`, and `source_runs`) provide company identity, connector configuration, and operational observability.

## Getting started

### Prerequisites

- Node.js 20.18.1+ (required by Cheerio)
- npm
- Docker Desktop, or another PostgreSQL instance

### Installation

```bash
git clone https://github.com/thuliovs/justwork.git
cd justwork
npm install
```

Create the local environment file. On PowerShell:

```powershell
Copy-Item .env.example .env
```

Replace `ADMIN_TOKEN` with a long private value, then start the database and application:

```bash
docker compose up -d
npm run db:migrate
npm run db:seed
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). The health endpoint at [http://localhost:3000/api/health](http://localhost:3000/api/health) also checks the PostgreSQL connection.

### PostgreSQL on this Linux host (systemd)

This host already runs PostgreSQL on port 5432 via `postgresql.service`; **do not start Compose on the same port**. Its data directory is `/var/lib/postgres/data`. The dedicated `justwork` database is owned by the existing local PostgreSQL role `teaga`, which authenticates through the Unix socket using peer authentication; unrelated databases are left untouched. If setting up another machine, an administrator must first authorize a PostgreSQL role with permission to create/own the dedicated database.

```bash
# Once per machine, using the authorized local role (no sudo):
createdb -h /run/postgresql -U teaga -O teaga justwork
```

In the **local, git-ignored** `.env`, keep the existing private `ADMIN_TOKEN` and use:

```dotenv
DATABASE_URL=postgresql:///justwork
PGHOST=/run/postgresql
PGUSER=teaga
```

Keep `.env` readable only by its owner (`chmod 600 .env`). Postgres.js uses `PGHOST` for the Unix socket when the URL has no hostname. The project requires the PostgreSQL system service to be running (`systemctl is-active postgresql`). Apply `npm run db:migrate` and `npm run db:seed`, then run `npm run source:fetch` to find the Create IT source ID, `npm run source:fetch -- <source-id>` to fetch one source, or `npm run sources:collect` to collect all active sources. Blip remains inactive. Verify `/api/health`, `/sources` and the Radar after starting the application.

The previous temporary development cluster at `/tmp/opencode/justwork-blip-pg` (port 55439) was stopped **after** the systemd database and UI were verified. Its data directory was not removed; a custom-format backup is kept outside the repository in `~/Backups/justwork/`. The systemd instance owns its own data at `/var/lib/postgres/data` and must not be replaced by the temporary cluster.

## Daily operation

Run all active sources sequentially:

```bash
npm run sources:collect
```

One source failure is isolated and recorded while the remaining sources continue. The process exits with a non-zero code if any run fails, is partial, or is skipped because another collection is active.

On Windows, a daily task can be installed for the current user without elevation:

```powershell
.\scripts\install-daily-task.ps1 -At "08:00"
```

The scheduler runs missed collections when the computer becomes available and prevents overlapping scheduled instances. PostgreSQL must be running at collection time.

## Useful commands

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start the development server |
| `npm run build` | Create a production build |
| `npm run lint` | Run ESLint |
| `npm run typecheck` | Validate TypeScript types |
| `npm test` | Run unit, fixture, and PostgreSQL integration tests |
| `npm run db:migrate` | Apply pending database migrations |
| `npm run db:seed` | Add or update the initial source registry |
| `npm run db:studio` | Open Drizzle Studio |
| `npm run source:fetch` | List configured sources |
| `npm run source:fetch -- <source-id>` | Collect one source |
| `npm run sources:collect` | Collect every active source |
| `npm run jobs:backfill` | Link stored listings to canonical jobs |
| `npm run jobs:classify` | Reclassify stored jobs without network access |

Tests use local fixtures instead of calling external ATS APIs. Database integration cases create temporary records and clean them up after execution.

## Repository structure

```text
src/
  app/                 Next.js pages, actions, and health endpoint
  lib/
    connectors/        Greenhouse, Lever, Ashby, and company-specific HTML adapters
    db/                PostgreSQL schema, connection, and seed
    jobs/              Normalization, matching, eligibility, and classification
    radar/             Queries, filters, presentation, and personal actions
    sources/           Collection orchestration and source operations
  scripts/             Collection, backfill, and classification entry points
drizzle/               Versioned SQL migrations
scripts/               Windows scheduling helpers
test/                  Unit, fixture, and integration tests
```

## Radar diário e relevância profissional (Etapa 12A)

A prioridade profissional é distinta da elegibilidade **geográfica**: uma vaga de Sales Development Representative geograficamente elegível aparecia no topo do Radar antigo, porque este ordenava primeiro pelo estado pessoal e pela geografia, sem considerar a função. A fila diária agora privilegia engenharia de software; a elegibilidade para Portugal continua a ser calculada e explicada separadamente, sem inferir autorização de trabalho.

O perfil V1 está em [`src/lib/radar/profile.ts`](src/lib/radar/profile.ts): dois anos de experiência, famílias prioritárias, tecnologias principais/complementares, pesos e limiares. Para ajustar o perfil, edite esse arquivo e os padrões determinísticos em [`src/lib/radar/relevance.ts`](src/lib/radar/relevance.ts), mantendo a avaliação TypeScript e SQL equivalente; execute `npm test`, `npm run lint`, `npm run typecheck` e `npm run build`. A pontuação **ordena**, não estima probabilidade de contratação. Título de engenharia e responsabilidade explícita de desenvolvimento são os sinais principais; stack só reforça evidência técnica, enquanto função não-dev, senioridade avançada, exigência de anos e descrição insuficiente reduzem a prioridade. A família `other` não é excluída automaticamente.

Por padrão, a fila mostra vagas ativas, novas/não avaliadas, sem candidatura, não classificadas geograficamente como inelegíveis e com prioridade profissional alta ou de revisão. Vagas guardadas, dispensadas, fechadas ou já candidatadas continuam acessíveis por filtros ou pelo inventário completo (`all=1`). A consulta em [`src/lib/radar/daily-query.ts`](src/lib/radar/daily-query.ts) calcula o score e ordena **no PostgreSQL antes de `LIMIT/OFFSET`**, usando o mesmo conjunto visível para contagem e paginação e desempate por ID; a fonte é buscada apenas para a página. O detalhe da vaga apresenta justificativas profissionais e geográficas em separado.

Auditoria real com 2.938 vagas canônicas e 26 fontes (25 ativas): a amostra de desenvolvimento, escolhida para cobrir casos difíceis e usada no desenho das regras, passou de Precision@10 de 10% para 100% e Precision@20 de 25% para 100% **dentro dessa amostra**; isso **não demonstra generalização**. Uma inspeção manual do Top 20 real encontrou 20/20 funções de engenharia. Na **amostra independente de 60 IDs**, 19 entraram na fila: 13/19 (68,4%) eram positivos, contando ambíguos como não positivos; os oito casos relevantes com senioridade adequada foram recuperados. Developer Relations, comunidade e segurança operacional ainda geram falsos positivos em revisão, e vagas Senior/Principal podem ser penalizadas; não se deve ajustar regras apenas para inflar estas métricas. A fila levou ~0,64–1,57 s em medições SQL locais (mediana ~0,83 s após aquecimento), contra ~2,55 s combinados de contagem e página antes; execução fria e inventário completo ainda podem ser mais lentos. A comparação SQL/TypeScript encontrou **zero divergências nos 2.938 jobs** auditados.

Para reproduzir as avaliações com o banco local configurado: `npx tsx scripts/evaluate-radar.ts`, `npx tsx scripts/evaluate-radar-validation.ts` e `npx tsx scripts/profile-radar.ts`. Os rótulos humanos congelados estão em `test/fixtures/radar-audit.tsv` e `test/fixtures/radar-validation.tsv`. Métodos, resultados, limitações e condições de medição estão em [`docs/radar-12a.md`](docs/radar-12a.md) e [`docs/radar-12a1.md`](docs/radar-12a1.md). O banco e suas descrições brutas não são necessários para ler esses registros.

## Current scope and roadmap

The current V1 covers structured ATS sources, explicitly allowlisted HTML careers pages, and the complete review-to-application workflow. Likely next steps, driven by actual usage, are:

- expand coverage to additional ATS providers and selected career pages;
- add recency and source-quality metrics;
- improve application-priority ranking with transparent rules;
- measure which sources contribute unique, eligible opportunities;
- add deployment only when local daily operation becomes a real constraint.

Semantic search and heavier infrastructure remain intentionally out of scope until the collected data demonstrates a concrete need.

## HTML careers sources

The Create IT adapter reads the live [careers page](https://create.pt/careers), matches the **Open Positions** titles against job pages in the [official sitemap](https://create.pt/sitemap-en.xml), and validates each job page's canonical URL, title and JobPosting JSON-LD. It excludes spontaneous applications and non-job careers pages. Up to twelve sitemap career pages are visited sequentially; unmatched titles, missing details, duplicate identifiers and larger or malformed inventories produce a partial run without marking vacancies absent. The source is active for normal collection. Only the allowlisted career pages, Create IT sitemap and validated job-detail paths are requested; redirects are never followed, application email links are never requested, and every observation retains a versioned per-vacancy JSON payload for offline backfill and classification.

Seed the database with `npm run db:migrate && npm run db:seed`, then find **Create IT — HTML Careers** using `npm run source:fetch`. Run `npm run source:fetch -- <source-id>` for a manual collection; it also runs via `npm run sources:collect` because it is active. Review the real jobs on the Radar and run history on `/sources`. Integration tests run with `npm test` against a configured **isolated** development PostgreSQL database and injected HTTP fixtures; no fixtures are inserted into the production source.

The Blip adapter remains disabled because direct Fetch requests from this environment received HTTP 403. It reads at most six details on the first page and cannot prove completeness for larger inventories; do not activate it while access is blocked. Live HTML and sitemap structures may change, and an older `datePosted` can still belong to a currently listed position. A later fetch may legitimately report updated content rather than unchanged hashes. Check source terms and robots policies before repeated production use.

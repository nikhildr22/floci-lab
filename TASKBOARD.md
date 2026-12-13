# Taskboard — Floci Lab (Angular + .NET)

Updated: 2026-12-13 · Status: **COMPLETE** · Owner: lead agent

Legend: `TODO` · `WIP` · `REVIEW` · `DONE`

## Tasks

| # | Task | Owner | Status | Evidence |
|---|------|-------|--------|----------|
| 1 | Contracts: SPEC, shared TS models, design tokens, Angular shell/routes/proxy | lead | **DONE** | `SPEC.md`, `src/app/core/models.ts`, `src/app/app.*`, `src/styles.css` |
| 2 | .NET API: state engine, YAML pipeline runner, checks, setup, CLI, endpoints + xUnit suite | lead (subagent round 1 hit free-model limit) | **DONE** | `api/**` · 25 xUnit tests + live curl smoke |
| 3 | Angular core: ApiService, LabStore, WorkspaceUi, Progress, Toast; shared components; workspace + dock | lead (services/shell) + subagent (shared/workspace) | **DONE** | `src/app/core/*.service.ts`, `src/app/shared/**`, `src/app/features/workspace/**` |
| 4 | Content: 6 lessons, 6 fix-it challenges, 4 sandbox templates, reference cards | subagents (lessons r1; challenges/templates/reference r2) | **DONE** | `src/app/data/**` · 6 lessons/24 steps, 6 challenges, 4 templates, 15 cards |
| 5 | Mode panels: Learn, Fix it, Sandbox, Reference | subagent (round 2, same model) | **DONE** | `src/app/features/{learn,fixit,sandbox,reference}/**` |
| 6 | QA: content end-to-end validator, README | subagent (round 2) + lead run | **DONE** | `scripts/validate-content.mjs`, `README.md` · **RESULT: PASS** |
| 7 | Integration: builds, unit tests, validator, browser smoke (desktop + mobile), click-through | lead | **DONE** | see verification log |
| 8 | Data-plane services: Blob, Service Bus, Event Hubs, Key Vault simulation + checks + CLI + endpoints | subagent: api2 | **DONE** | `api/**` per SPEC §7 · 46 xUnit tests |
| 9 | Function-apps deep dive: plans, identity, extra functions, timer triggers | subagent: api2 | **DONE** | `api/**` per SPEC §7.5 |
| 10 | Resources UI sections for the four services | subagent: ui2 | **DONE** | `resource-explorer`, `api.service.ts`, `lab-store.service.ts` |
| 11 | 5 new lessons + reference cards (Cosmos/Table/Queue/App Service/identity) | subagent: content2 | **DONE** | `src/app/data/lessons.ts` (11 lessons), `reference.ts` (20 cards) |
| 12 | Re-validation: dotnet test, validator, build, browser smoke | lead | **DONE** | validator PASS 53/53; build clean; services browser check pass |
| 13 | Service Bus Explorer UI (namespace tree, message browser, properties, DLQ tab, purge/resend/delete) | lead | **DONE** | `src/app/shared/sb-explorer/**` · browser check pass |
| 14 | GitHub initial public release + secret scrub | lead | **DONE** | https://github.com/nikhildr22/floci-lab · dev-key placeholder scrubbed, re-validated green |
| 15 | SB peek-lock audit: receive/complete/abandon/DLQ + lock expiry | subagent (audit) | **DONE** | stale-token bug in Resources card fixed; 30s lazy lock expiry implemented; +8 tests |
| 16 | Cosmos DB + Table Storage simulation (API + checks + CLI + tests) | subagent: api3 | **DONE** | `api/**` per SPEC §8 · 72 xUnit tests total |
| 17 | Cosmos/Table Resources UI sections | subagent: ui3 | **DONE** | `resource-explorer`, `api.service.ts`, `lab-store.service.ts` |
| 18 | Cosmos + Table lessons (2) + reference cards update | subagent: content3 | **DONE** | `src/app/data/lessons.ts` (13 lessons, 67 steps), `reference.ts` |
| 19 | Integrate round 3: tests, validator, build, browser check, push | lead | **DONE** | validator PASS 67/67; SB + Cosmos browser checks pass |
| 20 | Azure SQL (T-SQL subset) + Redis simulation (API, checks, CLI, tests) | subagent: api4 | **DONE** | `api/**` per SPEC §9 · 90 xUnit tests |
| 21 | SQL + Redis Resources UI sections | subagent: ui4 | **DONE** | `resource-explorer`, `api.service.ts`, `lab-store.service.ts` |
| 22 | Azure SQL + Redis lessons (2) + reference cards | subagent: content4 | **DONE** | `src/app/data/lessons.ts` (15 lessons, 84 steps), `reference.ts` (22 cards) |
| 23 | Integrate round 4: tests, validator, build, browser check, push | lead | **DONE** | validator PASS 84/84; SQL/Redis browser check pass |
| 24 | Real-mode backend core: bridge infra + Blob/Table/KV/Cosmos/Functions vs :4577 | subagent: real1 | **DONE** | `RealBridge.cs` · blob/table/kv/cosmos/functions live-verified |
| 25 | Real-mode engines+messaging: Postgres/MySQL/SQL/Redis/SB/EH vs :4577 | subagent: real2 | **DONE** | `RealEngines.cs` · PG/MySQL/Redis/SB/EH live; SQL managed (SA login fix by lead) |
| 26 | Real-mode UI: SIM/REAL toggle + real panels + Floci UI links | subagent: realui | **DONE** | `shared/real-explorer`, workspace toggle |
| 27 | Reference: "Real floci-az" section (verified commands) | subagent: realcontent | **DONE** | `src/app/data/reference.ts` (31 cards) |
| 28 | Enable real sidecars (container recreate w/ envs) + re-setup | lead | **DONE** | SB un-mocked, SQL managed+EULA, TLS on; setup OK; UI restored |
| 29 | Integrate round 5: tests, validator, builds, real-mode browser check, push | lead | **DONE** | 115 tests; validator PASS; real-mode browser check pass |

## Definition of done

- [x] `dotnet build api/FlociLab.Api` clean.
- [x] `dotnet test api/FlociLab.Api.Tests` green (25 tests).
- [x] `npm run build` clean (no budget errors).
- [x] Every lesson step check passes in its solution path (validator, live API).
- [x] Every fix-it starter fails its goal; every solution passes (validator, live API).
- [x] UI works at 1440 px and 390 px; no console errors; browser click-through green.
- [x] README documents `npm run api` + `npm start` and the architecture.
- [x] No external fonts/CDNs/network calls besides localhost API.

## Verification log

| Command | Result |
|---------|--------|
| `dotnet test api/FlociLab.Api.Tests` | **25 passed, 0 failed** |
| `npm run build` | **clean** (main 364 kB raw / 94 kB transfer; 4 lazy mode chunks) |
| `npx ng test --watch=false` | **1 passed** (app shell spec) |
| `npm run validate:content` (API live) | **PASS** — 24/24 lesson steps, challenges starter-fails 6/6 + solution-passes 6/6, templates 4/4 |
| Browser smoke (headless Brave, CDP) | **17/17** — routes, lesson flow, workspace/dock/editor/terminal, no console errors, no 390 px overflow |
| Browser deep click-through (CDP) | lesson 1 create-app + checks pass; pipeline Build→Deploy→Smoke green (`Hello, CI`); CLI `floci status` works |
| `dotnet test` (§7 services) | **46 passed, 0 failed** (25 core + 21 data-plane) |
| `npm run validate:content` (§7) | **PASS** — 11 lessons, 53/53 steps, challenges 6/6, templates 4/4, 20 reference cards |
| Browser services check (CDP) | 11 lessons listed; Blob Storage lesson CLI flow creates container via panel; Resources shows Blob/Service Bus/Event Hubs/Key Vault cards; no console errors |
| `floci` skill installed (`npx skills add floci-io/floci-cli`) | CLI 1.1.1 via brew; `floci az status` sees running floci-az 0.18.0 :4577 |
| Design pass (Claude frontend-skills article) | blueprint-grid background, Avenir/serif/mono pairing, staggered rises; build clean, smoke 17/17 |
| SB Explorer browser check (CDP) | dialog opens from Resources; tree/messages/properties (lock-1) render; build clean |
| `dotnet test` (explorer backend) | **50 passed, 0 failed** (purge, DLQ resend+reason, delete entity) |
| SB lock audit (subagent) | Resources-card stale-token abandon bug **confirmed + fixed** (tokens now read from live state); 30s lazy lock expiry; +8 tests |
| `dotnet test` (round 3 final) | **72 passed, 0 failed** |
| `npm run validate:content` (round 3) | **PASS** — 13 lessons, 67/67 steps |
| Browser checks (CDP, round 3) | SB Explorer 10/10 (incl. post-fix locked rendering); Cosmos/Table cards 8/8; no console errors |
| `dotnet test` (round 4) | **90 passed, 0 failed** (+18 SQL/Redis) |
| `npm run validate:content` (round 4) | **PASS** — 15 lessons, 84/84 steps, 22 reference cards |
| Browser check (CDP, round 4) | 15 lessons; Azure SQL card (appdb/employees/Ada row after select); Redis card (session:42, counter:visits); no console errors |
| `dotnet test` (round 5) | **115 passed, 0 failed** |
| Real-mode live smokes (:4577) | Blob CRUD ✓ · Functions deploy+invoke ✓ (`Hello, Deploy!`) · Cosmos CRUD+query ✓ · KV vault+secret ✓ · Postgres create/query/connect ✓ · MySQL ✓ · Redis SET/INCR ✓ · SB send/peek/receive/abandon/receive/complete ✓ (deliveryCount 1→2) · EH send/read ✓ · SQL managed create + SA query ✓ (`1\|Ada`) |
| Browser check (CDP, round 5) | REAL toggle → real explorer renders; status reachable v0.18.0; real blob containers listed; no console errors |
| 30 | Anti-slop design pass (research: Anthropic frontend-design skill + unslop method) | lead | **DONE** | slate ramp, flat hairline panels, sentence-case labels, transit-line pipeline signature, no gradients/glows/stagger |
| Floci UI (:4500) after recreate | container restored (host network, localhost:4577 reachable); Settings→Azure; Connected; 22/44 services |

## Subagent ledger

| Agent | Scope | Files (exclusive) | Outcome |
|-------|-------|-------------------|---------|
| content (r1) | lessons | `src/app/data/lessons.ts` | 6 lessons / 24 steps |
| content (r2) | challenges/templates/reference | `src/app/data/{challenges,templates,reference}.ts` | 6 challenges, 4 templates, 15 cards, 16 YAMLs parse |
| workspace (r2) | shared + workspace | `src/app/shared/**`, `src/app/features/workspace/**` | editor, resources, requests, CLI, workspace shell |
| panels (r2) | mode panels | `src/app/features/{learn,fixit,sandbox,reference}/**` | 4 panels; tsc + build clean |
| qa (r2) | validator + README | `scripts/validate-content.mjs`, `README.md` | validator PASS on live run |
| lead | contracts, API, core services, integration, fixes | `SPEC.md`, `api/**`, `src/app/core/**`, `src/app/app.*`, patches | integrated + verified end-to-end |

## Decisions

- Angular 22 standalone + signals, zoneless, OnPush; lazy routes; component-scoped CSS.
- ASP.NET Core minimal API on port 5080, in-memory state, YamlDotNet 18.1.1.
- Client owns teaching content; server owns the simulated cloud and check evaluation.
- All checks run server-side (`POST /api/check`) so lesson content has one source of truth.
- Floci quirks simulated on purpose: `.azurefunctions` zip root, per-function script root, stack ↔
  framework match, slots/swap (versions describe production's transition), secret redaction.
- Integration fixups after subagent rounds: invoke task carries its slot (`task.slot` →
  step check slot → workspace selection); CLI command matching covers 5-word `az` verbs.

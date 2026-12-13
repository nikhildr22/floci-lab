# Floci Lab

A teaching app for Azure CI/CD and cloud development against **Floci AZ**, the
local Azure emulator. You provision a function app, fix pipeline YAML, deploy,
invoke, swap slots, and handle secrets — with every Floci quirk faithfully
simulated in-process by a small .NET API, so there is no Azure subscription,
no sign-in, and no cloud bill. See `SPEC.md` for the full contract.

## Architecture

```
┌──────────────────────────────────┐  /api (dev proxy)  ┌──────────────────────────────┐
│ Angular 22 · http://localhost:4200                    │ ASP.NET Core · :5080        │
│ ┌──────────────────────────────┐ │ ─────────────────▶ │ in-memory LabState           │
│ │ shell (workspace + dock +    │ │                    │ pipeline runner (YamlDotNet) │
│ │ mode panel)                  │ │ ◀───────────────── │ check DSL · CLI subset       │
│ │ LabStore (signals, actions)  │ │   JSON responses   │ setup ops · secret store     │
│ └──────────────────────────────┘ │                    └──────────────┬───────────────┘
│ routes: /learn /fix /sandbox   │                                   │ simulates
│         /reference             │                    ┌──────────────▼───────────────┐
└──────────────────────────────────┘                    │ Floci AZ contract (in-process)│
                                                      │ http://localhost:4577         │
                                                      │ account devstoreaccount1      │
                                                      └──────────────────────────────┘
```

The API never talks to a real cloud: it holds one in-memory lab state,
parses pipeline YAML, applies the Floci deployment contract, and evaluates
lesson/challenge checks server-side. State resets on API restart and on
every lab setup.

## Quickstart

Prerequisites: Node ≥ 20, a .NET SDK that can build `api/FlociLab.Api`.

```bash
npm install

npm run api    # terminal 1 — ASP.NET Core API on http://localhost:5080
npm start      # terminal 2 — Angular dev server on http://localhost:4200 (/api proxied)
```

…or both at once:

```bash
npm run dev    # scripts/dev.mjs runs API (:5080) + Angular (:4200); Ctrl-C stops both
```

Open <http://localhost:4200>. Ports: Angular **4200**, API **5080**, Floci
endpoint (simulated) **4577**.

## The four modes

| Route | Mode | What you do |
|-------|------|-------------|
| `/learn` | Learn | 11 guided lessons: provision → build → deploy → invoke → slots → secrets → CLI, plus deep dives on function apps (plans, triggers, identity), Blob Storage, Service Bus, Event Hubs and Key Vault. |
| `/fix` | Fix it | Broken environments/pipelines (challenges); make the goal checks pass. |
| `/sandbox` | Sandbox | Free-play pipeline editor with templates, resources, CLI, deploy history. |
| `/reference` | Reference | Cheat sheets: Floci contract, pipeline subset, error decoder, CLI, secrets, slots. |

The shell always shows the workspace (pipeline graph + dock: Pipeline /
Resources / Requests / CLI, plus a terminal strip) on the left and the active
mode panel on the right; on narrow screens they stack.

## How the API simulates Floci

A deploy/invoke succeeds only when **all** of these hold:

1. The app exists (by name).
2. An artifact exists with `published && packaged`.
3. The artifact root contains `.azurefunctions/` (`rootValid`) — zipping from
   the repo root nests `publish/.azurefunctions` and breaks the host.
4. The app stack matches the repo framework (`DOTNET-ISOLATED|10.0` ↔ `net10.0`);
   a mismatch deploys but invocation returns 503 (`exited with code 150`).
5. `FUNCTIONS_WORKER_RUNTIME=dotnet-isolated` is set on the app.
6. The effective script root (`app.scriptRoot` or `AzureWebJobsScriptRoot`)
   equals `/home/site/wwwroot/HelloHttp` — the Floci per-function nesting
   workaround; otherwise invocation returns 500.
7. The target slot has a deployment.
8. The app is running, not stopped.

Successful invocation returns `200` with body `Hello, {name}!`
(`name` query defaults to `world`).

### Secrets

The lab secret store is seeded with `STORAGE_CONNECTION_STRING` (the known
Floci dev connection string). Pipeline variables like
`$(STORAGE_CONNECTION_STRING)` resolve server-side and are masked in logs;
in state DTOs any setting equal to a known secret is redacted as `***`.
Checks compare real values internally, so "redacted in the UI" ≠ "broken".

### Slots

Every app has `production` and `staging` slots; both start empty, settings
are shared, deployments are not. `swap(source, target)` exchanges the two
deployments and records the swap (versions describe production's transition).
Rollback is the same swap in reverse — staging then holds the previous
production release.

## Pipeline YAML subset

Azure-Pipelines-shaped subset parsed by YamlDotNet; unknown tasks/commands
fail the step (teaching guardrail), a failed stage skips all later stages,
and `dependsOn` must reference an earlier, successful stage. `$(name)`
expands from `variables:`, plus built-ins `$(account)` / `$(endpoint)`.

```yaml
trigger: main
variables:
  appName: hello-lab
  functionName: HelloHttp
stages:
  - stage: Build
    displayName: Build & package
    steps:
      - checkout: self
      - script: dotnet publish MyFunctionApp -c Release -o publish
      - script: zip -qr fn.zip .
        workingDirectory: publish      # required: roots .azurefunctions at the ZIP root
  - stage: Deploy
    dependsOn: Build
    steps:
      - task: AzureFunctionApp@2
        inputs:
          appName: $(appName)
          package: fn.zip
          scriptRoot: /home/site/wwwroot/HelloHttp
      - task: AzureAppServiceSettings@1
        inputs:
          appName: $(appName)
          appSettings: |
            FUNCTIONS_WORKER_RUNTIME=dotnet-isolated
            AzureWebJobsStorage=$(STORAGE_CONNECTION_STRING)
  - stage: Smoke
    dependsOn: Deploy
    steps:
      - script: curl "http://localhost:4577/devstoreaccount1-functions/api/$(appName)/$(functionName)?name=CI"
```

Supported steps: `- checkout: self` (no-op), `- script:` (`dotnet publish`,
`zip`, `curl` smoke tests, `az functionapp config appsettings set …`,
`az functionapp deployment slot swap …`, `dotnet test`/`echo`; anything else
succeeds with a generic log), `AzureFunctionApp@2` (deploy),
`AzureAppServiceSettings@1` (newline `KEY=VALUE` or JSON `appSettings`),
`AzureAppServiceManage@0` (`Swap Slots`/`Start`/`Stop`), `AzureCLI@2`
(supported `az` commands), and `UseDotNet@2` / `NodeTool@0` /
`PublishPipelineArtifact@1` / `PublishBuildArtifacts@1` /
`DownloadPipelineArtifact@2` (no-ops).

## Testing

```bash
dotnet build api/FlociLab.Api          # API builds clean
dotnet test api/FlociLab.Api.Tests     # xUnit engine/pipeline/check suite (or: npm run test:api)
npm run build                          # production Angular build

# Content end-to-end (API must be running on :5080):
npx tsx scripts/validate-content.mjs
```

`validate-content.mjs` replays every lesson's solution path against the live
API (provision → YAML fixups → pipeline runs → invoke/swap/CLI → server-side
checks), verifies each challenge starter **fails** its goal and its solution
**passes**, and smoke-runs every template. Override the API URL with
`FLOCI_API_URL`. Exit codes: `0` pass · `1` validation failures ·
`2` API unreachable / content cannot be loaded.

## Project layout

| Path | What lives there |
|------|------------------|
| `src/app/app.*`, `app.routes.ts` | Shell (topbar, mode tabs, workspace + panel outlet), lazy routes |
| `src/app/core/` | Shared models (`models.ts`), `ApiService`, `LabStore`, workspace UI, progress, toasts |
| `src/app/shared/` | `status-pill`, `icon`, `terminal`, `pipeline-graph`, `yaml-editor`, `resource-explorer`, `request-console`, `cli-console` |
| `src/app/features/` | `workspace/` (left column), `learn/`, `fixit/`, `sandbox/`, `reference/` panels |
| `src/app/data/` | Curriculum as pure TS data: `lessons.ts`, `challenges.ts`, `templates.ts`, `reference.ts` |
| `api/FlociLab.Api/` | Minimal API: lab engine, pipeline runner, check evaluator, CLI subset (`Program.cs`) |
| `api/FlociLab.Api.Tests/` | xUnit tests for the engine/pipeline/checks |
| `scripts/` | `dev.mjs` (API + Angular together), `validate-content.mjs` (content E2E) |
| `SPEC.md` / `TASKBOARD.md` | Contract and build status — read these first |

Frontend rules: Angular 22 standalone components, signals, zoneless, OnPush,
no external assets/CDNs; components never mutate state directly — all HTTP
goes through `ApiService`/`LabStore`. Backend: in-memory state, no auth
(single-user local lab).

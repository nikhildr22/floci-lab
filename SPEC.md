# SPEC — Floci Lab

Floci Lab is a modular Angular + ASP.NET Core teaching app for Azure CI/CD and cloud
development against **Floci AZ**, the local Azure emulator used by this workspace.

- **Frontend:** Angular 22, standalone components, signals, zoneless, OnPush, zero external assets.
- **Backend:** ASP.NET Core minimal API (`api/FlociLab.Api`), in-memory lab state, YamlDotNet.
- **Dev:** API on `http://localhost:5080`, Angular on `http://localhost:4200` with `/api` proxied.
- **No auth.** Single-user local lab. State resets on API restart.

The app has four modes (routes):

| Route | Mode | Purpose |
|-------|------|---------|
| `/learn` | Learn | Guided lessons: provision, configure, build, deploy, invoke. |
| `/fix` | Fix it | Broken environments/pipelines; make the goal checks pass. |
| `/sandbox` | Sandbox | Free-play pipeline editor, resources, CLI, deployment history. |
| `/reference` | Reference | Cheat sheets: Floci contract, pipeline subset, error decoder, CLI. |

The shell always shows the **workspace** (environment + pipeline graph + dock) on the left and the
mode panel on the right. On narrow screens the panel stacks below the workspace.

---

## 1. Simulated environment

Floci account: `devstoreaccount1`, endpoint `http://localhost:4577`, region `westus`.
A lab starts with resource group `rg-floci-lab` and storage account `devstoreaccount1`.

### 1.1 Resource model

```jsonc
// LabState
{
  "account": "devstoreaccount1",
  "endpoint": "http://localhost:4577",
  "region": "westus",
  "groups": [{ "name": "rg-floci-lab", "location": "westus" }],
  "apps": [AppResource],
  "storage": [{ "name": "devstoreaccount1", "kind": "StorageV2", "services": ["blob", "queue", "table"] }],
  "secrets": [{ "name": "STORAGE_CONNECTION_STRING", "preview": "DefaultEndpointsProtocol=...;AccountKey=***" }],
  "repo": { "projectDir": "MyFunctionApp", "framework": "net10.0", "functionName": "HelloHttp", "hasRollForward": true },
  "artifact": Artifact | null,
  "lastRun": PipelineRun | null,
  "lastSwap": SwapRecord | null,
  "activity": [{ "at": "ISO", "level": "info|warn|error", "text": "..." }],
  "version": 1
}

// AppResource
{
  "name": "hello-lab",
  "stack": "DOTNET-ISOLATED|10.0",          // e.g. DOTNET-ISOLATED|8.0, NODE|20
  "runtime": "dotnet-isolated",              // dotnet-isolated | node | python
  "scriptRoot": "/home/site/wwwroot/HelloHttp", // Floci per-function script root
  "status": "running",                       // running | stopped
  "settings": { "FUNCTIONS_WORKER_RUNTIME": "dotnet-isolated" }, // secret values redacted as "***"
  "slots": [
    { "name": "production", "deployment": Deployment | null },
    { "name": "staging", "deployment": Deployment | null }
  ],
  "functions": [
    { "name": "HelloHttp", "methods": ["GET", "POST"],
      "endpoint": "/devstoreaccount1-functions/api/hello-lab/HelloHttp" }
  ]
}

// Deployment
{ "version": 3, "artifactId": "drop-3", "compatible": true, "hasMetadata": true,
  "source": "pipeline|manual|seed", "deployedAt": "ISO", "slot": "production" }

// Artifact
{ "id": "drop-3", "published": true, "packaged": true, "rootValid": true,
  "files": [".azurefunctions/functions.metadata", "MyFunctionApp.dll", "host.json", "..."] }

// SwapRecord
{ "app": "hello-lab", "source": "staging", "target": "production",
  "fromVersion": 1, "toVersion": 2, "at": "ISO" }

// PipelineRun
{
  "id": "run-4", "status": "succeeded|failed", "startedAt": "ISO", "finishedAt": "ISO",
  "durationMs": 2400, "summary": "Deployed hello-lab to production",
  "error": null,
  "stages": [{
    "name": "Build", "displayName": "Build & package", "status": "succeeded|failed|skipped",
    "steps": [{
      "id": "build-step-1", "name": "dotnet publish", "status": "succeeded|failed|skipped",
      "logs": ["..."], "durationMs": 410, "error": null
    }]
  }]
}
```

Apps always have `production` and `staging` slots. Only one artifact exists at a time ("the drop").
Deploying increments a global version.

### 1.2 Floci deployment contract (simulated faithfully)

A deploy/invoke succeeds only when **all** of these hold:

1. The app exists (by name).
2. An artifact exists with `published && packaged`.
3. The artifact root contains `.azurefunctions/` (`rootValid`). Zipping from the repo root instead
   of `publish/` nests `publish/.azurefunctions` and breaks the host.
4. The app stack matches the repo framework: `DOTNET-ISOLATED|10.0` ↔ `net10.0`.
   Mismatch deploys but invocation returns **503**, body mentions `exited with code 150`.
5. `FUNCTIONS_WORKER_RUNTIME=dotnet-isolated` is set on the app.
6. The effective script root — `app.scriptRoot` or setting `AzureWebJobsScriptRoot` — equals
   `/home/site/wwwroot/HelloHttp`. Otherwise invocation returns **500** with a
   `Function host failed to start` message (the Floci nesting workaround).
7. The target slot has a deployment.
8. The app is running, not stopped.

Successful invocation: `200`, body `Hello, {name}!` (`name` query defaults to `world`).
Secrets: setting values equal to a known secret are redacted as `***` in the state DTO; checks and
invocation use real values internally.

### 1.3 Slots

- Both slots start empty.
- `swap(source, target)` exchanges their deployments and records `lastSwap`.
- Rolling back = swap production with staging again (staging then holds the previous production
  release). The UI offers a "Rollback" shortcut that does exactly this.
- Invoke takes an optional `slot` (default `production`); app settings are shared by slots.

---

## 2. Pipeline subset

The API parses YAML with YamlDotNet and accepts this Azure-Pipelines-shaped subset. Unknown
tasks/commands fail the step (teaching guardrail), except harmless setup tasks listed below.

```yaml
trigger: main                  # ignored; any value accepted
variables:                     # string map (list form {name,value} also accepted)
  appName: hello-lab
stages:
  - stage: Build
    displayName: Build & package
    dependsOn: []              # optional; must reference earlier stages
    jobs:                      # optional; stages may also own steps directly
      - job: BuildJob
        steps: [Step, ...]
  - stage: Deploy
    dependsOn: Build
    steps: [Step, ...]
```

Variable expansion: `$(name)` from `variables`, plus built-ins `$(account)`, `$(endpoint)`.
Secret variables (`STORAGE_CONNECTION_STRING`, `APPLICATIONINSIGHTS_CONNECTION_STRING`) resolve from
the lab secret store and are masked in logs.

### Steps

| YAML | Behaviour |
|------|-----------|
| `- checkout: self` | no-op, logs sync |
| `- script: <cmd>` | run a simulated command; optional `workingDirectory` |
| `- task: AzureFunctionApp@2` | deploy; inputs: `appName` (req), `package`, `slot`, `scriptRoot`, `functionName` |
| `- task: AzureAppServiceSettings@1` | set settings; inputs: `appName`, `appSettings` (newline `KEY=VALUE` or JSON) |
| `- task: AzureAppServiceManage@0` | `action: Swap Slots` / `Start` / `Stop`; inputs: `sourceSlot`, `targetSlot` |
| `- task: AzureCLI@2` | runs supported `az` commands from `inlineScript` |
| `- task: UseDotNet@2` / `NodeTool@0` / `PublishPipelineArtifact@1` / `PublishBuildArtifacts@1` / `DownloadPipelineArtifact@2` | no-op |
| any other task | step fails: unsupported task |

Supported `script:` commands:

- `dotnet publish ... -o publish` → creates/refreshes the artifact (`published`).
- `zip ...` → packages the artifact. `workingDirectory: publish` ⇒ `rootValid: true`; otherwise
  `rootValid: false` (nested root).
- `curl "<url>"` → invokes the simulated endpoint; non-2xx fails the step (smoke test).
- `az functionapp config appsettings set --name X --settings "K=V K2=V2"` → set settings.
- `az functionapp deployment slot swap --name X --slot staging --target-slot production` → swap.
- `dotnet test` / `echo ...` → success.
- anything else → success with a generic log (does not fail).

Stages run in authored order. A failed stage marks all later stages `skipped`. `dependsOn` requires
the referenced stage to have succeeded.

### Pipeline run response

`POST /api/pipeline/run` `{ "yaml": "..." }` →
`200 { "run": PipelineRun, "state": LabState }`.
On YAML parse/structure error → `400 { "error": { "message": "...", "line": 12 } }`.

---

## 3. HTTP API

Base URL dev: `http://localhost:5080`. Angular dev-server proxies `/api` (see `proxy.conf.json`).
All bodies/responses JSON; camelCase. Errors use `{ "error": "message" }` with 4xx status.

| Method & path | Body | Response |
|---|---|---|
| `GET /api/health` | — | `{ "ok": true }` |
| `GET /api/state` | — | `LabState` |
| `POST /api/lab/reset` | — | `LabState` (base fresh state) |
| `POST /api/lab/setup` | `{ "ops": SetupOp[] }` | `LabState` (always resets first, then applies ops) |
| `POST /api/apps` | `{ name, stack, runtime?, scriptRoot?, settings? }` | `LabState` |
| `PATCH /api/apps/{name}` | `{ stack?, scriptRoot?, status? }` | `LabState` |
| `PUT /api/apps/{name}/settings/{key}` | `{ value }` | `LabState` |
| `DELETE /api/apps/{name}/settings/{key}` | — | `LabState` |
| `POST /api/apps/{name}/deploy` | `{ slot?, artifact? }` | `LabState` |
| `POST /api/apps/{name}/swap` | `{ source, target }` | `LabState` |
| `GET /api/apps/{name}/invoke/{function}?name=&slot=` | — | `{ "result": InvokeResult, "state": LabState }` |
| `POST /api/pipeline/run` | `{ yaml }` | `{ run, state }` |
| `POST /api/check` | `{ checks: Check[], yaml? }` | `{ passed, results: [{label, passed, detail}] }` |
| `POST /api/cli` | `{ command }` | `{ lines: string[], exitCode: number, state: LabState }` |

`InvokeResult`: `{ "status": 200, "body": "Hello, CI!", "headers": { "content-type": "text/plain" }, "error": null }`.

### 3.1 Setup operations

`POST /api/lab/setup` always starts from the base state, then applies `ops` in order:

```jsonc
{ "op": "createApp", "name": "hello-lab", "stack": "DOTNET-ISOLATED|10.0",
  "runtime": "dotnet-isolated", "scriptRoot": "/home/site/wwwroot/HelloHttp",
  "settings": { "FUNCTIONS_WORKER_RUNTIME": "dotnet-isolated" }, "status": "running" }
{ "op": "updateApp", "app": "hello-lab", "stack": "DOTNET-ISOLATED|10.0",
  "scriptRoot": "/home/site/wwwroot/HelloHttp", "status": "running" }
{ "op": "setSetting", "app": "hello-lab", "key": "AzureWebJobsScriptRoot", "value": "/home/site/wwwroot/HelloHttp" }
{ "op": "removeSetting", "app": "hello-lab", "key": "..." }
{ "op": "setRepo", "projectDir": "MyFunctionApp", "framework": "net10.0",
  "functionName": "HelloHttp", "hasRollForward": true }
{ "op": "seedArtifact", "published": true, "packaged": true, "rootValid": true }
{ "op": "seedDeployment", "app": "hello-lab", "slot": "production", "version": 1,
  "compatible": true, "hasMetadata": true, "source": "seed" }
{ "op": "setSecret", "name": "STORAGE_CONNECTION_STRING", "value": "DefaultEndpointsProtocol=..." }
{ "op": "setStatus", "app": "hello-lab", "status": "stopped" }
```

### 3.2 Check DSL (evaluated server-side)

`POST /api/check` evaluates every check against the current lab state and the supplied YAML.
All conditions within a check must hold. `label` is optional; the server generates a human label.
`detail` explains pass/failure (and is used by lesson panels).

```jsonc
{ "type": "appExists", "name": "hello-lab", "stack": "DOTNET-ISOLATED|10.0",
  "runtime": "dotnet-isolated", "scriptRoot": "/home/site/wwwroot/HelloHttp" }
{ "type": "setting", "app": "hello-lab", "key": "FUNCTIONS_WORKER_RUNTIME", "value": "dotnet-isolated" }
{ "type": "setting", "app": "hello-lab", "key": "AzureWebJobsStorage", "secretName": "STORAGE_CONNECTION_STRING" }
{ "type": "setting", "app": "hello-lab", "key": "X", "exists": false }
{ "type": "deployed", "app": "hello-lab", "slot": "production", "version": 2 }
{ "type": "artifact", "published": true, "packaged": true, "rootValid": true,
  "includes": [".azurefunctions/functions.metadata"] }
{ "type": "pipeline", "status": "succeeded", "stages": ["Build", "Deploy", "Smoke"] }
{ "type": "invoke", "app": "hello-lab", "function": "HelloHttp",
  "queryName": "CI", "slot": "production", "status": 200, "bodyIncludes": "Hello" }
{ "type": "swap", "app": "hello-lab", "source": "staging", "target": "production",
  "fromVersion": 1, "toVersion": 2 }
{ "type": "yamlContains", "patterns": ["workingDirectory: publish"] }
{ "type": "yamlNotContains", "patterns": ["AccountKey="] }
{ "type": "secretScan", "forbidden": ["AccountKey=", "DefaultEndpointsProtocol="],
  "mustContain": ["$(STORAGE_CONNECTION_STRING)"] }
```

`stages` matches either stage `name` or `displayName`.

### 3.3 CLI subset (`POST /api/cli`)

```
help
floci status
floci apps
floci inspect <app>
az functionapp create --name <n> --stack "DOTNET-ISOLATED|10.0" --runtime dotnet-isolated [--script-root <path>]
az functionapp config appsettings set --name <n> --settings "KEY=VALUE KEY2=VALUE2"
az functionapp deployment slot swap --name <n> --slot staging --target-slot production
az functionapp restart --name <n>
curl "<endpoint url>"
```

`clear` is handled in the browser. Unknown commands return `exitCode: 1` and a hint.

---

## 4. Content model (client-side data)

Files: `src/app/data/lessons.ts`, `challenges.ts`, `templates.ts`, `reference.ts`.
Pure data, no Angular imports. TypeScript interfaces live in `src/app/core/models.ts`.

```ts
interface Lesson {
  id: string; title: string; blurb: string; icon: string; level: 'intro' | 'core' | 'ops';
  setup: SetupOp[];              // applied when the lesson opens
  yaml?: string;                 // initial editor content
  steps: LessonStep[];
}

interface LessonStep {
  id: string; title: string; text: string; tip?: string; hint?: string;
  info?: boolean;                // info step: Continue only, no check
  task?: LessonTask;             // controls rendered by the panel
  check?: Check | Check[];       // all must pass; ignored for info
  after?: string;                // success sentence
}

type LessonTask =
  | { kind: 'create-app'; defaults: AppDraft }
  | { kind: 'set-setting'; app?: string; key: string; value?: string; placeholder?: string }
  | { kind: 'run-pipeline' }                     // focuses YAML dock + Run
  | { kind: 'edit-yaml'; focus?: string }        // focuses YAML dock
  | { kind: 'invoke'; app?: string; function?: string; name?: string }
  | { kind: 'swap'; app?: string }
  | { kind: 'cli'; placeholder?: string };

interface Challenge {
  id: string; title: string; theme: string; blurb: string; symptom: string;
  icon: string; level: 'intro' | 'core' | 'ops';
  setup: SetupOp[]; yaml: string;
  goal: Check[];
  hints: string[];
  solution: { text: string[]; yaml?: string; ops?: SetupOp[] };
  explain: string;
}
```

`solution.ops` (optional) are applied on top of the challenge setup before `solution.yaml` runs; the
validator and the "Load solution" button use them for fixes that are not pipeline edits (app stack,
script root, status).

Rules:

- Lesson/challenge ids are unique slugs. Every non-info step has at least one check.
- Checks must be solvable through the UI (resources panel, settings form, YAML editor, CLI).
- Challenge `setup` + `yaml` must **fail** its goal; `solution.yaml` (if present) must make the goal
  pass after a pipeline run. Include `solution.text` steps.
- YAML examples use the exact schema above.
- Copy tone: concise, friendly, concrete. Teach the *why*, cite Floci quirks where relevant.

---

## 5. Frontend architecture

```
src/app/
  app.ts/html/css              shell: topbar, mode tabs, workspace + panel outlet, toasts
  app.config.ts                router + HttpClient (with `/api` base) + global error listeners
  app.routes.ts                lazy routes: learn | fix | sandbox | reference
  core/
    models.ts                  all shared TypeScript interfaces (lead-owned)
    api.service.ts             typed HTTP calls to every endpoint
    lab-store.service.ts       single source of truth: state, yaml, run, logs, checks, actions
    workspace-ui.service.ts    active dock tab, focused resource, request history, toasts
    progress.service.ts        localStorage: completed lessons/challenges, attempts
    toast.service.ts           transient messages
  shared/
    status-pill/ icon/ terminal/ pipeline-graph/ yaml-editor/
    resource-explorer/ request-console/ cli-console/
  features/
    workspace/                 composes the left column (header, graph, dock, terminal)
    learn/ fixit/ sandbox/ reference/
  data/                        lessons.ts, challenges.ts, templates.ts, reference.ts
```

Rules:

- Standalone components only; `ChangeDetectionStrategy.OnPush`; `input()`/`output()`/signals.
- No NgModules, no external fonts/CDNs/assets, no sound.
- Services use `inject()`; no constructor DI boilerplate.
- `LabStore` exposes readonly signals and action methods; components never mutate state directly.
- All HTTP goes through `ApiService`; all mutations refresh the state signal.
- Global design tokens live in `src/styles.css`; per-component CSS is component-scoped.
- Angular component style budgets are raised to 16 kB warning / 24 kB error in `angular.json`.
- `proxy.conf.json`: `/api` → `http://localhost:5080`.
- `npm start` runs `ng serve --proxy-config proxy.conf.json`; `npm run api` runs the API.

### 5.1 LabStore public surface

```ts
state: Signal<LabState | null>
yaml: WritableSignal<string>
run: Signal<PipelineRun | null>          // animated reveal of the latest run
logs: Signal<LogLine[]>
checkResults: Signal<CheckResult[] | null>
busy: Signal<boolean>
running: Signal<boolean>
apiOnline: Signal<boolean | null>
init(): Promise<void>
refresh(): Promise<void>
setup(ops: SetupOp[], yaml?: string): Promise<void>
resetLab(): Promise<void>
createApp(draft: AppDraft): Promise<void>
updateApp(name: string, patch: AppPatch): Promise<void>
setSetting(app: string, key: string, value: string): Promise<void>
removeSetting(app: string, key: string): Promise<void>
deploy(app: string, slot?: string): Promise<void>
swap(app: string, source: string, target: string): Promise<void>
invoke(app: string, fn: string, name?: string, slot?: string): Promise<InvokeResult | null>
runPipeline(yaml?: string): Promise<PipelineRun | null>
check(checks: Check[]): Promise<CheckResult[] | null>
cli(command: string): Promise<{ lines: string[]; exitCode: number }>
clearLogs(): void
log(level: LogLevel, text: string): void
```

`runPipeline` animates stage/step results from the API response, appends logs, then applies the
returned state. `setup()` resets the lab, loads the supplied YAML, clears the run/logs/checks and
applies the state. All action methods append readable terminal logs and toast on API errors.

### 5.2 Workspace dock

Tabs: **Pipeline** (YAML editor + run), **Resources** (apps/slots/settings/actions), **Requests**
(invoke console), **CLI** (mini terminal). A persistent terminal strip under the dock shows logs.
The pipeline graph above the dock displays stages from the latest run (idle → running → pass/fail).

### 5.3 Panels

- **Learn:** lesson list (progress badges) → step player with text/tip/task form/Check/Continue,
  check results, hint ("Show me" loads the expected YAML or fills the task), completion persisted.
- **Fix it:** challenge list → symptom, goal checklist, hints (progressive), solution reveal,
  attempts persisted.
- **Sandbox:** template picker, reset, run, deploy/invoke shortcuts, latest artifact + deployment
  history with rollback, free-form tips.
- **Reference:** searchable accordion of cards (Floci contract, pipeline steps, error decoder, CLI,
  secrets, slots). Static content from `data/reference.ts`.

---

## 6. Build & test commands

```bash
# from floci-lab/
npm install
npm start                 # Angular dev server (proxy to API)
npm run api               # ASP.NET Core API on :5080 (second terminal)
npm run build             # production Angular build
dotnet build api/FlociLab.Api
dotnet test api/FlociLab.Api.Tests

# content/API end-to-end (requires the API running)
npm run validate:content   # tsx scripts/validate-content.mjs
```

Definition of done:

- `dotnet build` clean; `dotnet test` green.
- `npm run build` clean (no budget errors).
- API endpoints verified with curl; all lesson and challenge solution flows validated end-to-end.
- No console errors in the browser; responsive at 390 px; keyboard accessible controls.
- README, TASKBOARD and this contract agree with the implementation.

---

## 7. Simulated data-plane services (added later)

Beyond function apps, the lab simulates four Azure data-plane services. State fields:
`containers` (blob), `serviceBus` (namespace `sb-floci-lab`), `eventHubs` (`eh-floci-lab`),
`keyVaults`. All names/values are case-sensitive except where noted; DTOs redact vault secret
values as `***` (with a masked `preview`).

### 7.1 Blob storage
Container `{name, publicAccess: off|blob|container, blobs[]}`; blob `{name, content, size,
contentType, lastModified}` (content is a short string in the sim). HTTP: create container,
upload/list/get/delete blob. CLI: `floci storage container create <name> [--public-access blob]`,
`floci storage blob upload <container> <blob> "<content>"`, `floci storage blob list <container>`,
`floci storage blob download <container> <blob>`, `floci storage blob delete <container> <blob>`.

### 7.2 Service Bus
Queue/topic/subscription messages: `{id, body, enqueuedAt, deliveryCount, lockedBy, lockToken, lockedUntilUtc}`.
Send to queue appends; send to topic fans out a copy per subscription. Receive pops the oldest
unlocked message, sets lockToken and lockedUntilUtc (now + 30s, the real peek-lock default),
increments deliveryCount. Complete removes by lockToken.
Abandon unlocks; at deliveryCount ≥ 3 the message moves to deadLetters with reason
`MaxDeliveryCountExceeded`. Locks also expire lazily: on any SB read path (receive,
complete/abandon lookup, state DTO, queue triggers) a lock past lockedUntilUtc is released —
expiry only unlocks (deliveryCount unchanged, no dead-letter; DLQ stays abandon-driven) — and
settling with an expired token fails with an "expired" explanation. CLI: `floci sb queue create <name>`, `floci sb topic create <name> [--subscription <s>]`,
`floci sb send <queue|topic> "<body>"`, `floci sb receive <queue|topic/sub>`, `floci sb complete <target> <lockToken>`,
`floci sb abandon <target> <lockToken>`, `floci sb list`.

### 7.3 Event Hubs
Hub `{name, partitions, events[], consumerOffsets}`. Send appends to partition
`hash(partitionKey) % partitions` (round-robin when no key); offset = per-partition sequence.
Read (consumer group, default `$Default`) returns events from the group's cursor in append
order and advances it. CLI: `floci eh create <name> [--partitions n]`, `floci eh send <hub> "<body>" [--key <k>]`,
`floci eh read <hub> [--group <g>] [--count n]`, `floci eh list`.

### 7.4 Key Vault
Vault `{name, vaultUri, accessPolicies[{principal, permissions[]}], secrets[{name, value,
preview, enabled, version, updatedAt}]}`. Setting a secret bumps version. Show/list require the
principal (`you` by default, or an app name / its managed-identity principal id) to hold `get`/`list`;
otherwise 403 with a helpful message. App setting value
`@Microsoft.KeyVault(VaultName=<v>;SecretName=<s>)` is a *reference*: the `vaultReference` check
verifies the setting string plus the vault secret's existence/enabled state.
CLI: `floci kv create <name>`, `floci kv secret set <vault> <name> "<value>"`,
`floci kv secret show <vault> <name> [--principal <p>]`, `floci kv secret list <vault>`,
`floci kv grant <vault> <principal> <get,list,...>`.

### 7.5 Function-apps deep dive support
`AppResource.plan` (`Consumption|Premium|Dedicated`, default Consumption) and
`identityPrincipalId` (null until assigned). `az functionapp identity assign --name <app>` assigns
a deterministic principal id `principal-<app>`. `addFunction` op / `floci function add <app> <name> [--trigger http|timer|queue|blob]`
registers extra functions; timer functions fire via `floci trigger fire <app> <fn>` (or
`POST /api/apps/{app}/triggers/{fn}/fire`), incrementing `FunctionRef.invocations`.
`functionInvoked` check asserts counts. HTTP invoke of a non-default function returns
`{fn} invoked (name={name})`; the repo function returns `Hello, {name}!`.

### 7.6 New checks
`blobContainer{name}`, `blob{container,name?,exists?,contentIncludes?,minCount?}`,
`sbQueue{name,messageCount?,deadLetterCount?}`, `sbTopic{name,subscription?,messageCount?}`,
`eventHub{name,minEvents?,bodyIncludes?}`, `keyVault{name,secret?,exists?,valueEquals?,enabled?}`,
`functionInvoked{app,function,minCount?,count?}`, `vaultReference{app,key,vault,secret}`,
plus `appExists.plan/identityAssigned`. New setup ops: `setPlan`, `assignIdentity`, `addFunction`,
`createContainer`, `seedBlob`, `createSbQueue`, `createSbTopic`, `seedSbMessage`, `createEventHub`,
`seedEvent`, `createKeyVault`, `setVaultSecret`, `grantVaultAccess`.

---

## 8. Simulated Cosmos DB + Table Storage

### 8.1 Cosmos DB (SQL API)
Account `cosmos-floci-lab`. Db `{name, containers[]}`; container `{name, partitionKeyPath
(default "/category"), items[]}`; item `{id, partitionKey, body (JSON text, stored verbatim),
etag, lastModified}`. An item's identity is `(id, partitionKey)` — the same id in two partitions
coexists. Create conflicts (409) when `(id,pk)` exists; `upsert` overwrites; replace with a stale
`If-Match` etag fails 412. Query: all items, or `WHERE c.<field> = '<value>'` equality filter on
the JSON body (single predicate; missing field = no match).
CLI: `floci cosmos db create <name>`, `floci cosmos container create <db> <name> [--pk /category]`,
`floci cosmos item create <db> <container> --id <id> --pk <v> --body '<json>'`,
`floci cosmos item read <db> <container> --id <id> --pk <v>`,
`floci cosmos item upsert <db> <container> --id <id> --pk <v> --body '<json>' [--if-match <etag>]`,
`floci cosmos item delete <db> <container> --id <id> --pk <v>`,
`floci cosmos item query <db> <container> [--where "c.category='books'"]`.

### 8.2 Table Storage
Table `{name, entities[]}`; entity `{partitionKey, rowKey, properties{}, etag, timestamp}`.
Upsert by (pk,rk); replace with stale etag → 412. List optionally filtered by partitionKey.
CLI: `floci table create <name>`,
`floci table entity upsert <table> --pk <pk> --rk <rk> --props "name=...,city=..."`,
`floci table entity get <table> --pk <pk> --rk <rk>`,
`floci table entity delete <table> --pk <pk> --rk <rk>`,
`floci table entity list <table> [--pk <pk>]`.

### 8.3 Checks + setup ops
Checks: `cosmosDb{name}`, `cosmosContainer{db,name}`,
`cosmosItem{db,container,id?,partitionKey?,exists?,minCount?,bodyIncludes?}`,
`table{name}`, `tableEntity{table,partitionKey?,rowKey?,exists?,minCount?}`.
Ops: `createCosmosDb`, `createCosmosContainer`, `seedCosmosItem`, `createTable`, `seedTableEntity`
(seed* auto-creates parents).

### 8.4 Endpoints
`POST /api/cosmos/dbs {name}`; `POST /api/cosmos/dbs/{db}/containers {name, partitionKeyPath?}`;
`POST /api/cosmos/dbs/{db}/containers/{c}/items {id, partitionKey, body, upsert?}`;
`GET …/items/{id}?partitionKey=` → `{item}`; `PUT …/items/{id} {partitionKey, body, ifMatch?}`;
`DELETE …/items/{id}?partitionKey=`; `POST …/items/query {where?}` → `{items, count}`;
`POST /api/tables {name}`; `POST /api/tables/{t}/entities {partitionKey,rowKey,properties,upsert?,ifMatch?}`;
`GET /api/tables/{t}/entities/{rk}?partitionKey=` → `{entity}`; `DELETE …/entities/{rk}?partitionKey=`;
`GET /api/tables/{t}/entities?partitionKey=` → `{entities}`.
409 conflict / 412 etag mismatch / 404 missing use the standard `{error}` envelope.

---

## 9. Simulated Azure SQL + Azure Cache for Redis

### 9.1 Azure SQL (embedded T-SQL subset engine)
Server `sql-floci-lab`; databases `{name, tables[]}`; table `{name, columns[{name,type}], rows[]}`;
row values are normalized strings. `POST /api/sql/dbs/{db}/exec {sql}` (and CLI
`floci sql exec "<sql>" --db <name>`, `--db` optional = first database) parses ONE statement:

- `CREATE DATABASE <name>` / `DROP TABLE <name>`
- `CREATE TABLE <name> (<col> <TYPE>, ...)` — types stored verbatim (INT, VARCHAR(100), …)
- `INSERT INTO <t> [(cols)] VALUES (<lit>, ...)` — positional or named; missing cols = ''
- `SELECT *|<cols> FROM <t> [WHERE <col> = <lit> [AND ...]] [ORDER BY <col>]`
- `UPDATE <t> SET <col>=<lit> [, ...] WHERE <col> = <lit> [AND ...]`
- `DELETE FROM <t> [WHERE ...]`

Keywords case-insensitive; identifiers bare or [bracketed]; literals: 'strings' ('' escape),
numbers, NULL. Unknown table/column or syntax errors → 400 with a T-SQL-flavoured message.
Response `{columns: string[]|null, rows: [{col: val}]|null, affected: number}`.
CLI also: `floci sql db create <name>`.

### 9.2 Azure Cache for Redis
Caches `{name, keys[]}`; key `{key, type: string|hash|list|set, stringValue?, hashValue?,
listValue?, setValue?, expiresAtUtc?}`. Default cache `redis-floci-lab` seeded empty.
Expiry is lazy (swept on any read/write + state DTO). Command execution via
`POST /api/redis/caches/{cache}/exec {command}` → `{result: string}` and CLI
`floci redis <cache> <COMMAND> [args...]` / `floci redis cache create <name>`.
Commands (case-insensitive verb): `PING`, `SET k v [EX sec]`, `GET k`, `DEL k`, `EXISTS k`,
`EXPIRE k sec`, `TTL k` (-1 persist, -2 missing), `INCR k`, `DECR k`, `APPEND k v`,
`HSET k f v [f v...]`, `HGET k f`, `HGETALL k`, `HDEL k f...`, `LPUSH k v...`, `RPUSH k v...`,
`LRANGE k start stop` (negatives from tail), `LLEN k`, `SADD k m...`, `SREM k m...`,
`SMEMBERS k`, `SCARD k`, `KEYS pattern` (`*` glob on prefix/suffix), `FLUSHDB`.
Wrong-type access → `WRONGTYPE Operation against a key holding the wrong kind of value` (exit 1 in CLI).
GET/HGET missing → `(nil)`. SET returns `OK`, INCR returns the new integer.

### 9.3 Checks + setup ops
Checks: `sqlDb{name}`, `sqlTable{db,name}`, `sqlRows{db,table,minCount?,exists?}`,
`redisKey{cache?,key,exists?,type?,valueEquals?}` (cache defaults to first cache),
`redisKeys{cache?,minCount?}`.
Ops: `createSqlDb`, `createSqlTable{db,name,columns}`, `seedSqlRow{db,table,row}` (auto-creates
parents; columns inferred from row keys if table new), `createRedisCache`.
Endpoints: `POST /api/sql/dbs {name}`, `POST /api/sql/dbs/{db}/exec {sql}`,
`POST /api/redis/caches {name}`, `POST /api/redis/caches/{cache}/exec {command}`.

---

## 10. Real mode (bridge to the actual floci-az emulator)

Everything above is the SIMULATOR (in-memory, :5080). Real mode talks to the actual
floci-az container on `http://localhost:4577` (env `FLOCI_AZ_URL`, default that) and the
Floci UI on `http://localhost:4500`. The emulator is the source of truth; Floci Lab keeps
no shadow state for real resources.

### 10.1 Access paths (verified against skill + docs)
- **Data plane (Blob/Table/Queue)**: `AZURE_STORAGE_CONNECTION_STRING` from `floci az env -o text`
  (parse at runtime; endpoints use `localhost.floci.io:4577`). Backend may shell to `az`
  (installed) with that env, or sign REST calls.
- **ARM/control plane**: plain HTTP on :4577 `/subscriptions/{00000000-0000-0000-0000-000000000001}/resourceGroups/{rg}/providers/Microsoft.{...}/...`
  (PostgreSQL/MySQL/SQL/Redis/ServiceBus/EventHub namespaces verified to answer).
- **Cosmos data plane**: `/{account}-cosmos/dbs` REST (auth to be probed; emulator master key).
- **Key Vault data plane**: `/{account}-keyvault/` paths (auth to be probed; else `az keyvault`).
- **Functions**: deploy protocol from `deploy.sh` (admin `PUT /{account}-functions/admin/apps/{app}`,
  zip upload, invoke `GET /{account}-functions/api/{app}/{fn}`).
- **Engines**: Postgres/MySQL/Redis/SQL servers become Docker containers; query via
  `docker exec <container> psql/mysql/sqlcmd/redis-cli` discovered by name/port.
- **SB/EH data plane**: AMQP sidecars (Artemis), default **mocked** — real brokers need envs
  `FLOCI_AZ_SERVICES_SERVICE_BUS_MOCKED=false`, `..._START_ON_BOOT=true`, ports 5673/5674,
  and EH equivalents; connection string `Endpoint=sb://localhost:5673;SharedAccessKeyName=RootManageSharedAccessKey;SharedAccessKey=devkey;UseDevelopmentEmulator=true`.
  When the sidecar is down, endpoints return HTTP 503 `{error}` naming the env to set — never fake success.

### 10.2 Endpoints (all under /api/real, errors `{error}` + apt status)
- `GET /status` → `{reachable, azCli, account, endpoint, uiUrl}`
- Blob: `GET /blob/containers`, `POST /blob/containers {name}`, `POST /blob/containers/{c}/upload {name, content}`,
  `GET /blob/containers/{c}/blobs`, `GET /blob/containers/{c}/blobs/{b}` → `{name, content}`, `DELETE` container/blob
- Table: `GET /table/tables`, `POST /table/tables {name}`, `POST /table/tables/{t}/entities {partitionKey,rowKey,properties}`,
  `GET /table/tables/{t}/entities?pk=`, `DELETE /table/tables/{t}/entities/{rk}?pk=`
- KV: `GET /kv/vaults`, `POST /kv/vaults {name}`, `PUT /kv/vaults/{v}/secrets/{s} {value}`, `GET /kv/vaults/{v}/secrets/{s}`, `GET /kv/vaults/{v}/secrets`
- Cosmos: `GET /cosmos/dbs`, `POST /cosmos/dbs {id}`, `GET /cosmos/dbs/{db}/containers`, `POST …/containers {id, partitionKeyPath?}`,
  `POST …/items {id, partitionKey, body, upsert?}`, `GET …/items/{id}?pk=`, `DELETE …/items/{id}?pk=`, `POST …/items/query {sql?}` (default `SELECT * FROM c`)
- Functions: `POST /functions/deploy {appName, projectDir?}` → `{steps: string[]}` (publish MyFunctionApp via
  `dotnet publish`, zip from publish root, PUT admin app + function, mirroring deploy.sh);
  `GET /functions/invoke/{app}/{fn}?name=` → passthrough `{status, body}`
- Postgres: `POST /postgres/servers {name, adminUser, adminPassword, version?}`,
  `GET /postgres/servers`, `GET /postgres/servers/{name}/connect`,
  `POST /postgres/servers/{name}/query {sql, database?}` → `{columns, rows}` (docker exec psql -t -A -F '|' )
- MySQL: same shape under `/mysql/…` (docker exec mysql batch)
- SQL: `POST /sql/servers {name, adminUser, adminPassword}`, `GET /sql/servers`,
  `POST /sql/servers/{name}/databases {name}`, `POST /sql/servers/{name}/query {sql, database}` (docker exec sqlcmd)
- Redis: `POST /redis/caches {name}`, `GET /redis/caches`, `POST /redis/caches/{cache}/exec {command}` → `{result}` (docker exec redis-cli)
- SB: `GET /sb/queues`, `POST /sb/queues {name}`, `POST /sb/queues/{q}/send {body}`,
  `POST /sb/queues/{q}/receive` → peek-lock receive held server-side keyed by lockToken,
  `POST /sb/queues/{q}/complete {lockToken}`, `POST /sb/queues/{q}/abandon {lockToken}`,
  `POST /sb/queues/{q}/peek` → messages w/o locking; topics: `GET/POST /sb/topics`, `POST /sb/topics/{t}/messages {body}`,
  subscriptions mirror queues under `/sb/topics/{t}/subscriptions/{s}/…`
- EH: `GET /eh/hubs`, `POST /eh/hubs {name}`, `POST /eh/hubs/{h}/send {body, partitionKey?}`, `POST /eh/hubs/{h}/read {count?}` → events

Timeouts: process/HTTP calls ≤30s (server creation ≤120s once, image pull excluded — surface progress via `{error}`/steps text).

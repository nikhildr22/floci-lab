import type { ReferenceSection } from '../core/models';

export const REFERENCE: ReferenceSection[] = [
  {
    id: 'floci-basics',
    title: 'Floci basics',
    icon: 'cloud',
    cards: [
      {
        id: 'floci-account',
        title: 'Account, endpoint & URLs',
        icon: 'cloud',
        summary: 'The pre-provisioned lab account and the function URL pattern.',
        body: `Floci AZ is a local Azure emulator. This lab is pre-provisioned — no sign-in, no billing.

- Account: \`devstoreaccount1\`
- Endpoint: \`http://localhost:4577\`
- Region: \`westus\`; resource group: \`rg-floci-lab\`
- Storage account: \`devstoreaccount1\` (blob, queue, table)

Function URL pattern:

\`http://localhost:4577/devstoreaccount1-functions/api/{app}/{function}?name=CI\`

For this lab \`{app}\` is \`hello-lab\` and \`{function}\` is \`HelloHttp\`. Add \`&slot=staging\` to call the staging slot instead of production.`
      },
      {
        id: 'floci-script-root',
        title: 'Why the script root exists',
        icon: 'settings',
        summary: 'Floci nests each function under /home/site/wwwroot — the host must be pointed there.',
        body: `Floci copies each deployed function into its own folder: \`/home/site/wwwroot/HelloHttp\`.

A .NET isolated publish puts \`.azurefunctions/\` at the package root, so the host must be told to look in that nested per-function folder. The effective script root is the app script root, or the \`AzureWebJobsScriptRoot\` setting if the app value is unset:

\`/home/site/wwwroot/HelloHttp\`

- Good: app script root set (Resources panel, \`updateApp\`, or the deploy task \`scriptRoot\` input)
- Also good: setting \`AzureWebJobsScriptRoot=/home/site/wwwroot/HelloHttp\`
- Broken: neither set — the host starts and finds no functions, and invocation returns 500`
      }
    ]
  },
  {
    id: 'deploy-contract',
    title: 'Deploy contract',
    icon: 'list',
    cards: [
      {
        id: 'contract-checklist',
        title: 'The 8 deploy conditions',
        icon: 'check',
        summary: 'Every condition a successful deploy and invoke depends on.',
        body: `A deploy only counts when the whole chain holds. Miss one and you get 404, 500, or 503:

- The app exists, by exact name (\`hello-lab\`)
- An artifact exists, published and packaged
- \`.azurefunctions/\` sits at the ZIP root (\`rootValid\`)
- App stack matches the repo: \`DOTNET-ISOLATED|10.0\` for \`net10.0\`
- Setting \`FUNCTIONS_WORKER_RUNTIME=dotnet-isolated\` is present
- Effective script root is \`/home/site/wwwroot/HelloHttp\`
- The target slot has a deployment
- The app status is \`running\`, not \`stopped\`

Deploying records a version; it does not prove the host can start. That is what the smoke test is for.`
      },
      {
        id: 'zip-root-rule',
        title: 'The ZIP root rule',
        icon: 'package',
        summary: 'Zip the contents of publish/, never the publish folder itself.',
        body: `\`dotnet publish ... -o publish\` writes \`MyFunctionApp.dll\`, \`host.json\`, and \`.azurefunctions/functions.metadata\` into \`publish/\`.

The ZIP root must be that folder's contents, because Floci looks for \`.azurefunctions/\` beside the DLL at the archive root.

- Right: run zip with \`workingDirectory: publish\`
- Wrong: zip from the repo root — entries land under \`publish/\`, so \`.azurefunctions/\` is one level too deep

Check the artifact before deploying: \`rootValid\` must be true and the file list must include \`.azurefunctions/functions.metadata\` at the top level.`
      }
    ]
  },
  {
    id: 'pipeline-yaml',
    title: 'Pipeline YAML',
    icon: 'terminal',
    cards: [
      {
        id: 'pipeline-shape',
        title: 'Stages, variables & dependsOn',
        icon: 'list',
        summary: 'Top-level shape, variable expansion, and stage ordering.',
        body: `Top-level shape (short form):

trigger: main
variables:
  appName: hello-lab
  functionName: HelloHttp
stages:
  - stage: Build
    steps: [...]

- \`$(appName)\` expands from \`variables:\`; built-ins are \`$(account)\` and \`$(endpoint)\`
- Secret variables such as \`$(STORAGE_CONNECTION_STRING)\` resolve from the secret store and are masked in logs
- Undefined variables expand to empty, so a missing \`variables:\` block silently breaks names
- Stages run in authored order; a failed stage skips every later stage
- \`dependsOn: Build\` requires that stage to have succeeded first`
      },
      {
        id: 'pipeline-script-steps',
        title: 'script: commands',
        icon: 'terminal',
        summary: 'The simulated shell commands: publish, zip, curl smoke, az settings and swap.',
        body: `- \`dotnet publish MyFunctionApp -c Release -o publish\` — creates the artifact (\`published\`)
- \`zip -qr fn.zip .\` — packages it; add \`workingDirectory: publish\` or the root is nested
- \`curl "http://localhost:4577/.../HelloHttp?name=CI"\` — smoke test; a non-2xx response fails the step
- \`az functionapp config appsettings set --name hello-lab --settings "K=V"\` — sets app settings
- \`az functionapp deployment slot swap --name hello-lab --slot staging --target-slot production\` — swaps slots
- \`dotnet test\`, \`echo ...\` — succeed; other commands are simulated no-ops`
      },
      {
        id: 'pipeline-tasks',
        title: 'Task types',
        icon: 'play',
        summary: 'Deploy, settings, manage/swap, CLI — and the guardrail on everything else.',
        body: `- \`AzureFunctionApp@2\` — deploy; inputs \`appName\` (required), \`package\`, \`slot\`, \`scriptRoot\`, \`functionName\`. A \`scriptRoot\` input also sets the app script root
- \`AzureAppServiceSettings@1\` — inputs \`appName\` and an \`appSettings: |\` literal block of \`KEY=VALUE\` lines
- \`AzureAppServiceManage@0\` — \`action: Swap Slots\` with \`sourceSlot\`/\`targetSlot\`, or \`Start\` / \`Stop\`
- \`AzureCLI@2\` — runs supported \`az\` commands from \`inlineScript\`
- No-ops: \`UseDotNet@2\`, \`NodeTool@0\`, \`PublishPipelineArtifact@1\`, \`PublishBuildArtifacts@1\`, \`DownloadPipelineArtifact@2\`
- Anything else fails the step as an unsupported task — that guardrail is deliberate`
      }
    ]
  },
  {
    id: 'error-decoder',
    title: 'Error decoder',
    icon: 'alert',
    cards: [
      {
        id: 'error-404',
        title: '404 — not found',
        icon: 'search',
        summary: 'Wrong app name, empty slot, or unknown function.',
        body: `- \`App '...' was not found\` — name typo or app never created. Compare \`$(appName)\` with the Resources app name, character by character
- \`No deployment in slot '...'\` — app exists but that slot is empty; deploy first, or call the slot that holds a version
- \`Function '...' is not registered\` — only \`HelloHttp\` exists in this repo; check the function segment of the URL

404 is about addressing: account, app, function, slot. Fix the name before debugging the host.`
      },
      {
        id: 'error-500-503',
        title: '500 & 503 — host will not start',
        icon: 'alert',
        summary: 'Script root, worker runtime, stack mismatch (code 150), or a stopped app.',
        body: `- \`500 ... Function host failed to start: expected script root '/home/site/wwwroot/HelloHttp' but found '(unset)'\` — set the app script root or \`AzureWebJobsScriptRoot\`, then re-run
- \`500 ... FUNCTIONS_WORKER_RUNTIME is '...', expected 'dotnet-isolated'\` — set the worker runtime setting
- \`503 ... exited with code 150: stack DOTNET-ISOLATED|8.0 cannot run net10.0\` — update the app stack to \`DOTNET-ISOLATED|10.0\` and redeploy
- \`503 ... Function app ... is stopped\` — start/restart the app

Both 500 and 503 can follow a green Deploy stage: deploying records the package, invoking starts the host.`
      },
      {
        id: 'error-zip',
        title: 'ZIP-root errors',
        icon: 'package',
        summary: 'Nested .azurefunctions/, or an artifact that was never published/packaged.',
        body: `- \`ZIP root is wrong: '.azurefunctions/' is nested under 'publish/'\` — zip from inside \`publish/\` (\`workingDirectory: publish\`)
- \`Artifact was not published\` / \`was not packaged\` — run \`dotnet publish ... -o publish\`, then zip, in that order
- Artifact files listed as \`publish/MyFunctionApp.dll\` etc. — the whole folder was zipped; the contents should be at the root

Same files, one folder too deep, broken host. Check \`rootValid\` before you blame the app.`
      }
    ]
  },
  {
    id: 'operate',
    title: 'CLI, secrets & slots',
    icon: 'terminal',
    cards: [
      {
        id: 'cli-cheat-sheet',
        title: 'az / floci cheat sheet',
        icon: 'terminal',
        summary: 'The CLI dock subset — same lab state as the panels.',
        body: `- \`floci status\` — account, apps, artifact, last run at a glance
- \`floci apps\` — list apps with stack, status, slot versions
- \`floci inspect hello-lab\` — stack, runtime, script root, settings, slots, function endpoint
- \`az functionapp create --name hello-lab --stack "DOTNET-ISOLATED|10.0" --runtime dotnet-isolated --script-root /home/site/wwwroot/HelloHttp\`
- \`az functionapp config appsettings set --name hello-lab --settings "LOG_LEVEL=debug"\`
- \`az functionapp deployment slot swap --name hello-lab --slot staging --target-slot production\`
- \`az functionapp restart --name hello-lab\`
- \`curl "http://localhost:4577/devstoreaccount1-functions/api/hello-lab/HelloHttp?name=CLI"\`

Type \`help\` in the CLI dock for the exact supported subset. Unknown commands exit 1 with a hint.`
      },
      {
        id: 'secrets-and-settings',
        title: 'Secrets & settings',
        icon: 'key',
        summary: 'Reference the secret variable; never paste the key. Redaction is not breakage.',
        body: `Reference secrets, never copy them into YAML:

AzureWebJobsStorage=$(STORAGE_CONNECTION_STRING)

- Put that line inside the \`appSettings: |\` literal block of \`AzureAppServiceSettings@1\`
- The lab resolves \`$(STORAGE_CONNECTION_STRING)\` from the secret store at run time and masks it in logs
- \`AccountKey=\` or \`DefaultEndpointsProtocol=\` in YAML means a leaked key — rotate it and remove it
- The UI shows secret settings as \`***\`; that is redaction in the state response, not a broken setting

Settings that carry the contract: \`FUNCTIONS_WORKER_RUNTIME=dotnet-isolated\`, \`AzureWebJobsStorage\`, and optionally \`AzureWebJobsScriptRoot=/home/site/wwwroot/HelloHttp\`.`
      },
      {
        id: 'slots-and-rollback',
        title: 'Slots, swap & rollback',
        icon: 'swap',
        summary: 'Verify in staging, swap to production — swap again to roll back.',
        body: `Every app gets \`production\` and \`staging\` slots. Settings are shared by both slots; deployments are not.

- Deploy the new drop with \`slot: staging\` on \`AzureFunctionApp@2\`
- Smoke the staging URL: append \`&slot=staging\`
- Swap \`staging\` → \`production\` to promote; production serves the new version instantly, staging keeps the previous one
- Rollback is the same swap in reverse — the old release is already there, no rebuild or redeploy

A swap is recorded with the production version transition (\`v1 → v2\`, or \`v2 → v1\` on rollback), so you can verify promotion actually happened.`
      }
    ]
  },
  {
    id: 'local-workflow',
    title: 'Local workflow',
    icon: 'play',
    cards: [
      {
        id: 'run-the-lab',
        title: 'npm run api / npm start',
        icon: 'play',
        summary: 'API on :5080, Angular on :4200 with /api proxied.',
        body: `From \`floci-lab/\`, in two terminals:

npm run api
npm start

- \`npm run api\` — ASP.NET Core API on \`http://localhost:5080\`
- \`npm start\` — Angular dev server on \`http://localhost:4200\`; \`/api\` is proxied to the API
- \`npm run dev\` — both processes together (\`scripts/dev.mjs\`)
- \`npm run build\` — production Angular build

State is in-memory and resets when the API restarts. If the UI says the API is offline, start \`npm run api\` first — the panel cannot load lab state without it.`
      },
      {
        id: 'real-deploy-script',
        title: 'The real deploy.sh',
        icon: 'rocket',
        summary: 'Outside the simulator, ./deploy.sh deploys to real Floci with the same contract.',
        body: `In the wider workspace root (next to \`MyFunctionApp/\`), the real Floci deploy script mirrors the lab pipeline:

./deploy.sh hello-lab HelloHttp MyFunctionApp

- Publishes with \`dotnet publish ... -o publish/\`
- Packages by zipping from inside \`publish/\` — and verifies \`.azurefunctions/\` is at the ZIP root
- Creates/updates the app with stack \`DOTNET-ISOLATED|10.0\` and environment \`AzureWebJobsScriptRoot=/home/site/wwwroot/HelloHttp\`
- Uploads the function, then invokes it with \`?name=Deploy\`

Same contract as the simulator, against the real emulator on \`http://localhost:4577\`: publish → zip from \`publish/\` → matching stack → script root → invoke.`
      }
    ]
  },
  {
    id: 'more-services',
    title: 'More Azure services',
    icon: 'layers',
    cards: [
      {
        id: 'cosmos-db',
        title: 'Cosmos DB',
        icon: 'cube',
        summary: 'Globally distributed NoSQL with provisioned RU/s — or pick relational when joins rule.',
        body: `Cosmos DB is Azure's globally distributed NoSQL database. Pick the SQL API for JSON documents addressed by a partition key, or another API when you need Mongo/Cassandra shapes.

- Provision throughput in RU/s (request units): predictable latency, billed whether used or not
- Multi-region writes and automatic failover for global apps
- Consistency from strong down to eventual — stronger costs latency
- Item = one JSON document; query by partition key to stay cheap

Choose Cosmos when data is document-shaped, globally read/written, and latency-critical. Choose relational (Azure SQL) when it is normalized tables with joins and cross-table transactions — integrity rules matter more than geo-scale.

In this lab (account \`cosmos-floci-lab\`), try the SQL API subset:

floci cosmos db create catalog
floci cosmos container create catalog products --pk /category
floci cosmos item create catalog products --id p1 --pk books --body '{"id":"p1","category":"books","title":"Dune"}'

- Identity is \`(id, partitionKey)\`: \`p1\` can live in \`books\` and \`movies\` as different items, and reads must name \`--pk\`
- \`upsert\` overwrites that pair; \`--if-match <etag>\` makes a stale replace fail 412 (creating an existing pair fails 409)
- Query one partition: \`floci cosmos item query catalog products --where "c.category='books'"\``
      },
      {
        id: 'table-queue-storage',
        title: 'Table & Queue Storage',
        icon: 'package',
        summary: 'The simple services beside Blob: keyed rows and plain queues in the storage account.',
        body: `Storage accounts (like \`devstoreaccount1\`) bundle three simple services beside Blob:

- **Table Storage**: semi-structured entities keyed by partition + row key — cheap, massive, schemaless-ish rows
- **Queue Storage**: simple messages, at-least-once delivery, retained 7 days — the lightweight background-work queue
- **Blob Storage**: unstructured objects (files, images) — large payloads, not queryable rows

Table vs Blob: query and update fields in place → Table; store the file itself → Blob. Need rich transactions, ordering, or dead-lettering → graduate to Service Bus queues.

In this lab, model rows directly:

floci table create customers
floci table entity upsert customers --pk customers-emea --rk c100 --props "name=Ada,city=Berlin"
floci table entity delete customers --pk customers-emea --rk c100

Identity is \`(partitionKey, rowKey)\`: upsert overwrites the same pair, different pairs coexist, and listing by \`--pk\` scans just that partition.`
      },
      {
        id: 'app-service',
        title: 'App Service vs Functions',
        icon: 'cloud',
        summary: 'Always-on web apps on a plan you size — or event-driven Functions when work arrives as events.',
        body: `App Service runs always-on web apps and APIs on a plan you size yourself. Functions run event-driven code.

- **App Service**: predictable and warm — websockets, stateful sessions, heavy HTTP APIs
- **Functions Consumption**: scale-to-zero, pay per execution — sporadic triggers, bursty jobs
- **Functions Premium**: warm Functions when you want events without cold starts

az functionapp create --name x --stack "DOTNET-ISOLATED|10.0" --plan Premium

Same settings and slots story in both. Reach for App Service when the process must stay up; reach for Functions when work arrives as events.`
      },
      {
        id: 'managed-identity',
        title: 'Managed Identity',
        icon: 'key',
        summary: 'A resource-owned principal for passwordless access — system-assigned vs user-assigned.',
        body: `Managed identity lets a resource authenticate with its own Entra principal — no client secret in config, nothing to rotate, nothing to leak.

- **System-assigned**: created with the resource, dies with it. One per app (\`principal-<app>\` in this lab)
- **User-assigned**: standalone and shareable across resources; you manage its lifecycle

az functionapp identity assign --name hello-lab

Assign one, then grant RBAC or vault access policies to the principal instead of sharing keys. It is the passwordless default for Key Vault secret references, Blob Storage, and Service Bus.`
      },
      {
        id: 'api-management',
        title: 'API Management',
        icon: 'shield',
        summary: 'A gateway front door: auth, quotas, and policies in front of your APIs.',
        body: `API Management is a gateway in front of your APIs: one managed front door for auth, quotas, and policy.

- Validate keys, JWTs, or OAuth claims before traffic reaches the backend
- Throttle and quota per caller so one client cannot starve the rest
- Policies (XML): set or transform headers, rewrite URLs, add CORS, cache responses
- Revisions and versions: publish a new API shape without breaking current callers

Reach for it when several consumers share an API and you need cross-cutting rules in one place — not for a single internal function call.`
      },
      {
        id: 'azure-sql',
        title: 'Azure SQL',
        icon: 'list',
        summary: 'Managed relational T-SQL: DTU vs vCore vs Hyperscale, and SQL vs Postgres/MySQL in Azure.',
        body: `Azure SQL is Microsoft's managed relational database (server \`sql-floci-lab\` in this lab): normalized tables, T-SQL, transactions, joins, and constraints — the system of record for most business apps.

- **DTU tiers**: one bundled number for compute, storage, and IO. Simple to pick, coarse to tune
- **vCore tiers**: size CPU and memory separately from storage; granular, and cheaper with Azure Hybrid Benefit
- **Hyperscale**: compute and storage scale separately, with fast backups/clones and read replicas for reporting offload

Azure SQL vs the open-source engines in Azure: pick SQL for T-SQL compatibility, SQL Server tooling, and EF Core's first-class provider. Pick **Azure Database for PostgreSQL** for the Postgres ecosystem and extensions, or **for MySQL** for existing MySQL estates — same managed idea, different dialect and community.

In this lab:

floci sql exec "CREATE DATABASE appdb"
floci sql exec "SELECT id, name FROM employees WHERE city = 'Berlin'" --db appdb

EF Core maps \`DbContext\`/\`DbSet\` types to tables and translates LINQ to T-SQL; migrations evolve the schema.`
      },
      {
        id: 'redis',
        title: 'Redis & Azure Cache for Redis',
        icon: 'key',
        summary: 'Managed Redis: Azure Cache vs Managed Redis, persistence, clustering, and when a cache is not a database.',
        body: `Azure Cache for Redis puts managed Redis in front of your real store: in-memory strings, hashes, lists, and sets with TTLs, served sub-millisecond. The classic service is tiered (Basic/Standard/Premium — Premium adds persistence, clustering, and zone redundancy); **Azure Managed Redis** is the newer fully managed successor.

- **Use cases**: cache-aside in front of SQL/Cosmos, sessions, \`INCR\` counters and rate limits, leaderboards, small lists/queues
- **Persistence** (Premium/Managed): RDB snapshots and/or AOF, so a restart is not a cold cache — a basic cache can lose keys on restart or failover
- **Clustering**: Redis Cluster shards keys across nodes so one cache scales past a single node's RAM; replicas per shard cover node loss
- **Eviction**: at \`maxmemory\`, keys are evicted by policy (e.g. \`allkeys-lru\`) — fine for rebuildable data, never for your only copy

In this lab (cache \`redis-floci-lab\`, seeded empty):

floci redis redis-floci-lab SET session:42 "abc123" EX 300
floci redis redis-floci-lab INCR counter:visits

TTL expiry is lazy here; \`GET\` on a missing key returns \`(nil)\`, and the wrong type returns \`WRONGTYPE\`.`
      }
    ]
  },
  {
    id: 'real-floci-az',
    title: 'Real floci-az emulator',
    icon: 'cloud',
    cards: [
      {
        id: 'real-two-worlds',
        title: 'Two worlds: sim vs real',
        icon: 'cloud',
        summary: 'Floci Lab sim on :5080 vs the real floci-az emulator on :4577 + Floci UI on :4500.',
        body: `Floci Lab has two worlds. Do not mix their state.

- **Sim (this app)**: the API on \`http://localhost:5080\` holds everything in memory. Lessons, challenges and the sandbox reset on API restart — nothing here touches Docker
- **Real**: the \`floci-az\` container on \`http://localhost:4577\` plus the Floci UI container on \`http://localhost:4500\`. State lives in the emulator (and in engine containers it spawns), so recreating the container without persistence can lose it

Use the sim to learn the contract fast and fail safely. Use real when you need actual SDKs, \`az\`, or a live engine.

Check what is real before trusting a URL:

floci az status -o json
docker ps

- \`floci az status -o json\` reports the container, image version and \`reachable: true\`
- \`docker ps\` shows \`floci-az\`, \`floci-az-ui\`, and any engine containers (Postgres, MySQL, Redis, ...) the emulator started`
      },
      {
        id: 'real-setup-env',
        title: 'Setup once: floci az setup + env',
        icon: 'settings',
        summary: 'Isolated az cloud + connection-string env — skip either one and az can hit real Azure.',
        body: `Data plane and control plane are wired differently. Get both right once per shell, or \`az\` talks to real Azure.

floci az setup
eval "$(floci az env -o text)"

- \`floci az setup\` registers an isolated az cloud (config under \`~/.floci/az/{container}/\`, your \`~/.azure\` untouched), fetches the emulator CA, and logs in as a service principal. Subscription: \`00000000-0000-0000-0000-000000000001\`; pick any RG, e.g. \`rg-floci-lab\`
- The eval exports \`AZURE_STORAGE_CONNECTION_STRING\` (data plane: storage SDKs and \`az storage ...\` just work), plus after setup \`AZURE_CONFIG_DIR\` and \`REQUESTS_CA_BUNDLE\` — current shell only
- **Leak warning**: control-plane commands (\`az group\`, \`az resource\`, ARM) without the eval use your real config and real cloud. Check \`az cloud show --query name\` — it must be the Floci cloud, not \`AzureCloud\`

This instance runs without TLS, so \`floci az setup\` first needs \`floci az restart\` (enables TLS), then setup again. After the container is recreated its certificate changes — re-run setup when \`floci az env\` warns.`
      },
      {
        id: 'real-functions',
        title: 'Functions for real',
        icon: 'rocket',
        summary: 'deploy.sh: publish → zip publish root → admin PUT apps/functions → invoke URL.',
        body: `The real deploy path is \`deploy.sh\` in the workspace root — \`./deploy.sh {app} {function} [project-dir]\`. It mirrors the lab contract against \`http://localhost:4577\`:

- \`dotnet publish ... -o publish\`, then zip **from inside \`publish/\`** so \`.azurefunctions/\` is at the ZIP root (the script verifies this)
- \`PUT /{account}-functions/admin/apps/{app}\` — creates/updates the app: runtime \`dotnet-isolated\`, stack \`DOTNET-ISOLATED|10.0\`, and environment \`AzureWebJobsScriptRoot=/home/site/wwwroot/{function}\` (the per-function nesting quirk — without it the host starts empty)
- \`PUT /{account}-functions/admin/apps/{app}/functions/{function}\` — uploads the zip (base64 in JSON)
- Invoke: \`GET /{account}-functions/api/{app}/{function}?name=Deploy\`

Redeploy after the container is recreated: the app is gone, so the invoke URL returns 404 until \`deploy.sh\` runs again. In the Floci UI (:4500), the Serverless panel invokes a deployed function with a JSON payload.`
      },
      {
        id: 'real-storage',
        title: 'Blob + Table + Queue storage (real)',
        icon: 'package',
        summary: 'az storage against :4577 via the env connection string; SAS checks the real key.',
        body: `All three storage data planes run in-process on :4577, routed by account prefix: Blob \`/{account}/\`, Table \`/{account}-table/\`, Queue \`/{account}-queue/\`. After \`eval "$(floci az env -o text)"\`, plain \`az storage\` commands target the emulator:

az storage container create --name uploads
az storage blob upload --container-name uploads --name hello.txt --data "hello"
az storage container list
az storage table list
az storage queue list

- The connection string points at \`localhost.floci.io:4577\`; SharedKey signatures are not checked, so SDKs work with any well-formed string
- **SAS caveat**: blob SAS tokens *are* checked against the emulator's real account key — take the key from the floci-az blob docs, not from the exported string, when you need SAS
- ADLS Gen2 (hierarchical namespace) is included for blob

Recreating the container without persistence loses this state — the real-world difference from the sim, which resets on API restart either way.`
      },
      {
        id: 'real-cosmos',
        title: 'Cosmos DB (real)',
        icon: 'cube',
        summary: 'SQL API in-process under /{account}-cosmos/; account creation via az cosmosdb (control).',
        body: `Cosmos DB SQL API runs in-process. Data-plane REST lives under \`/{account}-cosmos/\` — \`GET /{account}-cosmos/dbs\` returns the databases list (a no-auth probe returned 200 with an empty list). Create the account and resource group through the control plane:

az group create -n rg-floci-lab -l westus
az cosmosdb create -n cosmos-floci-lab -g rg-floci-lab

- **Control vs data**: \`az cosmosdb ...\` (ARM, after \`floci az setup\`) manages the account; databases, containers and documents go through the \`/{account}-cosmos/\` data plane. The endpoint answered without a token in probing, so emulator auth is lenient — do not copy real-Azure auth assumptions into SDK code
- SQL API runs in-process here; the other Cosmos APIs run as real containers
- The Floci UI (:4500) has a Cosmos card for browsing accounts`
      },
      {
        id: 'real-key-vault',
        title: 'Key Vault (real)',
        icon: 'lock',
        summary: 'ARM vaults + /{account}-keyvault/ data plane; manage via az/ARM — no UI sidebar entry seen.',
        body: `Vaults are ARM resources (\`Microsoft.KeyVault/vaults\`); the data plane lives under \`/{account}-keyvault/\`. A raw unauthenticated probe returns a \`401\` Bearer challenge, so after \`floci az setup\` the practical path is \`az keyvault\`:

az keyvault secret set --vault-name probe-vault-1 --name api-key --value "s3cr3t"
az keyvault secret show --vault-name probe-vault-1 --name api-key

- ARM list verified live: \`GET /subscriptions/00000000-0000-0000-0000-000000000001/providers/Microsoft.KeyVault/vaults\` returns vaults with \`vaultUri\` like \`https://{vault}.vault.azure.net/\`
- No Key Vault entry was visible in this instance's Floci UI sidebar — manage vaults and secrets via \`az\`/ARM (a Key Vault panel ships in the UI bundle, so check again after UI updates)`
      },
      {
        id: 'real-relational',
        title: 'Relational engines: Postgres/MySQL/SQL (real containers)',
        icon: 'layers',
        summary: 'One container per server via ARM; dynamic ports; docker exec query path.',
        body: `Each server is a real Docker container the emulator spawns (the Docker socket must be mounted). Create via ARM after setup — \`Microsoft.DBforPostgreSQL/flexibleServers\`, \`Microsoft.DBforMySQL/flexibleServers\`, \`Microsoft.Sql/servers\` — then query the container:

- One container per server: \`floci-az-pg-{server}\`, \`floci-az-mysql-{server}\` (verified live with \`postgres:17-alpine\` / \`mysql:8.0\`). Host ports are dynamic — this instance mapped 32768/32769 — so never hard-code 5432/3306; read \`localPort\` from the ARM response or \`docker ps\`
- Postgres has a \`/connect\` convenience: \`GET .../flexibleServers/{server}/connect\` returns ready-made \`psql\`, JDBC, URI and .NET connection strings (verified live)
- Query without a local client: \`docker exec floci-az-pg-{server} psql -U {admin} -d postgres -c "SELECT 1"\` (verified live)
- SQL Server needs its EULA accepted in the ARM create before the container will start
- If a create looks inert, check the \`FLOCI_AZ_SERVICES_*_MOCKED\` envs and container logs first — mocked mode runs no engine
- Floci UI (:4500): the Database section's **Create database server** flow, with a data-plane query editor for Postgres/SQL`
      },
      {
        id: 'real-redis',
        title: 'Redis (real)',
        icon: 'key',
        summary: 'ARM Microsoft.Cache/Redis → Valkey container on a mapped port; AUTH required.',
        body: `Redis is a real container per cache (Valkey image here), started by the emulator when you create an ARM \`Microsoft.Cache/redis\` resource after \`floci az setup\`:

az redis create -n redis-floci-lab -g rg-floci-lab -l westus --sku Basic --vm-size c0

- Container name \`floci-az-redis-{id}\`; the host port comes from a range rooted at \`FLOCI_AZ_SERVICES_REDIS_BASE_PORT\` — read the mapped port from \`docker ps\`, do not assume 6379
- The container requires AUTH (verified: bare \`redis-cli PING\` returns \`NOAUTH\`) — use the cache key with \`redis-cli -a {key}\`, \`docker exec\`, or your SDK against the mapped host port
- Mocked mode exists for this service too — check the \`FLOCI_AZ_SERVICES_REDIS_*\` envs if no container appears
- Floci UI (:4500): the **Azure Cache for Redis** card`
      },
      {
        id: 'real-brokers',
        title: 'Service Bus + Event Hubs (real brokers)',
        icon: 'swap',
        summary: 'Mocked by default — exact envs to run real AMQP sidecars, Atom management, peek-lock.',
        body: `Warning: both brokers are **mocked by default** — management calls answer but no real AMQP traffic flows, and the sidecars are off in this instance (no service envs set on the \`floci-az\` container). To run real Artemis-backed brokers, recreate the container with:

FLOCI_AZ_SERVICES_SERVICE_BUS_MOCKED=false
FLOCI_AZ_SERVICES_SERVICE_BUS_START_ON_BOOT=true

- AMQP binds its own host ports (5673/5674) via sidecars — it does not go through :4577. Event Hubs equivalents: \`FLOCI_AZ_SERVICES_EVENT_HUB_MOCKED=false\` and \`..._START_ON_BOOT=true\`
- Connect Service Bus with \`Endpoint=sb://localhost:5673;SharedAccessKeyName=RootManageSharedAccessKey;SharedAccessKey=devkey;UseDevelopmentEmulator=true\`
- Management: Atom under \`/{account}-servicebus/\` plus ARM \`Microsoft.ServiceBus/namespaces\` (ARM list verified live, currently empty)
- Broker features to exercise: peek-lock receive, sessions, topic subscriptions and rules, dead-lettering
- After recreating the container (or enabling a broker) its certificate changes: re-run \`floci az setup\` before any control-plane \`az\` command`
      }
    ]
  }
];

import type { Lesson } from '../core/models';

/* The base drop: publish into publish/, zip the contents so .azurefunctions/
   lands at the archive root. Used by most lessons with small edits. */
const FULL_PIPELINE = `trigger: main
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
        workingDirectory: publish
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
`;

const BUILD_ONLY = `trigger: main
stages:
  - stage: Build
    displayName: Build & package
    steps:
      - checkout: self
      - script: dotnet publish MyFunctionApp -c Release -o publish
      - script: zip -qr fn.zip .
`;

const NO_VARIABLES = `trigger: main
stages:
  - stage: Build
    displayName: Build & package
    steps:
      - checkout: self
      - script: dotnet publish MyFunctionApp -c Release -o publish
      - script: zip -qr fn.zip .
        workingDirectory: publish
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
`;

const STAGING_PIPELINE = `trigger: main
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
        workingDirectory: publish
  - stage: Deploy
    dependsOn: Build
    steps:
      - task: AzureFunctionApp@2
        inputs:
          appName: $(appName)
          package: fn.zip
          slot: staging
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
      - script: curl "http://localhost:4577/devstoreaccount1-functions/api/$(appName)/$(functionName)?name=Staging&slot=staging"
`;

const LEAKY_PIPELINE = `trigger: main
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
        workingDirectory: publish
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
            AzureWebJobsStorage=DefaultEndpointsProtocol=http;AccountName=devstoreaccount1;AccountKey=FAKEDEVLOCALKEY000000000000000000000000000000000000000000000000000000000000000==;BlobEndpoint=http://127.0.0.1:4577/devstoreaccount1;QueueEndpoint=http://127.0.0.1:4577/devstoreaccount1-queue;TableEndpoint=http://127.0.0.1:4577/devstoreaccount1-table;
  - stage: Smoke
    dependsOn: Deploy
    steps:
      - script: curl "http://localhost:4577/devstoreaccount1-functions/api/$(appName)/$(functionName)?name=CI"
`;

export const LESSONS: Lesson[] = [
  {
    id: 'cloud-tour',
    title: 'Meet your cloud',
    blurb: 'Provision the Floci account, create hello-lab, and learn why .NET isolated needs its own script root.',
    icon: 'cloud',
    level: 'intro',
    setup: [],
    steps: [
      {
        id: 'cloud-tour-map',
        title: 'One account, one region',
        info: true,
        text: `Floci AZ is a local Azure emulator on your machine. The lab starts with a resource group, a storage account, and a secret store — no sign-in, no cloud bill.

- Account \`devstoreaccount1\`, endpoint \`http://localhost:4577\`, region \`westus\`
- Resource group \`rg-floci-lab\`
- Function URL pattern: \`/{account}-functions/api/{app}/{function}\`

Think of this as the subscription you were handed on day one. Everything you deploy lands here.`,
        tip: 'The Resources dock shows the live state. Watch it change as you work.'
      },
      {
        id: 'cloud-tour-create',
        title: 'Create hello-lab',
        text: `Create a function app named \`hello-lab\` with stack \`DOTNET-ISOLATED|10.0\`, runtime \`dotnet-isolated\`, and script root \`/home/site/wwwroot/HelloHttp\`.

Why the script root? Floci copies each function into \`/home/site/wwwroot/{functionName}/\`. .NET isolated expects \`.azurefunctions/\` at the package root, so you point the host at that nested folder. Without it the host starts and finds zero functions.`,
        task: {
          kind: 'create-app',
          defaults: {
            name: 'hello-lab',
            stack: 'DOTNET-ISOLATED|10.0',
            runtime: 'dotnet-isolated',
            scriptRoot: '/home/site/wwwroot/HelloHttp',
            settings: { FUNCTIONS_WORKER_RUNTIME: 'dotnet-isolated' }
          }
        },
        check: [
          {
            type: 'appExists',
            name: 'hello-lab',
            stack: 'DOTNET-ISOLATED|10.0',
            runtime: 'dotnet-isolated',
            scriptRoot: '/home/site/wwwroot/HelloHttp',
            label: 'hello-lab exists on the .NET 10 isolated stack with the per-function script root'
          },
          {
            type: 'setting',
            app: 'hello-lab',
            key: 'FUNCTIONS_WORKER_RUNTIME',
            value: 'dotnet-isolated',
            label: 'Worker runtime is dotnet-isolated'
          }
        ],
        after: 'App created. Production and staging slots came with it — both empty.'
      },
      {
        id: 'cloud-tour-repo',
        title: 'The code you will ship',
        info: true,
        text: `The repo is \`MyFunctionApp\`: a \`net10.0\` isolated worker with one HTTP trigger, \`HelloHttp\` (GET/POST).

It has \`<RollForward>LatestMajor</RollForward>\` because this machine may not have the exact .NET 10 runtime installed. That is a local concern — in the lab, the deployed host uses the stack you selected.

The stack and the project framework must agree. \`DOTNET-ISOLATED|10.0\` pairs with \`net10.0\`; a mismatch deploys fine and then dies at invocation with exit code 150.`,
        tip: 'Stack match is a contract, not a hint. Check it first when a deploy "works" but the function does not.'
      }
    ]
  },
  {
    id: 'build-the-drop',
    title: 'Build the drop',
    blurb: 'Publish the app, package it from the right folder, and verify the ZIP root before anyone deploys it.',
    icon: 'package',
    level: 'intro',
    setup: [
      {
        op: 'createApp',
        name: 'hello-lab',
        stack: 'DOTNET-ISOLATED|10.0',
        runtime: 'dotnet-isolated',
        scriptRoot: '/home/site/wwwroot/HelloHttp',
        settings: { FUNCTIONS_WORKER_RUNTIME: 'dotnet-isolated' }
      }
    ],
    yaml: BUILD_ONLY,
    steps: [
      {
        id: 'build-drop-what',
        title: 'What a drop is',
        info: true,
        text: `\`dotnet publish -o publish\` produces the deployable layout: \`MyFunctionApp.dll\`, \`host.json\`, and \`.azurefunctions/functions.metadata\`.

The ZIP must contain those files at its **root**. Floci looks for \`.azurefunctions/\` beside the DLL. One nested folder and the host finds nothing — this is the number one deploy bug.

Rule: \`cd\` into \`publish\`, then zip the contents. Never zip the \`publish\` folder itself.`,
        tip: 'The artifact panel shows rootValid. Green there means the archive is shaped correctly.'
      },
      {
        id: 'build-drop-zip',
        title: 'Zip from inside publish',
        text: `The current pipeline zips from the repo root. Add \`workingDirectory: publish\` to the \`zip\` step.

With it, the archive root is the publish folder and \`.azurefunctions/\` is where Floci expects it. Without it you get \`publish/.azurefunctions/\` — published, packaged, and useless.`,
        hint: 'Put `workingDirectory: publish` directly under the zip step, aligned with `script`.',
        task: { kind: 'edit-yaml', focus: 'workingDirectory' },
        check: [
          {
            type: 'yamlContains',
            patterns: ['workingDirectory: publish'],
            label: 'The zip step runs with workingDirectory: publish'
          },
          {
            type: 'yamlNotContains',
            patterns: ['- workingDirectory'],
            label: 'workingDirectory is a property of the zip step, not its own step'
          }
        ],
        after: 'The package will now be rooted at publish/.'
      },
      {
        id: 'build-drop-run',
        title: 'Produce the drop',
        text: `Run the pipeline. Build should publish and package in one pass.

Watch the artifact: it needs \`published\`, \`packaged\`, and \`rootValid\` all true. The file list must include \`.azurefunctions/functions.metadata\`.`,
        task: { kind: 'run-pipeline' },
        check: [
          {
            type: 'pipeline',
            status: 'succeeded',
            stages: ['Build'],
            label: 'Build stage succeeded'
          },
          {
            type: 'artifact',
            published: true,
            packaged: true,
            rootValid: true,
            includes: ['.azurefunctions/functions.metadata'],
            label: 'Artifact is published, packaged, and rooted correctly'
          }
        ],
        after: 'One valid drop, ready to deploy.'
      },
      {
        id: 'build-drop-why',
        title: 'Why root validity matters',
        info: true,
        text: `Floci validates the ZIP before it starts a container. If \`.azurefunctions/\` is not at the root, the deploy fails with a missing-metadata error instead of a cryptic runtime crash.

This is also why you never zip from the repo root: the archive would contain \`publish/\` as a folder. The DLL and metadata would still be there — just one level too deep.

Same package, different root, completely different outcome.`
      }
    ]
  },
  {
    id: 'deploy-and-invoke',
    title: 'Deploy & invoke',
    blurb: 'Wire variables, ship the drop to production, and prove it with a smoke test that fails the build on a bad response.',
    icon: 'rocket',
    level: 'core',
    setup: [
      {
        op: 'createApp',
        name: 'hello-lab',
        stack: 'DOTNET-ISOLATED|10.0',
        runtime: 'dotnet-isolated',
        scriptRoot: '/home/site/wwwroot/HelloHttp',
        settings: { FUNCTIONS_WORKER_RUNTIME: 'dotnet-isolated' }
      }
    ],
    yaml: NO_VARIABLES,
    steps: [
      {
        id: 'deploy-contract',
        title: 'The deploy contract',
        info: true,
        text: `A deploy and invoke succeed only when the whole chain holds:

- The app exists, by exact name
- The artifact is published and packaged
- \`.azurefunctions/\` is at the ZIP root
- The app stack matches the repo framework
- \`FUNCTIONS_WORKER_RUNTIME=dotnet-isolated\` is set
- The effective script root is \`/home/site/wwwroot/HelloHttp\`
- The target slot has a deployment
- The app is running

Miss one and you get 404, 500, or 503 — each with a different cause.`
      },
      {
        id: 'deploy-variables',
        title: 'Name things once',
        text: `The pipeline references \`$(appName)\` and \`$(functionName)\`, but the \`variables:\` block is missing. Undefined variables expand to nothing, so the deploy targets an app with no name.

Add the block with \`appName: hello-lab\` and \`functionName: HelloHttp\`. Now the deploy task, settings task, and smoke URL all move together the next time you rename an app.`,
        hint: 'Add a top-level `variables:` map right after `trigger`.',
        task: { kind: 'edit-yaml', focus: 'variables' },
        check: {
          type: 'yamlContains',
          patterns: ['variables:', 'appName: hello-lab', 'functionName: HelloHttp'],
          label: 'Variables define appName and functionName'
        },
        after: 'One edit point for the whole pipeline.'
      },
      {
        id: 'deploy-run',
        title: 'Ship it and smoke it',
        text: `Run the pipeline. Build publishes, Deploy pushes to production, and Smoke calls the function with \`name=CI\`.

A non-2xx response fails the smoke step and skips nothing after it — but the deploy already happened. That is why a failed smoke run still leaves a deployment behind.`,
        task: { kind: 'run-pipeline' },
        check: [
          {
            type: 'pipeline',
            status: 'succeeded',
            stages: ['Build', 'Deploy', 'Smoke'],
            label: 'Build, Deploy, and Smoke all succeeded'
          },
          {
            type: 'deployed',
            app: 'hello-lab',
            slot: 'production',
            label: 'Production has a deployment'
          },
          {
            type: 'invoke',
            app: 'hello-lab',
            function: 'HelloHttp',
            queryName: 'CI',
            slot: 'production',
            status: 200,
            bodyIncludes: 'Hello, CI',
            label: 'Production returns 200 with "Hello, CI"'
          }
        ],
        after: 'Deployed and verified. That is a release.'
      },
      {
        id: 'deploy-inspect',
        title: 'Read the run',
        info: true,
        text: `Open the run graph: each stage shows its steps, logs, and duration. Smoke logs the HTTP status; a 200 with \`Hello, CI!\` is the whole point.

The app settings panel shows \`AzureWebJobsStorage\` as \`***\`. Secrets are redacted in state and masked in logs, but the engine uses the real value internally.

Next time a release misbehaves, start at the first red step — not the last.`
      }
    ]
  },
  {
    id: 'slots-and-rollback',
    title: 'Slots & rollback',
    blurb: 'Deploy v2 to staging, swap it into production, then undo the release with the same swap in reverse.',
    icon: 'layers',
    level: 'ops',
    setup: [
      {
        op: 'createApp',
        name: 'hello-lab',
        stack: 'DOTNET-ISOLATED|10.0',
        runtime: 'dotnet-isolated',
        scriptRoot: '/home/site/wwwroot/HelloHttp',
        settings: { FUNCTIONS_WORKER_RUNTIME: 'dotnet-isolated' }
      },
      { op: 'seedArtifact', published: true, packaged: true, rootValid: true },
      {
        op: 'seedDeployment',
        app: 'hello-lab',
        slot: 'production',
        version: 1,
        compatible: true,
        hasMetadata: true,
        source: 'seed'
      }
    ],
    yaml: STAGING_PIPELINE,
    steps: [
      {
        id: 'slots-setup',
        title: 'Two slots, one drop',
        info: true,
        text: `Every app has \`production\` and \`staging\`. Settings are shared; deployments are not.

Right now production serves **v1** and staging is empty. You will deploy the next drop to staging, verify it there, then swap. A swap exchanges the deployments — no rebuild, no downtime.

Rollback is the same operation again: production and staging trade back.`,
        tip: 'The drop is a single artifact. Version numbers increment on every deploy.'
      },
      {
        id: 'slots-deploy',
        title: 'Deploy v2 to staging',
        text: `Run the pipeline. It builds a new drop, deploys it with \`slot: staging\`, and smoke-tests the staging URL.

Production keeps serving v1 the whole time. That is the point of a slot: verify before you promote.`,
        task: { kind: 'run-pipeline' },
        check: [
          {
            type: 'pipeline',
            status: 'succeeded',
            stages: ['Build', 'Deploy', 'Smoke'],
            label: 'Pipeline succeeded end to end'
          },
          {
            type: 'deployed',
            app: 'hello-lab',
            slot: 'staging',
            label: 'Staging holds the new deployment'
          },
          {
            type: 'invoke',
            app: 'hello-lab',
            function: 'HelloHttp',
            queryName: 'Staging',
            slot: 'staging',
            status: 200,
            bodyIncludes: 'Hello, Staging',
            label: 'Staging returns 200 with "Hello, Staging"'
          }
        ],
        after: 'v2 is live in staging. Production is untouched.'
      },
      {
        id: 'slots-invoke',
        title: 'Invoke the warm-up slot',
        text: `In the Requests console, pick \`staging\` and call \`HelloHttp\` with \`name=Slot\`.

Same code, same settings, different deployment behind it. If staging answers 200, the package and runtime are good before customers see them.`,
        task: { kind: 'invoke', app: 'hello-lab', function: 'HelloHttp', name: 'Slot', slot: 'staging' },
        check: {
          type: 'invoke',
          app: 'hello-lab',
          function: 'HelloHttp',
          queryName: 'Slot',
          slot: 'staging',
          status: 200,
          bodyIncludes: 'Hello, Slot',
          label: 'Staging answers 200 for name=Slot'
        },
        after: 'Staging verified.'
      },
      {
        id: 'slots-swap',
        title: 'Swap into production',
        text: `Swap \`staging\` → \`production\`. The deployments exchange instantly: production now serves v2, staging keeps v1 warm.

Check the swap record and the slot versions. If the swap is not recorded, it did not happen.`,
        task: { kind: 'swap', app: 'hello-lab' },
        check: [
          {
            type: 'swap',
            app: 'hello-lab',
            source: 'staging',
            target: 'production',
            fromVersion: 1,
            toVersion: 2,
            label: 'Swap moved v2 into production (v1 → v2)'
          },
          {
            type: 'deployed',
            app: 'hello-lab',
            slot: 'production',
            version: 2,
            label: 'Production serves v2'
          },
          {
            type: 'deployed',
            app: 'hello-lab',
            slot: 'staging',
            version: 1,
            label: 'Staging holds the previous release (v1)'
          }
        ],
        after: 'v2 is live. v1 is parked in staging — your undo button.'
      },
      {
        id: 'slots-rollback',
        title: 'Roll it back',
        text: `Production is misbehaving. Swap \`production\` → \`staging\` to trade back.

The last swap record should show v2 → v1: production returns to the previous release, and staging holds the one you just pulled. No rebuild, seconds to recover.

This is exactly what the Rollback shortcut in the deployment history does.`,
        task: { kind: 'swap', app: 'hello-lab' },
        check: [
          {
            type: 'swap',
            app: 'hello-lab',
            source: 'production',
            target: 'staging',
            fromVersion: 2,
            toVersion: 1,
            label: 'Rollback swapped production back to v1 (v2 → v1)'
          },
          {
            type: 'deployed',
            app: 'hello-lab',
            slot: 'production',
            version: 1,
            label: 'Production is back on v1'
          },
          {
            type: 'deployed',
            app: 'hello-lab',
            slot: 'staging',
            version: 2,
            label: 'Staging holds the pulled release (v2)'
          }
        ],
        after: 'Rolled back without a redeploy. The old release was already there.'
      }
    ]
  },
  {
    id: 'secrets-stay-secret',
    title: 'Secrets stay secret',
    blurb: 'Replace a hardcoded storage key with a pipeline secret, then prove the app setting resolved without leaking it.',
    icon: 'shield',
    level: 'ops',
    setup: [
      {
        op: 'createApp',
        name: 'hello-lab',
        stack: 'DOTNET-ISOLATED|10.0',
        runtime: 'dotnet-isolated',
        scriptRoot: '/home/site/wwwroot/HelloHttp',
        settings: { FUNCTIONS_WORKER_RUNTIME: 'dotnet-isolated' }
      },
      {
        op: 'setSecret',
        name: 'STORAGE_CONNECTION_STRING',
        value:
          'DefaultEndpointsProtocol=http;AccountName=devstoreaccount1;AccountKey=FAKEDEVLOCALKEY000000000000000000000000000000000000000000000000000000000000000==;BlobEndpoint=http://127.0.0.1:4577/devstoreaccount1;QueueEndpoint=http://127.0.0.1:4577/devstoreaccount1-queue;TableEndpoint=http://127.0.0.1:4577/devstoreaccount1-table;'
      }
    ],
    yaml: LEAKY_PIPELINE,
    steps: [
      {
        id: 'secrets-why',
        title: 'A key in a YAML file is a leaked key',
        info: true,
        text: `The lab secret store holds \`STORAGE_CONNECTION_STRING\`. The API masks it in state and logs, but the pipeline YAML currently contains the full connection string — account name, key, endpoints.

Anyone with repo read access has the key. Rotating it means editing YAML and redeploying. There is a better default.

Secret variables resolve through \`$(NAME)\` just like normal variables, and every log line that would print them is masked.`,
        tip: 'Secret scan is part of the contract here: `AccountKey=` in YAML fails the check.'
      },
      {
        id: 'secrets-replace',
        title: 'Use the secret variable',
        text: `Replace the hardcoded \`AzureWebJobsStorage\` value with \`$(STORAGE_CONNECTION_STRING)\`.

Keep the key inside the literal \`appSettings: |\` block. The settings task sets both app settings at deploy time; nothing sensitive stays in the repo.`,
        hint: 'The replacement line is `AzureWebJobsStorage=$(STORAGE_CONNECTION_STRING)` inside the appSettings block.',
        task: { kind: 'edit-yaml', focus: 'AzureWebJobsStorage' },
        check: [
          {
            type: 'secretScan',
            forbidden: ['AccountKey=', 'DefaultEndpointsProtocol='],
            mustContain: ['$(STORAGE_CONNECTION_STRING)'],
            label: 'YAML has no inline key and references the secret variable'
          },
          {
            type: 'yamlContains',
            patterns: ['AzureWebJobsStorage=$(STORAGE_CONNECTION_STRING)'],
            label: 'AzureWebJobsStorage reads from the secret variable'
          }
        ],
        after: 'The pipeline is clean. The key lives only in the secret store.'
      },
      {
        id: 'secrets-run',
        title: 'Resolve it at deploy time',
        text: `Run the pipeline. The settings task resolves \`$(STORAGE_CONNECTION_STRING)\` to the real value and writes \`AzureWebJobsStorage\` on the app.

The state DTO still shows \`***\`. That is redaction, not a broken setting — checks compare the real value internally, and the smoke test proves the app can still reach storage.`,
        task: { kind: 'run-pipeline' },
        check: [
          {
            type: 'pipeline',
            status: 'succeeded',
            stages: ['Build', 'Deploy', 'Smoke'],
            label: 'Pipeline succeeded with the secret reference'
          },
          {
            type: 'setting',
            app: 'hello-lab',
            key: 'AzureWebJobsStorage',
            secretName: 'STORAGE_CONNECTION_STRING',
            label: 'AzureWebJobsStorage holds the stored secret'
          },
          {
            type: 'invoke',
            app: 'hello-lab',
            function: 'HelloHttp',
            queryName: 'CI',
            slot: 'production',
            status: 200,
            bodyIncludes: 'Hello, CI',
            label: 'Production returns 200'
          }
        ],
        after: 'Secret resolved, app healthy, YAML clean.'
      },
      {
        id: 'secrets-redaction',
        title: 'Redaction is not encryption',
        info: true,
        text: `The UI shows \`***\` because the server redacts known secret values before returning state. Logs are masked the same way.

That protects screenshots and log archives — it does not make the value safe to paste into YAML. The check that matters is the scan: no \`AccountKey=\`, no \`DefaultEndpointsProtocol=\`, one reference to the secret.

Treat redaction as a seatbelt, not a license.`
      }
    ]
  },
  {
    id: 'operate-it',
    title: 'Operate it',
    blurb: 'Drive the same simulated cloud from the CLI: inspect the app, change a setting, and invoke the function.',
    icon: 'terminal',
    level: 'ops',
    setup: [
      {
        op: 'createApp',
        name: 'hello-lab',
        stack: 'DOTNET-ISOLATED|10.0',
        runtime: 'dotnet-isolated',
        scriptRoot: '/home/site/wwwroot/HelloHttp',
        settings: { FUNCTIONS_WORKER_RUNTIME: 'dotnet-isolated' }
      },
      { op: 'seedArtifact', published: true, packaged: true, rootValid: true },
      {
        op: 'seedDeployment',
        app: 'hello-lab',
        slot: 'production',
        version: 1,
        compatible: true,
        hasMetadata: true,
        source: 'seed'
      }
    ],
    steps: [
      {
        id: 'operate-tools',
        title: 'The same cloud, from a terminal',
        info: true,
        text: `The CLI dock talks to the same lab API. Three families of commands:

- \`floci status\`, \`floci apps\`, \`floci inspect <app>\` — see the environment
- \`az functionapp ...\` — create apps, set settings, swap slots, restart
- \`curl "<url>"\` — invoke a deployed function

The app is already deployed: production serves v1. No pipeline needed for this lesson.`,
        tip: 'Type `help` in the CLI dock to see the supported subset.'
      },
      {
        id: 'operate-inspect',
        title: 'Inspect the app',
        text: `Run \`floci inspect hello-lab\` in the CLI dock.

You should see the stack, script root, worker runtime, slots, and the registered \`HelloHttp\` function. This is the fastest way to confirm what Floci actually holds — not what you intended to deploy.`,
        task: { kind: 'cli', placeholder: 'floci inspect hello-lab' },
        check: {
          type: 'appExists',
          name: 'hello-lab',
          label: 'hello-lab exists in the lab state'
        },
        after: 'App confirmed. Now change something.'
      },
      {
        id: 'operate-setting',
        title: 'Set a setting from the CLI',
        text: `Run:

\`az functionapp config appsettings set --name hello-lab --settings "LOG_LEVEL=debug"\`

Settings are shared by both slots, so this change is live everywhere. In a real app you would do this through the pipeline; in an incident, the CLI is the fast path.`,
        hint: 'Quote the whole settings argument: `--settings "LOG_LEVEL=debug"`.',
        task: {
          kind: 'cli',
          placeholder: 'az functionapp config appsettings set --name hello-lab --settings "LOG_LEVEL=debug"'
        },
        check: {
          type: 'setting',
          app: 'hello-lab',
          key: 'LOG_LEVEL',
          value: 'debug',
          label: 'LOG_LEVEL is set to debug'
        },
        after: 'Setting applied. The Resources panel shows it immediately.'
      },
      {
        id: 'operate-invoke',
        title: 'Invoke it',
        text: `Run:

\`curl "http://localhost:4577/devstoreaccount1-functions/api/hello-lab/HelloHttp?name=CLI"\`

The URL is the whole contract: account, app, function. A 200 with \`Hello, CLI!\` means the route, runtime, script root, and slot deployment all agree.`,
        hint: 'Keep the quotes around the URL so the `?name=CLI` query reaches the endpoint.',
        task: {
          kind: 'cli',
          placeholder:
            'curl "http://localhost:4577/devstoreaccount1-functions/api/hello-lab/HelloHttp?name=CLI"'
        },
        check: {
          type: 'invoke',
          app: 'hello-lab',
          function: 'HelloHttp',
          queryName: 'CLI',
          slot: 'production',
          status: 200,
          bodyIncludes: 'Hello, CLI',
          label: 'Production returns 200 with "Hello, CLI"'
        },
        after: 'You just ran an incident workflow from a terminal.'
      }
    ]
  },
  {
    id: 'function-apps-deep',
    title: 'Function apps, deeply',
    blurb: 'Fire a timer function, add an HTTP function from the CLI, and give the app a managed identity.',
    icon: 'layers',
    level: 'core',
    setup: [
      {
        op: 'createApp',
        name: 'hello-lab',
        stack: 'DOTNET-ISOLATED|10.0',
        runtime: 'dotnet-isolated',
        scriptRoot: '/home/site/wwwroot/HelloHttp',
        settings: { FUNCTIONS_WORKER_RUNTIME: 'dotnet-isolated' }
      },
      { op: 'addFunction', app: 'hello-lab', name: 'nightlyCleanup', trigger: 'timer' },
      { op: 'seedArtifact', published: true, packaged: true, rootValid: true },
      {
        op: 'seedDeployment',
        app: 'hello-lab',
        slot: 'production',
        version: 1,
        compatible: true,
        hasMetadata: true,
        source: 'seed'
      }
    ],
    steps: [
      {
        id: 'function-plans-triggers',
        title: 'Plans and triggers',
        info: true,
        text: `A function app is a host plus a plan. The plan decides what you pay for while nothing is happening:

- **Consumption** — scales to zero, billed per execution; expect a cold start on the first call after idle
- **Premium** — reserved, always-warm instances; pre-warmed, VNET access, no cold starts
- **Dedicated** — an App Service plan; the app always runs, priced like a server

Triggers decide what wakes the host. HTTP is request-driven; a timer runs on a schedule; queue and blob triggers fire when work arrives in Service Bus or Blob Storage.

This app already has a timer function, \`nightlyCleanup\`, registered beside \`HelloHttp\`, and production serves v1.`,
        tip: 'Plan is a cost/latency dial, not a code change. Same functions, different bill.'
      },
      {
        id: 'function-fire-timer',
        title: 'Fire the timer',
        text: `Timer functions have no URL to curl — you fire them. Run:

\`floci trigger fire hello-lab nightlyCleanup\`

Each fire increments the function invocation count. In a real app this is where the nightly cleanup job runs on its schedule; here the CLI pulls the trigger early so you can watch the count move.`,
        hint: 'App first, then function name: `floci trigger fire hello-lab nightlyCleanup`.',
        task: { kind: 'cli', placeholder: 'floci trigger fire hello-lab nightlyCleanup' },
        check: {
          type: 'functionInvoked',
          app: 'hello-lab',
          function: 'nightlyCleanup',
          minCount: 1,
          label: 'nightlyCleanup has been invoked at least once'
        },
        after: 'Timer fired. The invocation count on nightlyCleanup is now 1.'
      },
      {
        id: 'function-add-http',
        title: 'Register a new HTTP function',
        text: `Register a second HTTP function from the CLI:

\`floci function add hello-lab greet --trigger http\`

Production already has a deployment, so the new function is callable as soon as it is registered. The slug \`greet\` becomes the last segment of its URL — no pipeline run needed in this lab.`,
        hint: 'Trigger kind is explicit: `--trigger http`.',
        task: { kind: 'cli', placeholder: 'floci function add hello-lab greet --trigger http' },
        check: {
          type: 'invoke',
          app: 'hello-lab',
          function: 'greet',
          queryName: 'world',
          slot: 'production',
          status: 200,
          bodyIncludes: 'greet invoked',
          label: 'Production answers 200 from the new greet function'
        },
        after: 'greet is registered and answering in production.'
      },
      {
        id: 'function-identity',
        title: 'Give the app an identity',
        text: `Assign a system-assigned managed identity:

\`az functionapp identity assign --name hello-lab\`

Floci mints a deterministic principal, \`principal-hello-lab\`. That identity — not a connection string in settings — is what the app will present when it reads Blob Storage, Service Bus, or Key Vault. No key to rotate, nothing to leak into YAML.`,
        hint: 'This is an `az` command, not a `floci` one: `az functionapp identity assign --name hello-lab`.',
        task: { kind: 'cli', placeholder: 'az functionapp identity assign --name hello-lab' },
        check: {
          type: 'appExists',
          name: 'hello-lab',
          identityAssigned: true,
          label: 'hello-lab has a managed identity assigned'
        },
        after: 'Identity assigned. The app now has a principal to grant access to.'
      },
      {
        id: 'function-wrap',
        title: 'Plans pick the economics',
        info: true,
        text: `Recap: the plan sets the idle bill (Consumption scales to zero, Premium stays warm, Dedicated always runs), the trigger sets what wakes the host, and the managed identity sets who the app is allowed to touch.

New here: \`floci function add\` registers a function without a redeploy, \`floci trigger fire\` runs timer functions on demand, and \`az functionapp identity assign\` gives the app \`principal-hello-lab\`.

The next lessons use that identity the way real apps do — storage and vault access granted to a principal, not pasted keys.`
      }
    ]
  },
  {
    id: 'blob-storage',
    title: 'Blob Storage',
    blurb: 'Create a public container, upload two invoice blobs, then delete one — the full blob lifecycle from the CLI.',
    icon: 'package',
    level: 'core',
    setup: [
      {
        op: 'createApp',
        name: 'hello-lab',
        stack: 'DOTNET-ISOLATED|10.0',
        runtime: 'dotnet-isolated',
        scriptRoot: '/home/site/wwwroot/HelloHttp',
        settings: { FUNCTIONS_WORKER_RUNTIME: 'dotnet-isolated' }
      },
      { op: 'seedArtifact', published: true, packaged: true, rootValid: true },
      {
        op: 'seedDeployment',
        app: 'hello-lab',
        slot: 'production',
        version: 1,
        compatible: true,
        hasMetadata: true,
        source: 'seed'
      }
    ],
    steps: [
      {
        id: 'blob-what',
        title: 'Containers hold blobs',
        info: true,
        text: `Blob Storage is object storage: containers hold blobs (files), and this lab account \`devstoreaccount1\` already exposes the blob service.

- A **container** is the bucket; a **blob** is one named object with string content in this sim
- **Public access** is set per container: \`off\` (authenticated only), \`blob\` (anonymous read of individual blobs by URL), or \`container\` (anonymous list and read)
- The connection string in the \`AzureWebJobsStorage\` setting is how the app reaches the account with full rights

Read a blob back with \`floci storage blob download <container> <blob>\`. In real Azure you would usually keep containers private and hand out short-lived SAS URLs — or use the app managed identity from the previous lesson.`,
        tip: 'Container-level public access means anyone who can guess the URL can read the blob.'
      },
      {
        id: 'blob-container',
        title: 'Create the invoices container',
        text: `Run:

\`floci storage container create invoices --public-access blob\`

\`--public-access blob\` lets anyone with the blob URL read that blob — handy for public reports. Listing the container itself stays private.`,
        hint: 'Flag order: container create, name, then `--public-access blob`.',
        task: { kind: 'cli', placeholder: 'floci storage container create invoices --public-access blob' },
        check: {
          type: 'blobContainer',
          name: 'invoices',
          label: 'Container invoices exists'
        },
        after: 'Container invoices created, readable by URL.'
      },
      {
        id: 'blob-upload-march',
        title: 'Upload the March invoice',
        text: `Upload a blob named \`march.txt\`:

\`floci storage blob upload invoices march.txt "Invoice 1042 total 199"\`

The last argument is the whole content in this sim. Quote it so the spaces survive the shell round-trip.`,
        hint: 'Keep the quotes around the content: `"Invoice 1042 total 199"`.',
        task: { kind: 'cli', placeholder: 'floci storage blob upload invoices march.txt "Invoice 1042 total 199"' },
        check: {
          type: 'blob',
          container: 'invoices',
          name: 'march.txt',
          exists: true,
          contentIncludes: 'Invoice 1042',
          label: 'march.txt exists in invoices with the March invoice content'
        },
        after: 'march.txt uploaded.'
      },
      {
        id: 'blob-upload-april',
        title: 'Upload a second blob',
        text: `Upload \`april.txt\` with the next invoice:

\`floci storage blob upload invoices april.txt "Invoice 1043 total 250"\`

Two blobs, one container. Blob names are just keys — \`floci storage blob list invoices\` shows everything in the container.`,
        hint: 'Same shape as the last upload, new name and content.',
        task: { kind: 'cli', placeholder: 'floci storage blob upload invoices april.txt "Invoice 1043 total 250"' },
        check: [
          {
            type: 'blob',
            container: 'invoices',
            name: 'april.txt',
            exists: true,
            contentIncludes: 'Invoice 1043',
            label: 'april.txt exists in invoices with the April invoice content'
          },
          {
            type: 'blob',
            container: 'invoices',
            minCount: 2,
            label: 'invoices now holds at least 2 blobs'
          }
        ],
        after: 'Two invoices stored. The container is a small ledger now.'
      },
      {
        id: 'blob-security',
        title: 'Public by URL is public, full stop',
        info: true,
        text: `With \`--public-access blob\`, anyone who knows or guesses the URL reads the invoice — no key, no expiry. That is fine for a published report and wrong for anything financial.

Safer defaults, in order of preference:

- Keep the container **private** (\`off\`) and let the app read with its managed identity
- Hand out a **SAS URL** with a short expiry when a browser genuinely needs direct access
- Treat a connection string copied into config or YAML as a leaked key (see Secrets stay secret)

Public access is a deliberate, per-container decision — never the default you inherit.`
      },
      {
        id: 'blob-delete-march',
        title: 'Delete the March blob',
        text: `Remove the March invoice:

\`floci storage blob delete invoices march.txt\`

Deleting a blob removes exactly that key. The container and the April blob stay, so the count drops from two to one.`,
        hint: 'Container, then blob name: `floci storage blob delete invoices march.txt`.',
        task: { kind: 'cli', placeholder: 'floci storage blob delete invoices march.txt' },
        check: [
          {
            type: 'blob',
            container: 'invoices',
            minCount: 1,
            label: 'invoices still holds at least 1 blob'
          },
          {
            type: 'blob',
            container: 'invoices',
            name: 'march.txt',
            exists: false,
            label: 'march.txt is gone from invoices'
          }
        ],
        after: 'march.txt deleted. april.txt is the only invoice left.'
      }
    ]
  },
  {
    id: 'service-bus',
    title: 'Service Bus',
    blurb: 'Queue an order with peek-lock delivery, then fan a shipment out to a topic subscription.',
    icon: 'arrow',
    level: 'ops',
    setup: [
      {
        op: 'createApp',
        name: 'hello-lab',
        stack: 'DOTNET-ISOLATED|10.0',
        runtime: 'dotnet-isolated',
        scriptRoot: '/home/site/wwwroot/HelloHttp',
        settings: { FUNCTIONS_WORKER_RUNTIME: 'dotnet-isolated' }
      }
    ],
    steps: [
      {
        id: 'sb-what',
        title: 'Queues deliver, topics broadcast',
        info: true,
        text: `Service Bus (namespace \`sb-floci-lab\`) moves messages instead of files:

- A **queue** is point-to-point: one sender, one receiver, FIFO per queue
- A **topic** broadcasts: each **subscription** gets its own copy of every message, independently locked and retried
- Delivery is **peek-lock**: \`receive\` locks the oldest unlocked message and prints a \`lockToken\`; \`complete\` deletes it, \`abandon\` unlocks it for redelivery
- Each abandon increments deliveryCount. At **3** the message moves to the **dead-letter queue** with reason \`MaxDeliveryCountExceeded\` — poison messages park there instead of looping forever

A locked message still exists — it is invisible to other receivers, not deleted. Completion is what removes it.`,
        tip: 'Dead-letter is a parking lot, not a trash can. Inspect it, fix the consumer, then redrive.'
      },
      {
        id: 'sb-queue-create',
        title: 'Create the orders queue',
        text: `Run:

\`floci sb queue create orders\`

An empty queue, ready for orders. Message count 0 and dead-letter count 0 — nothing has failed yet, which is exactly the state you want to see at creation.`,
        task: { kind: 'cli', placeholder: 'floci sb queue create orders' },
        check: {
          type: 'sbQueue',
          name: 'orders',
          messageCount: 0,
          deadLetterCount: 0,
          label: 'Queue orders exists, empty, with nothing dead-lettered'
        },
        after: 'Queue orders created and empty.'
      },
      {
        id: 'sb-send-order',
        title: 'Send an order',
        text: `Send the first order:

\`floci sb send orders "Order 5001: 2x widgets"\`

The quoted body is the message. Sending appends it — the queue now holds one active message waiting for a receiver.`,
        hint: 'Target name first, quoted body second.',
        task: { kind: 'cli', placeholder: 'floci sb send orders "Order 5001: 2x widgets"' },
        check: {
          type: 'sbQueue',
          name: 'orders',
          minMessageCount: 1,
          label: 'orders holds at least 1 active message'
        },
        after: 'Order 5001 queued and waiting for a receiver.'
      },
      {
        id: 'sb-receive-lock',
        title: 'Receive and lock it',
        text: `Receive the order:

\`floci sb receive orders\`

The output prints the lockToken. While locked, the message is hidden from other receivers but still counts as active — peek-lock, not deletion. Finish the delivery explicitly:

- \`floci sb complete orders <lockToken>\` — processed; the message is removed
- \`floci sb abandon orders <lockToken>\` — put it back; deliveryCount rises, and the third abandon dead-letters it

The Resources explorer has Receive / Complete / Abandon buttons for the same dance. Here the count staying at 1 is the lesson: locked is not gone.`,
        hint: 'Copy the lockToken from the receive output if you want to complete or abandon by hand.',
        task: { kind: 'cli', placeholder: 'floci sb receive orders' },
        check: {
          type: 'sbQueue',
          name: 'orders',
          minMessageCount: 1,
          label: 'Order is locked but still active'
        },
        after: 'Received and locked. Locked messages stay active until completed or abandoned.'
      },
      {
        id: 'sb-topic-create',
        title: 'Create a shipments topic',
        text: `Run:

\`floci sb topic create shipments\`

A topic gets a default subscription, \`$Default\`, automatically. Subscriptions are independent mailboxes on the same broadcast — each keeps its own locks and dead-letters.`,
        task: { kind: 'cli', placeholder: 'floci sb topic create shipments' },
        check: {
          type: 'sbTopic',
          name: 'shipments',
          subscription: '$Default',
          messageCount: 0,
          label: 'Topic shipments exists with an empty $Default subscription'
        },
        after: 'Topic shipments created with its $Default subscription.'
      },
      {
        id: 'sb-topic-send',
        title: 'Broadcast a shipment',
        text: `Publish once to the topic:

\`floci sb send shipments "Shipped 7781"\`

The sender does not address a subscription — sending to the topic fans out one copy per subscription. Here \`$Default\` receives the shipment notice; add more subscriptions and each gets its own copy to complete or abandon independently.`,
        hint: 'Send to the topic name, not the subscription: `floci sb send shipments "..."`.',
        task: { kind: 'cli', placeholder: 'floci sb send shipments "Shipped 7781"' },
        check: {
          type: 'sbTopic',
          name: 'shipments',
          subscription: '$Default',
          minMessageCount: 1,
          label: '$Default subscription on shipments holds at least 1 message'
        },
        after: 'Shipped 7781 broadcast. The subscription holds its copy.'
      }
    ]
  },
  {
    id: 'event-hubs',
    title: 'Event Hubs',
    blurb: 'Create a partitioned event hub, stream telemetry in, and read it back from a consumer cursor.',
    icon: 'list',
    level: 'ops',
    setup: [
      {
        op: 'createApp',
        name: 'hello-lab',
        stack: 'DOTNET-ISOLATED|10.0',
        runtime: 'dotnet-isolated',
        scriptRoot: '/home/site/wwwroot/HelloHttp',
        settings: { FUNCTIONS_WORKER_RUNTIME: 'dotnet-isolated' }
      }
    ],
    steps: [
      {
        id: 'eh-what',
        title: 'An append-only log, not a queue',
        info: true,
        text: `Event Hubs (namespace \`eh-floci-lab\`) ingests high-volume telemetry as an append-only log:

- Events are **retained** after sending — a queue deletes on complete, a hub keeps the log for replay
- A hub splits into **partitions** for parallel throughput; a partition key (\`--key\`) pins related events to one partition (\`hash(key) % partitions\`), preserving their order
- **Consumer groups** each hold their own cursor (offset). One group reading never advances another group
- \`read\` returns events from the group cursor in order and advances it — delivery is at-least-once, so consumers must tolerate replays

Think stream first, queue never: many producers, many independent readers, replay when you need it.`,
        tip: 'Offsets are per group. Reset a group cursor and the same events replay.'
      },
      {
        id: 'eh-create',
        title: 'Create the telemetry hub',
        text: `Run:

\`floci eh create telemetry --partitions 2\`

Two partitions: enough parallelism for the demo, and a visible split when keyed events land. Without \`--partitions\` the hub gets the default count.`,
        hint: 'Partitions are declared at creation: `--partitions 2`.',
        task: { kind: 'cli', placeholder: 'floci eh create telemetry --partitions 2' },
        check: {
          type: 'eventHub',
          name: 'telemetry',
          minEvents: 0,
          label: 'Hub telemetry exists (created with 2 partitions)'
        },
        after: 'Hub telemetry created with 2 partitions.'
      },
      {
        id: 'eh-send-temp',
        title: 'Stream a reading',
        text: `Send the first reading:

\`floci eh send telemetry "temp=21.5"\`

No key, so the hub picks a partition round-robin. The event appends to the log with its own per-partition offset — it stays there for any consumer group that has not passed it yet.`,
        task: { kind: 'cli', placeholder: 'floci eh send telemetry "temp=21.5"' },
        check: {
          type: 'eventHub',
          name: 'telemetry',
          minEvents: 1,
          bodyIncludes: 'temp=21.5',
          label: 'telemetry holds at least 1 event including temp=21.5'
        },
        after: 'First reading appended.'
      },
      {
        id: 'eh-send-keyed',
        title: 'Pin a sensor to one partition',
        text: `Send the next reading with a partition key:

\`floci eh send telemetry "temp=22.0" --key sensor-7\`

Same key, same partition, every time — \`sensor-7\` readings keep their arrival order on one partition. Unkeyed events round-robin across partitions and only keep order within a partition.`,
        hint: 'The key flag goes last: `--key sensor-7`.',
        task: { kind: 'cli', placeholder: 'floci eh send telemetry "temp=22.0" --key sensor-7' },
        check: {
          type: 'eventHub',
          name: 'telemetry',
          minEvents: 2,
          bodyIncludes: 'temp=22.0',
          label: 'telemetry holds at least 2 events including temp=22.0'
        },
        after: 'Keyed reading pinned to sensor-7 partition.'
      },
      {
        id: 'eh-read',
        title: 'Read from the cursor',
        text: `Read the hub:

\`floci eh read telemetry\`

The default group \`$Default\` returns events from its cursor and advances past them. Read again and the cursor sits at the end — nothing new prints until another send. A different \`--group\` would start from its own cursor and replay the same log independently.`,
        hint: 'Add `--group <g>` to read as a named consumer group instead of $Default.',
        task: { kind: 'cli', placeholder: 'floci eh read telemetry' },
        check: {
          type: 'eventHub',
          name: 'telemetry',
          minEvents: 2,
          bodyIncludes: 'temp=21.5',
          label: 'telemetry still holds its 2 events after the read'
        },
        after: 'Cursor advanced. The log itself is untouched — reads never delete.'
      },
      {
        id: 'eh-wrap',
        title: 'Logs replay, queues deliver once',
        info: true,
        text: `Contrast with Service Bus: a queue message disappears on complete, while an Event Hubs event stays until retention expires. That is why hubs fit telemetry and audit trails — many reader groups, each replaying from its own offset, with at-least-once delivery you design consumers to tolerate.

Partition keys buy per-key ordering; consumer groups buy independent readers. Lose either and you are back to a single queue with a single pair of eyes.`
      }
    ]
  },
  {
    id: 'key-vault',
    title: 'Key Vault',
    blurb: 'Create a vault, store a secret, grant read access, and wire it into hello-lab as a reference — no key in settings.',
    icon: 'key',
    level: 'ops',
    setup: [
      {
        op: 'createApp',
        name: 'hello-lab',
        stack: 'DOTNET-ISOLATED|10.0',
        runtime: 'dotnet-isolated',
        scriptRoot: '/home/site/wwwroot/HelloHttp',
        settings: { FUNCTIONS_WORKER_RUNTIME: 'dotnet-isolated' }
      },
      { op: 'seedArtifact', published: true, packaged: true, rootValid: true },
      {
        op: 'seedDeployment',
        app: 'hello-lab',
        slot: 'production',
        version: 1,
        compatible: true,
        hasMetadata: true,
        source: 'seed'
      }
    ],
    steps: [
      {
        id: 'kv-what',
        title: 'Vaults hold secrets, policies gate them',
        info: true,
        text: `Key Vault stores secrets (and certificates and keys). Access is per principal: this sim uses **access policies** — a principal plus permissions such as \`get\` and \`list\`. Real Azure also offers RBAC; the idea is the same, least privilege per caller.

Two rules carry this lesson:

- \`show\` / \`list\` without the permission returns **403** — the vault refuses, helpfully
- An app setting can be a **secret reference**, \`@Microsoft.KeyVault(VaultName=<v>;SecretName=<s>)\`, resolved by the host at startup through the app managed identity — the secret value never sits in settings or YAML

Grant the app identity \`get\` on the vault and rotate the secret in place; apps pick up the new version without an edit to their settings.`,
        tip: 'Reference the secret; do not copy it. Rotating a referenced secret is a vault change, not a redeploy.'
      },
      {
        id: 'kv-create',
        title: 'Create the vault',
        text: `Run:

\`floci kv create kv-floci-lab\`

An empty vault at \`https://kv-floci-lab.vault.azure.net/\`. No secrets yet, no policies yet — creation alone grants nobody anything.`,
        task: { kind: 'cli', placeholder: 'floci kv create kv-floci-lab' },
        check: {
          type: 'keyVault',
          name: 'kv-floci-lab',
          label: 'Vault kv-floci-lab exists'
        },
        after: 'Vault kv-floci-lab created, still locked down.'
      },
      {
        id: 'kv-set-secret',
        title: 'Store the connection secret',
        text: `Put a secret in it:

\`floci kv secret set kv-floci-lab storage-conn "Server=simulated;Database=lab"\`

Setting bumps the secret version. The value lives in the vault now — previews mask it as \`***\`, but the host can still resolve it when an app setting references it.`,
        hint: 'Vault, secret name, quoted value: `floci kv secret set kv-floci-lab storage-conn "..."`.',
        task: { kind: 'cli', placeholder: 'floci kv secret set kv-floci-lab storage-conn "Server=simulated;Database=lab"' },
        check: {
          type: 'keyVault',
          name: 'kv-floci-lab',
          secret: 'storage-conn',
          exists: true,
          valueEquals: 'Server=simulated;Database=lab',
          enabled: true,
          label: 'storage-conn is enabled in kv-floci-lab with the stored value'
        },
        after: 'Secret stored and enabled.'
      },
      {
        id: 'kv-grant',
        title: 'Grant yourself get',
        text: `Grant the \`you\` principal read and list:

\`floci kv grant kv-floci-lab you get,list\`

Without this, the next step is a 403 — the vault checks the caller before it even looks at the secret name. In a real deployment this grant goes to the app managed identity (\`principal-hello-lab\`), not a human.`,
        hint: 'Permissions are one comma list: `get,list`.',
        task: { kind: 'cli', placeholder: 'floci kv grant kv-floci-lab you get,list' },
        check: {
          type: 'keyVault',
          name: 'kv-floci-lab',
          secret: 'storage-conn',
          exists: true,
          valueEquals: 'Server=simulated;Database=lab',
          label: 'storage-conn is stored in kv-floci-lab for the grant step'
        },
        after: 'Access granted. Now prove it by reading the secret.'
      },
      {
        id: 'kv-show',
        title: 'Read it back',
        text: `Show the secret:

\`floci kv secret show kv-floci-lab storage-conn\`

With \`get\` granted, the vault returns the full value. Printing secrets is fine in this local sim; in a real terminal, prefer the masked preview and let the app resolve references itself.`,
        task: { kind: 'cli', placeholder: 'floci kv secret show kv-floci-lab storage-conn' },
        check: {
          type: 'keyVault',
          name: 'kv-floci-lab',
          secret: 'storage-conn',
          exists: true,
          valueEquals: 'Server=simulated;Database=lab',
          enabled: true,
          label: 'storage-conn reads back with the stored value'
        },
        after: 'Secret read back successfully — grant confirmed.'
      },
      {
        id: 'kv-reference',
        title: 'Reference it from the app',
        text: `Set the \`StorageConn\` setting on \`hello-lab\` to the reference string (the form is prefilled):

\`@Microsoft.KeyVault(VaultName=kv-floci-lab;SecretName=storage-conn)\`

Exact shape matters: vault name in \`VaultName=\`, secret in \`SecretName=\`. The host resolves it through the app identity at startup, so the literal value in settings is a pointer — rotate \`storage-conn\` inside the vault and the app picks up the new version without anyone editing settings.`,
        hint: 'Value: `@Microsoft.KeyVault(VaultName=kv-floci-lab;SecretName=storage-conn)` on key `StorageConn`.',
        task: {
          kind: 'set-setting',
          app: 'hello-lab',
          key: 'StorageConn',
          value: '@Microsoft.KeyVault(VaultName=kv-floci-lab;SecretName=storage-conn)'
        },
        check: {
          type: 'vaultReference',
          app: 'hello-lab',
          key: 'StorageConn',
          vault: 'kv-floci-lab',
          secret: 'storage-conn',
          label: 'StorageConn is a Key Vault reference to kv-floci-lab/storage-conn'
        },
        after: 'Reference wired. The secret lives in the vault; the setting holds only a pointer.'
      }
    ]
  }
];

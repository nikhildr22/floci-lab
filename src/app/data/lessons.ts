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
  },
  {
    id: 'cosmos-db',
    title: 'Cosmos DB',
    blurb: 'Create a catalog database, partition products by category, and prove an item id alone is not its identity.',
    icon: 'cube',
    level: 'core',
    setup: [],
    steps: [
      {
        id: 'cosmos-what',
        title: 'Documents, partitions, RU/s',
        info: true,
        text: `Cosmos DB (account \`cosmos-floci-lab\`) is Azure's globally distributed NoSQL database, multi-model: SQL, MongoDB, Cassandra, Gremlin, and Table APIs sit on one account. This lab simulates the **SQL API** — JSON documents in containers.

- Throughput is provisioned in **RU/s** (request units): reads, writes, and queries spend RUs, and you pay for the capacity whether the traffic arrives or not
- **Global distribution** replicates data across regions with multi-region writes and automatic failover — the sim is one local account, the model is the point
- A container declares a **partition key path**. Ours will be \`/category\`: the value comes from each item's \`category\` field, and point reads must name the partition value in \`--pk\`
- Query by the partition key to stay in one partition and cheap in RUs; a query across every partition fans out everywhere
- Identity is **\`(id, partitionKey)\`**, not \`id\` alone — the same id can exist once in each partition. Creating an existing pair conflicts (409)
- Every item carries an **etag**. Replace or upsert with \`--if-match <etag>\` and a stale etag fails 412 instead of silently clobbering a newer write`,
        tip: 'Pick the partition key from your biggest query pattern. A hot partition — one value taking most writes — throttles no matter how much RU/s you provision.'
      },
      {
        id: 'cosmos-db-create',
        title: 'Create the catalog database',
        text: `Run:

\`floci cosmos db create catalog\`

An empty database on account \`cosmos-floci-lab\`. Databases hold containers; containers hold the items. Nothing is billable in the sim, but the shape matches real Cosmos: account → database → container → item.`,
        task: { kind: 'cli', placeholder: 'floci cosmos db create catalog' },
        check: {
          type: 'cosmosDb',
          name: 'catalog',
          label: 'Database catalog exists'
        },
        after: 'Database catalog created. Empty until you add a container.'
      },
      {
        id: 'cosmos-container-create',
        title: 'Create the products container',
        text: `Run:

\`floci cosmos container create catalog products --pk /category\`

\`--pk /category\` declares the partition key path: each item's \`category\` field becomes its partition value. Choose it from how you query — here you will look products up by category, so \`/category\` keeps those reads in a single partition. In real Azure this choice is effectively permanent for a container, so it earns a minute of thought before creation.`,
        hint: 'Database, container name, then the partition path: `--pk /category`.',
        task: { kind: 'cli', placeholder: 'floci cosmos container create catalog products --pk /category' },
        check: {
          type: 'cosmosContainer',
          db: 'catalog',
          name: 'products',
          label: 'Container products exists in catalog'
        },
        after: 'Container products created, partitioned by /category.'
      },
      {
        id: 'cosmos-create-book',
        title: 'Create the books item',
        text: `Create the first product — \`p1\` in the \`books\` partition:

\`floci cosmos item create catalog products --id p1 --pk books --body '{"id":"p1","category":"books","title":"Dune"}'\`

The body is JSON stored verbatim. Note \`--pk books\` matches the body's \`category\` value — with partition path \`/category\`, those two must agree, or the item lands nowhere sensible.`,
        hint: 'Order: container, then --id p1, --pk books, then --body with one JSON argument.',
        task: {
          kind: 'cli',
          placeholder: "floci cosmos item create catalog products --id p1 --pk books --body '{\"id\":\"p1\",\"category\":\"books\",\"title\":\"Dune\"}'"
        },
        check: {
          type: 'cosmosItem',
          db: 'catalog',
          container: 'products',
          id: 'p1',
          partitionKey: 'books',
          exists: true,
          bodyIncludes: 'Dune',
          label: 'p1 exists in the books partition with title Dune'
        },
        after: 'p1 created in the books partition.'
      },
      {
        id: 'cosmos-same-id-other-partition',
        title: 'Same id, different partition',
        text: `Now the trick that makes Cosmos identity click. Create \`p1\` again — same id, different partition:

\`floci cosmos item create catalog products --id p1 --pk movies --body '{"id":"p1","category":"movies","title":"Dune: Part Two"}'\`

No 409: identity is \`(id, partitionKey)\`, so \`p1\` in \`books\` and \`p1\` in \`movies\` are two different items that happen to share a name. The price of that freedom: **reads must specify the partition**. \`--pk\` on read, upsert, and delete is not decoration — without it, \`id\` alone is ambiguous, and a point read in the wrong partition misses an item that plainly exists.`,
        hint: 'Same --id p1, new partition: --pk movies. The different title makes the two copies easy to tell apart.',
        task: {
          kind: 'cli',
          placeholder: "floci cosmos item create catalog products --id p1 --pk movies --body '{\"id\":\"p1\",\"category\":\"movies\",\"title\":\"Dune: Part Two\"}'"
        },
        check: [
          {
            type: 'cosmosItem',
            db: 'catalog',
            container: 'products',
            id: 'p1',
            partitionKey: 'movies',
            exists: true,
            bodyIncludes: 'Dune: Part Two',
            label: 'p1 also exists in the movies partition (Dune: Part Two)'
          },
          {
            type: 'cosmosItem',
            db: 'catalog',
            container: 'products',
            minCount: 2,
            label: 'products holds at least 2 items container-wide'
          }
        ],
        after: 'Two items named p1, one per partition. Identity is the pair, not the id.'
      },
      {
        id: 'cosmos-upsert-book',
        title: 'Upsert the books item',
        text: `Revise the books copy:

\`floci cosmos item upsert catalog products --id p1 --pk books --body '{"id":"p1","category":"books","title":"Dune (revised)"}'\`

\`create\` on an existing \`(id, partitionKey)\` pair would conflict (409). \`upsert\` overwrites exactly that pair — the \`movies\` copy is untouched because its partition differs, and the count stays at two items.

In real writes you would usually guard the replace with the item etag: \`floci cosmos item upsert ... --if-match <etag>\`. If another writer changed the item first, the stale etag fails 412 and nobody's update is silently lost.`,
        hint: 'Upsert names the same pair as create: --id p1 --pk books. Only the body title changes.',
        task: {
          kind: 'cli',
          placeholder: "floci cosmos item upsert catalog products --id p1 --pk books --body '{\"id\":\"p1\",\"category\":\"books\",\"title\":\"Dune (revised)\"}'"
        },
        check: [
          {
            type: 'cosmosItem',
            db: 'catalog',
            container: 'products',
            id: 'p1',
            partitionKey: 'books',
            exists: true,
            bodyIncludes: 'revised',
            label: 'p1 in the books partition now has the revised title'
          },
          {
            type: 'cosmosItem',
            db: 'catalog',
            container: 'products',
            minCount: 2,
            label: 'Upsert did not duplicate: products still holds at least 2 items'
          }
        ],
        after: 'Books copy revised in place. Still 2 items — upsert overwrites, never duplicates.'
      },
      {
        id: 'cosmos-query-books',
        title: 'Query one partition',
        text: `Query the books partition:

\`floci cosmos item query catalog products --where "c.category='books'"\`

The predicate is one equality filter over the JSON body — \`c.category='books'\` matches the revised books \`p1\` and not the \`movies\` one. In real Cosmos, filtering on the partition key field keeps the query inside a single partition (cheap, predictable RUs); drop it and the query fans out across all partitions.

A query is a read: it returns items and stores nothing. The checks confirm both items are still there, unchanged, after the read.`,
        hint: 'Double quotes around the whole predicate, single quotes around books inside it.',
        task: {
          kind: 'cli',
          placeholder: "floci cosmos item query catalog products --where \"c.category='books'\""
        },
        check: [
          {
            type: 'cosmosItem',
            db: 'catalog',
            container: 'products',
            id: 'p1',
            partitionKey: 'books',
            exists: true,
            bodyIncludes: 'revised',
            label: 'The books p1 still exists with the revised title after the query'
          },
          {
            type: 'cosmosItem',
            db: 'catalog',
            container: 'products',
            minCount: 2,
            label: 'products still holds at least 2 items after the query'
          }
        ],
        after: 'Query matched the books partition only. Reads change nothing.'
      }
    ]
  },
  {
    id: 'table-storage',
    title: 'Table Storage',
    blurb: 'Model customers as partition + row keys, upsert three entities across two partitions, then delete one row.',
    icon: 'list',
    level: 'intro',
    setup: [],
    steps: [
      {
        id: 'table-what',
        title: 'Partition key, row key, no schema',
        info: true,
        text: `Table Storage lives on the storage account (\`devstoreaccount1\`) beside Blob and Queue. It stores semi-structured **entities** — no tables-and-joins schema, just properties on each row:

- Every entity is addressed by **\`(PartitionKey, RowKey)\`**. The pair is its identity: upserting the same pair overwrites, a different pair is a different entity
- **PartitionKey** groups related entities (here: a region). Entities are stored sorted by partition, then row — a scan of one partition is cheap, a scan of everything is not
- **RowKey** is the unique name within the partition — think customer id inside the region partition
- Properties are **schemaless-ish**: pass \`--props "name=...,city=..."\` and each entity carries its own set. No indexes, no joins, no SQL — you design keys so the query you need is a partition scan
- That is the design constraint: pick the partition key from your access pattern, and spread writes across partitions. One giant hot partition throttles, however simple the rows look
- Real Azure also offers Cosmos DB's **Table API** for Table-shaped data with global distribution. Classic Table Storage trades those features for the lowest cost on a storage account`,
        tip: 'Design the partition key first. In Table Storage, the key choice is the query plan.'
      },
      {
        id: 'table-create',
        title: 'Create the customers table',
        text: `Run:

\`floci table create customers\`

An empty table. Tables hold entities; there is no schema to declare up front, so creation finishes the setup and the first upsert defines the shape.`,
        task: { kind: 'cli', placeholder: 'floci table create customers' },
        check: {
          type: 'table',
          name: 'customers',
          label: 'Table customers exists'
        },
        after: 'Table customers created, ready for entities.'
      },
      {
        id: 'table-upsert-c100',
        title: 'Upsert the first EMEA customer',
        text: `Upsert the first EMEA customer:

\`floci table entity upsert customers --pk customers-emea --rk c100 --props "name=Ada,city=Berlin"\`

\`--pk customers-emea\` chooses the partition, \`--rk c100\` names the entity inside it, and \`--props\` is a comma list of \`key=value\` pairs. Upsert means create-or-overwrite: running the same pair again replaces Ada's properties instead of duplicating her.`,
        hint: 'Table, then --pk and --rk, then --props with both pairs inside the quotes.',
        task: {
          kind: 'cli',
          placeholder: 'floci table entity upsert customers --pk customers-emea --rk c100 --props "name=Ada,city=Berlin"'
        },
        check: {
          type: 'tableEntity',
          table: 'customers',
          partitionKey: 'customers-emea',
          rowKey: 'c100',
          exists: true,
          label: 'c100 exists in the customers-emea partition'
        },
        after: 'Ada stored as (customers-emea, c100).'
      },
      {
        id: 'table-upsert-c101',
        title: 'Add a second entity to the partition',
        text: `Add a second customer to the same partition:

\`floci table entity upsert customers --pk customers-emea --rk c101 --props "name=Grace,city=Munich"\`

Same partition, new row key. The EMEA partition now holds two entities that one partition scan can list — that scan, not a secondary index, is how Table queries work.`,
        hint: 'Same --pk customers-emea, new --rk c101.',
        task: {
          kind: 'cli',
          placeholder: 'floci table entity upsert customers --pk customers-emea --rk c101 --props "name=Grace,city=Munich"'
        },
        check: [
          {
            type: 'tableEntity',
            table: 'customers',
            partitionKey: 'customers-emea',
            rowKey: 'c101',
            exists: true,
            label: 'c101 exists in the customers-emea partition'
          },
          {
            type: 'tableEntity',
            table: 'customers',
            partitionKey: 'customers-emea',
            minCount: 2,
            label: 'customers-emea partition holds at least 2 entities'
          }
        ],
        after: 'Grace joined Ada in customers-emea. One partition, two rows.'
      },
      {
        id: 'table-upsert-c200',
        title: 'Open a second partition',
        text: `Now cross the ocean — same table, different partition:

\`floci table entity upsert customers --pk customers-americas --rk c200 --props "name=Lin,city=Sao Paulo"\`

\`c200\` in \`customers-americas\` has nothing to do with the EMEA rows except sharing a table. Identity is still the pair: the same row key could exist in both partitions and be two different customers. Listing \`--pk customers-emea\` would return Ada and Grace only — partitions are the unit of query.`,
        hint: 'New partition, new row key: --pk customers-americas --rk c200.',
        task: {
          kind: 'cli',
          placeholder: 'floci table entity upsert customers --pk customers-americas --rk c200 --props "name=Lin,city=Sao Paulo"'
        },
        check: [
          {
            type: 'tableEntity',
            table: 'customers',
            partitionKey: 'customers-americas',
            rowKey: 'c200',
            exists: true,
            label: 'c200 exists in the customers-americas partition'
          },
          {
            type: 'tableEntity',
            table: 'customers',
            partitionKey: 'customers-emea',
            minCount: 2,
            label: 'customers-emea still holds its 2 entities'
          }
        ],
        after: 'Lin stored in customers-americas. EMEA is unchanged at 2.'
      },
      {
        id: 'table-delete-c100',
        title: 'Delete one entity',
        text: `Delete Ada's entity:

\`floci table entity delete customers --pk customers-emea --rk c100\`

Delete names the exact pair, so Grace — same partition, different row key — stays, and the Americas partition is untouched. The EMEA partition drops from two entities to one.`,
        hint: 'Table, then the exact pair: --pk customers-emea --rk c100.',
        task: {
          kind: 'cli',
          placeholder: 'floci table entity delete customers --pk customers-emea --rk c100'
        },
        check: [
          {
            type: 'tableEntity',
            table: 'customers',
            partitionKey: 'customers-emea',
            rowKey: 'c100',
            exists: false,
            label: 'c100 is gone from customers-emea'
          },
          {
            type: 'tableEntity',
            table: 'customers',
            partitionKey: 'customers-emea',
            minCount: 1,
            label: 'customers-emea still holds at least 1 entity (Grace)'
          }
        ],
        after: 'Ada deleted. Grace remains in EMEA, Lin remains in Americas.'
      },
      {
        id: 'table-vs-cosmos',
        title: 'Table vs Cosmos: pick the model',
        info: true,
        text: `Same key idea, different bill and query model:

- **Table Storage**: \`(PartitionKey, RowKey)\` rows on a storage account. Cheapest option, schemaless-ish properties, and queries are partition scans — perfect when the partition key is the question ("all customers in EMEA"). No global distribution, no SQL
- **Cosmos DB (SQL API)**: JSON documents behind a partition key path, SQL queries, global distribution, tunable consistency, and throughput provisioned in RU/s. You pay for latency and geo-scale, and you get a real query language for it
- **Cosmos Table API** sits between them in real Azure: Table-shaped keys with Cosmos global distribution, when geography matters but the data model does not change

Rule of thumb: if \`(pk, rk)\` and simple properties answer the query, Table Storage is the honest, cheap fit. Reach for Cosmos when the query itself — SQL filters, global reads/writes, consistency choices — is the requirement.`
      }
    ]
  },
  {
    id: 'azure-sql',
    title: 'Azure SQL',
    blurb: 'Create appdb, build an employees table, and run INSERT, SELECT, UPDATE, and DELETE in T-SQL.',
    icon: 'list',
    level: 'core',
    setup: [],
    steps: [
      {
        id: 'sql-what',
        title: 'Rows, tables, and T-SQL',
        info: true,
        text: `Azure SQL is Microsoft's relational database service, and it still runs most business data for a reason: structure, integrity, and joins you can reason about.

- A **server** (\`sql-floci-lab\` here) holds **databases**; a database holds **tables**; a table holds **rows**, each row following declared **columns** with types
- You talk to it in **T-SQL**: \`CREATE\` shapes, \`INSERT\` adds rows, \`SELECT\` reads, \`UPDATE\` and \`DELETE\` change them
- The relational model earns its keep with transactions (all-or-nothing multi-row changes), constraints, and joins across tables — the things documents and key-value stores make you rebuild by hand

This sim parses one T-SQL statement per \`floci sql exec\` call: \`CREATE DATABASE\`, \`CREATE TABLE\`, \`INSERT\`, \`SELECT\`, \`UPDATE\`, and \`DELETE\`. Keywords are case-insensitive, and the Resources SQL panel shows the result.
`,
        tip: 'SQL strings use single quotes. The double quotes in these CLI commands are the shell quoting the whole statement.'
      },
      {
        id: 'sql-create-db',
        title: 'Create the appdb database',
        text: `Run:

\`floci sql exec "CREATE DATABASE appdb"\`

An empty database on server \`sql-floci-lab\`. Nothing targets it yet — the next statement names it explicitly with \`--db appdb\`. (There is also a shortcut \`floci sql db create <name>\`; \`exec\` is the form this lesson sticks to, since every other step uses it.)`,
        task: { kind: 'cli', placeholder: 'floci sql exec "CREATE DATABASE appdb"' },
        check: {
          type: 'sqlDb',
          name: 'appdb',
          label: 'Database appdb exists'
        },
        after: 'Database appdb created, empty until you add a table.'
      },
      {
        id: 'sql-create-table',
        title: 'Create the employees table',
        text: `Run:

\`floci sql exec "CREATE TABLE employees (id INT, name NVARCHAR(100), city NVARCHAR(100))" --db appdb\`

The parenthesised list declares the columns: \`id\` as \`INT\`, and \`name\`/\`city\` as \`NVARCHAR(100)\` — variable-length text up to 100 characters. \`--db appdb\` says which database the statement runs against; without it, the sim uses the first database. Types are stored verbatim, so the panel shows exactly what you declared.`,
        hint: 'The whole CREATE TABLE is one quoted statement; `--db appdb` goes after the closing quote.',
        task: {
          kind: 'cli',
          placeholder: 'floci sql exec "CREATE TABLE employees (id INT, name NVARCHAR(100), city NVARCHAR(100))" --db appdb'
        },
        check: {
          type: 'sqlTable',
          db: 'appdb',
          name: 'employees',
          label: 'Table employees exists in appdb'
        },
        after: 'Table employees created with id, name, and city columns.'
      },
      {
        id: 'sql-insert-ada',
        title: 'Insert the first row',
        text: `Insert Ada:

\`floci sql exec "INSERT INTO employees (id, name, city) VALUES (1, 'Ada', 'Berlin')" --db appdb\`

The column list names ids and names in order; \`VALUES\` supplies one literal per column, positionally. \`'Ada'\` and \`'Berlin'\` are SQL string literals — single quotes inside the statement, while the double quotes around the whole statement belong to the shell.`,
        hint: 'Keep the single quotes around Ada and Berlin; they become the stored values.',
        task: {
          kind: 'cli',
          placeholder: "floci sql exec \"INSERT INTO employees (id, name, city) VALUES (1, 'Ada', 'Berlin')\" --db appdb"
        },
        check: {
          type: 'sqlRows',
          db: 'appdb',
          table: 'employees',
          minCount: 1,
          label: 'employees holds at least 1 row'
        },
        after: 'Ada inserted. One row in employees.'
      },
      {
        id: 'sql-insert-grace',
        title: 'Insert a second row',
        text: `Insert Grace, in a different city:

\`floci sql exec "INSERT INTO employees (id, name, city) VALUES (2, 'Grace', 'Munich')" --db appdb\`

Two rows, two cities. That spread is what makes the next step interesting: a \`WHERE\` clause can now tell Berlin and Munich apart.`,
        hint: 'Same shape as Ada\'s insert; only the id, name, and city change.',
        task: {
          kind: 'cli',
          placeholder: "floci sql exec \"INSERT INTO employees (id, name, city) VALUES (2, 'Grace', 'Munich')\" --db appdb"
        },
        check: {
          type: 'sqlRows',
          db: 'appdb',
          table: 'employees',
          minCount: 2,
          label: 'employees holds at least 2 rows'
        },
        after: 'Grace inserted. Two rows: Berlin and Munich.'
      },
      {
        id: 'sql-select-berlin',
        title: 'Read with SELECT and WHERE',
        text: `Query for the Berlin employee:

\`floci sql exec "SELECT id, name FROM employees WHERE city = 'Berlin'" --db appdb\`

\`SELECT id, name\` picks the columns to return (note: \`city\` is not selected), \`FROM employees\` names the table, and \`WHERE city = 'Berlin'\` keeps only matching rows — Ada, not Grace. Drop the \`WHERE\` and you get every row; that is the whole filtering idea in one clause.

A \`SELECT\` is a read: it stores nothing, so the row count stays at 2.`,
        hint: 'Id and name are the selected columns; the WHERE predicate filters on city.',
        task: {
          kind: 'cli',
          placeholder: "floci sql exec \"SELECT id, name FROM employees WHERE city = 'Berlin'\" --db appdb"
        },
        check: {
          type: 'sqlRows',
          db: 'appdb',
          table: 'employees',
          minCount: 2,
          label: 'employees still holds at least 2 rows after the SELECT'
        },
        after: 'SELECT matched the Berlin row only. Reads change nothing.'
      },
      {
        id: 'sql-update-ada',
        title: 'Update one row',
        text: `Move Ada to Bonn:

\`floci sql exec "UPDATE employees SET city = 'Bonn' WHERE id = 1" --db appdb\`

\`SET city = 'Bonn'\` is the change; \`WHERE id = 1\` scopes it to Ada's row. Without a \`WHERE\`, an update rewrites every row — this sim requires the clause, which is a good habit enforced. The row count is unchanged at 2: verify in the Resources SQL panel that id 1 now shows city \`Bonn\` and Grace is untouched.`,
        hint: 'SET changes the city; WHERE id = 1 picks the single row to change.',
        task: {
          kind: 'cli',
          placeholder: "floci sql exec \"UPDATE employees SET city = 'Bonn' WHERE id = 1\" --db appdb"
        },
        check: {
          type: 'sqlRows',
          db: 'appdb',
          table: 'employees',
          minCount: 2,
          label: 'employees still holds at least 2 rows after the UPDATE'
        },
        after: 'Ada updated to Bonn. Verify id 1 in the Resources SQL panel.'
      },
      {
        id: 'sql-delete-grace',
        title: 'Delete a row',
        text: `Remove Grace:

\`floci sql exec "DELETE FROM employees WHERE id = 2" --db appdb\`

\`WHERE id = 2\` deletes exactly that row; Ada (now in Bonn) stays. The count drops from two to one — there is no exact-count check for this, so verify in the Resources SQL panel that employees now holds a single row, id 1 in Bonn.`,
        hint: 'The WHERE clause is the safety: id = 2 deletes Grace only.',
        task: {
          kind: 'cli',
          placeholder: "floci sql exec \"DELETE FROM employees WHERE id = 2\" --db appdb"
        },
        check: {
          type: 'sqlRows',
          db: 'appdb',
          table: 'employees',
          exists: true,
          minCount: 1,
          label: 'employees table exists and still holds at least 1 row after the DELETE (verify the count dropped to 1 in the panel)'
        },
        after: 'Grace deleted. One row left: Ada in Bonn.'
      }
    ]
  },
  {
    id: 'redis',
    title: 'Redis cache',
    blurb: 'Seed a session with a TTL, count with INCR, and store a hash and a list in the redis-floci-lab cache.',
    icon: 'key',
    level: 'core',
    setup: [],
    steps: [
      {
        id: 'redis-what',
        title: 'Sub-millisecond memory, typed keys',
        info: true,
        text: `Redis is an in-memory data store: keys live in RAM on the server, so reads and writes land in well under a millisecond. This lab seeds one cache, \`redis-floci-lab\`, empty and ready.

- Every key has a **type**: **string** (plain values, counters, serialized blobs), **hash** (field/value pairs under one key), **list** (ordered, push/pop at either end), and **set** (unique members). Acting on a key as the wrong type is an error (\`WRONGTYPE\`)
- Keys can carry a **TTL**: \`SET ... EX 300\` expires that key after 300 seconds. Here expiry is lazy — swept on the next read or write
- **Eviction**: when memory fills, Redis drops keys by policy (commonly approximate LRU) instead of failing writes. Data can disappear under pressure; that is normal cache behaviour, not data loss to fear — if the cache is disposable
- The classic pattern is **cache-aside**: check the cache, on a miss load from the real store (SQL, say), then \`SET\` the answer back with a TTL. The next caller hits memory`,
        tip: 'Redis is a cache first. The source of truth lives elsewhere, unless you deliberately turn on persistence.'
      },
      {
        id: 'redis-set-session',
        title: 'Set a session with a TTL',
        text: `Run:

\`floci redis redis-floci-lab SET session:42 "abc123" EX 300\`

Cache name first, then the Redis command. \`session:42\` follows the usual \`prefix:id\` naming convention, \`"abc123"\` is the string value, and \`EX 300\` sets a 300-second TTL — the session token quietly expires in five minutes unless it is refreshed.`,
        hint: 'Cache, verb, key, quoted value, then `EX 300` last.',
        task: { kind: 'cli', placeholder: 'floci redis redis-floci-lab SET session:42 "abc123" EX 300' },
        check: {
          type: 'redisKey',
          cache: 'redis-floci-lab',
          key: 'session:42',
          exists: true,
          keyType: 'string',
          valueEquals: 'abc123',
          label: 'session:42 is a string key holding abc123'
        },
        after: 'Session stored with a 300-second TTL.'
      },
      {
        id: 'redis-get-session',
        title: 'Read it back',
        text: `Get the session:

\`floci redis redis-floci-lab GET session:42\`

The output shows \`abc123\` — the round trip works, and this read changed nothing (the TTL keeps counting down). A missing key would return \`(nil)\` instead; here the session is alive.`,
        task: { kind: 'cli', placeholder: 'floci redis redis-floci-lab GET session:42' },
        check: {
          type: 'redisKey',
          cache: 'redis-floci-lab',
          key: 'session:42',
          exists: true,
          valueEquals: 'abc123',
          label: 'session:42 still exists holding abc123 after the GET'
        },
        after: 'GET returned abc123. The session is alive.'
      },
      {
        id: 'redis-incr-first',
        title: 'Count a first visit',
        text: `Increment a counter that does not exist yet:

\`floci redis redis-floci-lab INCR counter:visits\`

\`INCR\` on a missing key treats it as 0, increments atomically, and returns the new value: \`1\`. Atomic matters — two callers incrementing at once cannot both read 0 and both write 1, the lost-update bug a hand-rolled \`GET\` + \`SET\` counter has.`,
        hint: 'One verb, one key: `INCR counter:visits`. The missing key starts at 0.',
        task: { kind: 'cli', placeholder: 'floci redis redis-floci-lab INCR counter:visits' },
        check: {
          type: 'redisKey',
          cache: 'redis-floci-lab',
          key: 'counter:visits',
          valueEquals: '1',
          label: 'counter:visits is 1 after the first INCR'
        },
        after: 'First visit counted: counter:visits is 1.'
      },
      {
        id: 'redis-incr-second',
        title: 'Count a second visit',
        text: `Increment the same counter again:

\`floci redis redis-floci-lab INCR counter:visits\`

Now it returns \`2\` — the same key, incremented in place. That is why counters like this live in Redis: \`INCR\` is one atomic step on the server, so concurrent increments never overwrite each other.`,
        hint: 'Same command as the last step; the stored value moves 1 → 2.',
        task: { kind: 'cli', placeholder: 'floci redis redis-floci-lab INCR counter:visits' },
        check: {
          type: 'redisKey',
          cache: 'redis-floci-lab',
          key: 'counter:visits',
          valueEquals: '2',
          label: 'counter:visits is 2 after the second INCR'
        },
        after: 'Second visit counted: counter:visits is 2.'
      },
      {
        id: 'redis-hset-user',
        title: 'Store a hash of fields',
        text: `Store a user profile as a hash:

\`floci redis redis-floci-lab HSET user:1 name "Ada" city "Berlin"\`

A hash is a small map under one key: the field/value pairs \`name=Ada\` and \`city=Berlin\` live together at \`user:1\`, updatable field by field (\`HGET user:1 city\`, \`HGETALL user:1\` in real Redis) without rewriting the whole value — handy for profiles and session-shaped records.`,
        hint: 'Pairs follow the key: field `name`, value `"Ada"`, field `city`, value `"Berlin"`.',
        task: { kind: 'cli', placeholder: 'floci redis redis-floci-lab HSET user:1 name "Ada" city "Berlin"' },
        check: {
          type: 'redisKey',
          cache: 'redis-floci-lab',
          key: 'user:1',
          exists: true,
          keyType: 'hash',
          label: 'user:1 is a hash key'
        },
        after: 'Ada\'s profile stored as a hash at user:1.'
      },
      {
        id: 'redis-lpush-job',
        title: 'Push onto a list',
        text: `Push a job onto a list:

\`floci redis redis-floci-lab LPUSH queue:jobs "job-1"\`

\`LPUSH\` adds at the head (left) of the list. Lists double as simple queues — \`LPUSH\`/\`RPUSH\` enqueue, \`LRANGE\` inspects — though for durable, multi-consumer delivery you would graduate to Service Bus (see that lesson). Here the key's type is what matters: \`queue:jobs\` is now a list.`,
        hint: 'Push verb, list key, quoted job name: `LPUSH queue:jobs "job-1"`.',
        task: { kind: 'cli', placeholder: 'floci redis redis-floci-lab LPUSH queue:jobs "job-1"' },
        check: {
          type: 'redisKey',
          cache: 'redis-floci-lab',
          key: 'queue:jobs',
          exists: true,
          keyType: 'list',
          label: 'queue:jobs is a list key'
        },
        after: 'job-1 pushed. queue:jobs is a list.'
      },
      {
        id: 'redis-ttl-session',
        title: 'Check the TTL counting down',
        text: `Ask how long the session has left:

\`floci redis redis-floci-lab TTL session:42\`

\`TTL\` returns the seconds remaining — roughly 300, a little less by now, since the clock started at the \`SET\`. (\`-1\` means the key persists with no expiry, \`-2\` that it is missing; expiry is lazy here, so a passed key disappears on the next access rather than on the tick.) Like the earlier \`GET\`, \`TTL\` is a read: the session key still exists afterwards.`,
        hint: 'Cache, verb, key: `TTL session:42`. Expect a number near 300, not exactly 300.',
        task: { kind: 'cli', placeholder: 'floci redis redis-floci-lab TTL session:42' },
        check: {
          type: 'redisKey',
          cache: 'redis-floci-lab',
          key: 'session:42',
          exists: true,
          label: 'session:42 still exists (the TTL read changed nothing)'
        },
        after: 'TTL reported the remaining seconds. The session is still alive and counting down.'
      },
      {
        id: 'redis-wrap',
        title: 'Cache-aside, and when not to',
        info: true,
        text: `Recap the pattern this lesson was quietly running: the app checks Redis first; on a miss it loads from the system of record (the Azure SQL lesson before this one) and \`SET\`s the answer back with a TTL. Sessions, counters (\`INCR\`), profiles (hashes), and small queues (lists) are all the same shape — fast, typed, disposable.

When **not** to reach for Redis:

- It is the only copy of data you cannot lose — memory is evictable (LRU under pressure drops keys) and, without persistence configured, a restart empties the cache
- The query needs joins, constraints, or transactions — that is SQL's job; Redis has no \`WHERE\`
- The working set dwarfs RAM: you would pay for memory as a database, the most expensive seat in the house

Rule of thumb: Redis in front of a real store, holding values you can always rebuild. The moment losing a key loses data, the key belongs in SQL or Cosmos — and Redis keeps a copy.`
      }
    ]
  }
];

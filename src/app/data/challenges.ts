import type { Challenge } from '../core/models';

/* Correct reference pipeline: variables defined once, zip from inside
   publish/, deploy pins the per-function script root, smoke curls the
   production URL. lesson 3 ("Deploy & invoke") teaches this shape. */
const CORRECT_PIPELINE = `trigger: main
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

/* Ghost app: identical pipeline, but the appName variable has a typo
   (hello-labb) so every $(appName) expansion targets a missing app. */
const GHOST_PIPELINE = `trigger: main
variables:
  appName: hello-labb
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

/* Missing script root: the deploy task carries no scriptRoot input, so
   nothing ever sets the app script root (and no AzureWebJobsScriptRoot
   setting exists either). Deploy records fine; the host cannot start. */
const NO_SCRIPTROOT_PIPELINE = `trigger: main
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

/* Nested package: the zip step has no workingDirectory, so it archives
   from the repo root and publish/.azurefunctions ends up one folder
   too deep. Everything else is correct. */
const NESTED_ZIP_PIPELINE = `trigger: main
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

/* Leaked key: the full storage connection string (dev key) is pasted
   into appSettings. It works — that is exactly why it survived review. */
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

/* False green: Build + Deploy only (deploy also carries no scriptRoot
   input). The run is green, nothing ever invokes the function, and the
   missing script root stays hidden until someone calls it manually. */
const NO_SMOKE_PIPELINE = `trigger: main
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
      - task: AzureAppServiceSettings@1
        inputs:
          appName: $(appName)
          appSettings: |
            FUNCTIONS_WORKER_RUNTIME=dotnet-isolated
            AzureWebJobsStorage=$(STORAGE_CONNECTION_STRING)
`;

export const CHALLENGES: Challenge[] = [
  {
    id: 'ghost-app',
    title: 'Ghost app',
    theme: 'Variables & naming',
    blurb: 'Build is green, Deploy fails, and production stays empty. The pipeline is aiming at an app that does not exist.',
    symptom:
      'Run it: Build succeeds, then Deploy fails with "App \'hello-labb\' was not found. Create it first". Smoke is skipped, production has no deployment, and invoking hello-lab returns 404 (no deployment in slot \'production\').',
    icon: 'cloud',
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
    yaml: GHOST_PIPELINE,
    goal: [
      {
        type: 'pipeline',
        status: 'succeeded',
        stages: ['Build', 'Deploy', 'Smoke'],
        label: 'Pipeline succeeded (Build, Deploy, Smoke)'
      },
      {
        type: 'deployed',
        app: 'hello-lab',
        slot: 'production',
        label: 'hello-lab production has a deployment'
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
    hints: [
      'Read the Deploy error literally: it names the app it looked for. Compare that name with the app in the Resources panel, character by character.',
      'Follow `$(appName)` everywhere: the deploy task, the settings task, and the smoke URL all expand the same variable, so one typo breaks all three.',
      'Fix the variable, do not create a second app to match the typo. One variable, one app name: `appName: hello-lab`.'
    ],
    solution: {
      text: [
        'In the `variables:` block, change `appName: hello-labb` to `appName: hello-lab`.',
        'Re-run the pipeline: Build, Deploy, and Smoke should now all succeed against the real app.',
        'Confirm production has a deployment and the smoke response is 200 with "Hello, CI".'
      ],
      yaml: CORRECT_PIPELINE
    },
    explain:
      'Variable expansion is silent: `$(appName)` faithfully becomes hello-labb in the deploy task, the settings task, and the smoke URL, so the pipeline consistently targets an app that was never created. Creating hello-labb would only fork the app identity. The fix is one edit at the single definition point — which is why names belong in `variables:`, never repeated as literals across steps.'
  },
  {
    id: 'missing-script-root',
    title: 'Missing script root',
    theme: 'App configuration',
    blurb: 'Deploy is green but every invocation returns 500. The package arrived; the host cannot find the functions.',
    symptom:
      'Run it: Build and Deploy succeed and production holds a deployment, but Smoke fails with HTTP 500 — "Function host failed to start: expected script root \'/home/site/wwwroot/HelloHttp\' but found \'(unset)\'". Calling HelloHttp manually gives the same 500.',
    icon: 'settings',
    level: 'core',
    setup: [
      {
        op: 'createApp',
        name: 'hello-lab',
        stack: 'DOTNET-ISOLATED|10.0',
        runtime: 'dotnet-isolated',
        scriptRoot: null,
        settings: { FUNCTIONS_WORKER_RUNTIME: 'dotnet-isolated' }
      }
    ],
    yaml: NO_SCRIPTROOT_PIPELINE,
    goal: [
      {
        type: 'pipeline',
        status: 'succeeded',
        stages: ['Build', 'Deploy', 'Smoke'],
        label: 'Pipeline succeeded (Build, Deploy, Smoke)'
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
      },
      {
        type: 'appExists',
        name: 'hello-lab',
        stack: 'DOTNET-ISOLATED|10.0',
        scriptRoot: '/home/site/wwwroot/HelloHttp',
        label: 'Effective script root is /home/site/wwwroot/HelloHttp'
      }
    ],
    hints: [
      'Deploy succeeding only means the package was recorded. The 500 happens at invocation, when the host actually starts — check the app, not the artifact.',
      'Floci nests each function at `/home/site/wwwroot/HelloHttp`. The host must be pointed there: check the script root in Resources (or `floci inspect hello-lab`). It is unset on this app.',
      'Set it on the app: script root `/home/site/wwwroot/HelloHttp` in Resources (equivalently the `AzureWebJobsScriptRoot` setting), or pin `scriptRoot:` on the `AzureFunctionApp@2` deploy task. Then re-run.'
    ],
    solution: {
      text: [
        'Repair the live app: set its script root to `/home/site/wwwroot/HelloHttp` (the updateApp op in the solution does this; in the UI, edit the app in Resources).',
        'Pin the same value as `scriptRoot: /home/site/wwwroot/HelloHttp` on the `AzureFunctionApp@2` task in the solution YAML, so future deploys keep it correct.',
        'Re-run the pipeline: Smoke should return 200 with "Hello, CI".'
      ],
      yaml: CORRECT_PIPELINE,
      ops: [
        {
          op: 'updateApp',
          app: 'hello-lab',
          scriptRoot: '/home/site/wwwroot/HelloHttp'
        }
      ]
    },
    explain:
      'This is the Floci per-function nesting workaround: code lands in `/home/site/wwwroot/HelloHttp`, while a .NET isolated publish puts `.azurefunctions/` at the package root, so the host needs its script root pointed at that nested folder. The effective root is the app script root, or the `AzureWebJobsScriptRoot` setting if that is unset. Deploy never starts the host, which is why Deploy stayed green while Smoke went red — only invocation proves the pointer is right.'
  },
  {
    id: 'wrong-runtime',
    title: 'Wrong runtime',
    theme: 'Runtime stack',
    blurb: 'The pipeline YAML is perfect, Deploy even succeeds — then Smoke returns 503 and the host exits with code 150.',
    symptom:
      'Run it: Build succeeds and Deploy succeeds with a warning that the stack does not match net10.0, but Smoke fails with HTTP 503 — "Host exited with code 150: stack DOTNET-ISOLATED|8.0 cannot run net10.0". The YAML is not the problem.',
    icon: 'rocket',
    level: 'core',
    setup: [
      {
        op: 'createApp',
        name: 'hello-lab',
        stack: 'DOTNET-ISOLATED|8.0',
        runtime: 'dotnet-isolated',
        scriptRoot: '/home/site/wwwroot/HelloHttp',
        settings: { FUNCTIONS_WORKER_RUNTIME: 'dotnet-isolated' }
      }
    ],
    yaml: CORRECT_PIPELINE,
    goal: [
      {
        type: 'pipeline',
        status: 'succeeded',
        stages: ['Build', 'Deploy', 'Smoke'],
        label: 'Pipeline succeeded (Build, Deploy, Smoke)'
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
      },
      {
        type: 'appExists',
        name: 'hello-lab',
        stack: 'DOTNET-ISOLATED|10.0',
        label: 'App stack is DOTNET-ISOLATED|10.0'
      }
    ],
    hints: [
      'Read the smoke body, not just the status: "exited with code 150" plus the two versions it names (DOTNET-ISOLATED|8.0 vs net10.0) is the whole diagnosis.',
      'The repo is `net10.0` (see Resources, or `floci inspect hello-lab`). The stack is app configuration, not pipeline YAML — no YAML edit can change which runtime image the app runs.',
      'Update the app stack to `DOTNET-ISOLATED|10.0` in Resources, then re-run the pipeline so the new deployment is recorded against the matching stack.'
    ],
    solution: {
      text: [
        'Change the app stack from `DOTNET-ISOLATED|8.0` to `DOTNET-ISOLATED|10.0` (the updateApp op in the solution; in the UI, edit the app in Resources).',
        'Keep the (already correct) pipeline YAML as-is.',
        'Re-run: Deploy should record a compatible deployment and Smoke should return 200 with "Hello, CI".'
      ],
      yaml: CORRECT_PIPELINE,
      ops: [
        {
          op: 'updateApp',
          app: 'hello-lab',
          stack: 'DOTNET-ISOLATED|10.0'
        }
      ]
    },
    explain:
      'Stack and framework are a contract: `DOTNET-ISOLATED|10.0` pairs with `net10.0`. A mismatch still deploys, because deploying only records the package against the slot; the failure shows up when the host process tries to start on a runtime that cannot run this build, hence 503 and exit code 150. Debug order matters: when a deploy "works" but invocation does not, verify stack ↔ framework before touching the artifact.'
  },
  {
    id: 'nested-package',
    title: 'Nested package',
    theme: 'Packaging',
    blurb: 'Publish and zip both succeed, yet Deploy rejects the drop: `.azurefunctions/` is one folder too deep.',
    symptom:
      'Run it: Build logs a warning that the ZIP was created from the repo root, then Deploy fails with "ZIP root is wrong: \'.azurefunctions/\' is nested under \'publish/\'". Smoke is skipped, and the artifact shows `rootValid` false with files listed under `publish/`.',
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
    yaml: NESTED_ZIP_PIPELINE,
    goal: [
      {
        type: 'artifact',
        published: true,
        packaged: true,
        rootValid: true,
        includes: ['.azurefunctions/functions.metadata'],
        label: 'Artifact is published, packaged, and rooted at the ZIP root'
      },
      {
        type: 'pipeline',
        status: 'succeeded',
        stages: ['Build', 'Deploy', 'Smoke'],
        label: 'Pipeline succeeded (Build, Deploy, Smoke)'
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
    hints: [
      'Look at the artifact file list, not the step statuses: every entry starts with `publish/`. The contents are there — just one level too deep.',
      'The zip step is missing its `workingDirectory`. Without it, zip archives the repo root and wraps everything in an extra `publish/` folder.',
      'Add `workingDirectory: publish` under the zip step so zip runs inside `publish/` and archives its contents: `.azurefunctions/` lands at the ZIP root.'
    ],
    solution: {
      text: [
        'Add `workingDirectory: publish` to the zip step (aligned under `script:`).',
        'Re-run the pipeline: the artifact should show `rootValid` true with `.azurefunctions/functions.metadata` at the top level.',
        'Deploy and Smoke should then pass, with the smoke response 200 "Hello, CI".'
      ],
      yaml: CORRECT_PIPELINE
    },
    explain:
      'The ZIP root is a contract: Floci looks for `.azurefunctions/` beside the DLL at the archive root. Zipping from the repo root produces `publish/.azurefunctions/` — the same files, nested one level down — so the host finds no metadata where it expects it and the deploy is rejected. Rule: `cd` into `publish/`, then zip the contents. Never zip the `publish` folder itself.'
  },
  {
    id: 'leaked-key',
    title: 'Leaked key',
    theme: 'Secrets',
    blurb: 'Everything works — that is the problem. The storage key is sitting in plain text in the pipeline YAML.',
    symptom:
      'Run it and it all passes: pipeline green, function returns 200. But the secret scan fails: the YAML contains `AccountKey=` and `DefaultEndpointsProtocol=` because the full connection string is hardcoded in `appSettings`. It works because the pasted value is the real key.',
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
      {
        op: 'setSecret',
        name: 'STORAGE_CONNECTION_STRING',
        value:
          'DefaultEndpointsProtocol=http;AccountName=devstoreaccount1;AccountKey=FAKEDEVLOCALKEY000000000000000000000000000000000000000000000000000000000000000==;BlobEndpoint=http://127.0.0.1:4577/devstoreaccount1;QueueEndpoint=http://127.0.0.1:4577/devstoreaccount1-queue;TableEndpoint=http://127.0.0.1:4577/devstoreaccount1-table;'
      }
    ],
    yaml: LEAKY_PIPELINE,
    goal: [
      {
        type: 'secretScan',
        forbidden: ['AccountKey=', 'DefaultEndpointsProtocol='],
        mustContain: ['$(STORAGE_CONNECTION_STRING)'],
        label: 'YAML has no inline key and references $(STORAGE_CONNECTION_STRING)'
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
        label: 'Production returns 200 with "Hello, CI"'
      }
    ],
    hints: [
      'Search the YAML for `AccountKey=`. Anything pasted into `appSettings` is readable by everyone with repo access — and committed keys survive in git history forever.',
      'The secret store already holds this value as `STORAGE_CONNECTION_STRING` (see Resources / Secrets). Reference it, do not copy it.',
      'Replace the whole hardcoded value with `$(STORAGE_CONNECTION_STRING)` on the `AzureWebJobsStorage=` line inside the `appSettings: |` block, then re-run. The setting will show as `***` in the UI — that is redaction, not breakage.'
    ],
    solution: {
      text: [
        'Replace the hardcoded connection string with `AzureWebJobsStorage=$(STORAGE_CONNECTION_STRING)` inside the `appSettings: |` literal block.',
        'Re-run the pipeline: the settings task resolves the secret variable at deploy time and the scan comes back clean.',
        'Confirm `AzureWebJobsStorage` matches the stored secret (shown redacted as `***`) and Smoke returns 200.'
      ],
      yaml: CORRECT_PIPELINE
    },
    explain:
      'A key in YAML is a leaked key: repo readers get storage access, and rotating the credential means editing code and redeploying. Secret variables resolve through the same `$(NAME)` expansion as normal variables, are masked in logs, and let you rotate the value in the secret store alone. The hard part about leaks is that nothing breaks — the scan, not the smoke test, is what catches this one.'
  },
  {
    id: 'false-green',
    title: 'False green',
    theme: 'Smoke testing',
    blurb: 'The pipeline is green and everyone ships it — but nothing ever called the function, and the app is broken.',
    symptom:
      'Run it: Build and Deploy both succeed and the run is green, so it looks releasable. There is no Smoke stage at all. Invoke HelloHttp manually and you get HTTP 500 — the app script root is unset, a fault the pipeline architecture could never surface.',
    icon: 'shield',
    level: 'ops',
    setup: [
      {
        op: 'createApp',
        name: 'hello-lab',
        stack: 'DOTNET-ISOLATED|10.0',
        runtime: 'dotnet-isolated',
        scriptRoot: null,
        settings: { FUNCTIONS_WORKER_RUNTIME: 'dotnet-isolated' }
      }
    ],
    yaml: NO_SMOKE_PIPELINE,
    goal: [
      {
        type: 'pipeline',
        status: 'succeeded',
        stages: ['Build', 'Deploy', 'Smoke'],
        label: 'Pipeline succeeded with stages Build, Deploy, Smoke'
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
    hints: [
      'A green run only proves the stages that exist succeeded. List the stages in the run — Build and Deploy, nothing that calls the function.',
      'Add a Smoke stage (`dependsOn: Deploy`) whose step curls `http://localhost:4577/devstoreaccount1-functions/api/$(appName)/$(functionName)?name=CI`. A non-2xx response fails the step.',
      'Expect the new smoke test to go red at first: the app script root is unset (500). Fix the app — script root `/home/site/wwwroot/HelloHttp` — then re-run until Build, Deploy, and Smoke are all green.'
    ],
    solution: {
      text: [
        'Repair the live app: set its script root to `/home/site/wwwroot/HelloHttp` (the updateApp op in the solution; in the UI, edit the app in Resources).',
        'Add the Smoke stage to the solution YAML: `dependsOn: Deploy`, with a curl step against `HelloHttp?name=CI` (the deploy task in the solution also pins `scriptRoot:`).',
        'Re-run: all three stages should succeed, and the smoke response is 200 with "Hello, CI" — now the green actually means the function answered.'
      ],
      yaml: CORRECT_PIPELINE,
      ops: [
        {
          op: 'updateApp',
          app: 'hello-lab',
          scriptRoot: '/home/site/wwwroot/HelloHttp'
        }
      ]
    },
    explain:
      'Without a smoke stage, nothing ever invokes the deployed function, so host-start faults — here the missing script root, which returns 500 — ship silently behind a green checkmark. A smoke curl turns the whole deploy contract (app, artifact, stack, settings, script root, slot, status) into a gate: when you add it, the pipeline going red is the pipeline finally doing its job. Green should mean "we called it and it answered", not "nothing complained".'
  }
];

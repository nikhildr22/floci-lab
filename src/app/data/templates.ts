import type { LabTemplate } from '../core/models';

/* Correct full pipeline: variables, zip from inside publish/, deploy to
   production with the per-function script root pinned, smoke curl. */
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

/* Staging pipeline: same shape, but Deploy targets the staging slot and
   Smoke calls the staging URL (&slot=staging), leaving production alone. */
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

/* Broken deploy: the zip step has no workingDirectory, so the archive is
   rooted at the repo root and publish/.azurefunctions ends up nested.
   Play with it: fix the zip step, or compare against the greenfield YAML. */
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

/* From scratch: a minimal correct Build stage only, with TODO comments
   guiding the way to a full pipeline. Comments are ignored by the parser. */
const FROM_SCRATCH_PIPELINE = `trigger: main
# Start here: this Build-only pipeline publishes and zips the drop.
# TODO 1: add a variables block with appName: hello-lab
#         and functionName: HelloHttp, referenced as $(appName).
# TODO 2: add a Deploy stage (dependsOn: Build) using AzureFunctionApp@2
#         with appName, package: fn.zip, and
#         scriptRoot: /home/site/wwwroot/HelloHttp.
#         Follow it with AzureAppServiceSettings@1 (appSettings: | block).
# TODO 3: add a Smoke stage (dependsOn: Deploy) that curls
#         http://localhost:4577/devstoreaccount1-functions/api/hello-lab/HelloHttp?name=CI
stages:
  - stage: Build
    displayName: Build & package
    steps:
      - checkout: self
      - script: dotnet publish MyFunctionApp -c Release -o publish
      # workingDirectory matters: zip the CONTENTS of publish/ so that
      # .azurefunctions/ lands at the ZIP root, not nested under publish/.
      - script: zip -qr fn.zip .
        workingDirectory: publish
`;

export const TEMPLATES: LabTemplate[] = [
  {
    id: 'greenfield',
    title: 'Greenfield deploy',
    blurb:
      'No app yet — the lab is empty except for the resource group and storage. Create hello-lab (stack DOTNET-ISOLATED|10.0, script root /home/site/wwwroot/HelloHttp) in Resources, then run the correct full pipeline.',
    icon: 'rocket',
    setup: [],
    yaml: CORRECT_PIPELINE
  },
  {
    id: 'staging-slots',
    title: 'Staging slots',
    blurb:
      'Production already serves v1 and a valid drop is seeded. Run the pipeline to build v2 into the staging slot and smoke-test staging — production stays untouched until you swap.',
    icon: 'swap',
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
    yaml: STAGING_PIPELINE
  },
  {
    id: 'broken-deploy',
    title: 'Broken deploy',
    blurb:
      'Intentionally broken: the zip step archives from the repo root, so .azurefunctions/ ends up nested under publish/ and Deploy rejects the drop. Find the one-line fix and re-run.',
    icon: 'package',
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
    yaml: NESTED_ZIP_PIPELINE
  },
  {
    id: 'from-scratch',
    title: 'Pipeline from scratch',
    blurb:
      'A minimal Build-only starter with comments. Extend it step by step: variables first, then a Deploy stage, then a Smoke stage — until the whole pipeline is green.',
    icon: 'plus',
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
    yaml: FROM_SCRATCH_PIPELINE
  }
];

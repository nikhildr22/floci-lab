using FlociLab.Api;
using Xunit;

namespace FlociLab.Api.Tests;

public class EngineTests
{
    private static LabState FreshWithApp()
    {
        var state = LabEngine.FreshState();
        LabEngine.CreateApp(state, "hello-lab", "DOTNET-ISOLATED|10.0", "dotnet-isolated",
            "/home/site/wwwroot/HelloHttp",
            new Dictionary<string, string> { ["FUNCTIONS_WORKER_RUNTIME"] = "dotnet-isolated" }, null);
        return state;
    }

    private static void SeedGoodArtifact(LabState state) =>
        LabEngine.EnsureArtifact(state, published: true, packaged: true, rootValid: true, null);

    [Fact]
    public void FreshState_HasGroupStorageAndSecret()
    {
        var state = LabEngine.FreshState();
        Assert.Single(state.Groups);
        Assert.Equal("rg-floci-lab", state.Groups[0].Name);
        Assert.Single(state.Storage);
        Assert.Contains("STORAGE_CONNECTION_STRING", state.SecretStore.Keys);
        Assert.Contains("AccountKey=***", state.Secrets[0].Preview);
    }

    [Fact]
    public void CreateApp_AddsSlotsAndFunction()
    {
        var state = FreshWithApp();
        var app = state.Apps[0];
        Assert.Equal(2, app.Slots.Count);
        Assert.Single(app.Functions);
        Assert.Equal("HelloHttp", app.Functions[0].Name);
        Assert.Contains("/api/hello-lab/HelloHttp", app.Functions[0].Endpoint);
        Assert.Throws<LabException>(() =>
            LabEngine.CreateApp(state, "hello-lab", "DOTNET-ISOLATED|10.0", null, null, null, null));
    }

    [Theory]
    [InlineData("DOTNET-ISOLATED|10.0", "net10.0", true)]
    [InlineData("DOTNET-ISOLATED|8.0", "net10.0", false)]
    [InlineData("NODE|20", "net10.0", false)]
    public void StackCompatible_MatchesFramework(string stack, string framework, bool expected) =>
        Assert.Equal(expected, LabEngine.StackCompatible(stack, framework));

    [Fact]
    public void Deploy_RequiresArtifact()
    {
        var state = FreshWithApp();
        var ex = Assert.Throws<LabException>(() => LabEngine.Deploy(state, "hello-lab", "production", "test"));
        Assert.Contains("No build artifact", ex.Message);
    }

    [Fact]
    public void Deploy_FailsWhenNotPackaged()
    {
        var state = FreshWithApp();
        LabEngine.EnsureArtifact(state, published: true, packaged: false, rootValid: true, null);
        var ex = Assert.Throws<LabException>(() => LabEngine.Deploy(state, "hello-lab", "production", "test"));
        Assert.Contains("not packaged", ex.Message);
    }

    [Fact]
    public void Deploy_FailsWhenRootInvalid()
    {
        var state = FreshWithApp();
        LabEngine.EnsureArtifact(state, published: true, packaged: true, rootValid: false, null);
        var ex = Assert.Throws<LabException>(() => LabEngine.Deploy(state, "hello-lab", "production", "test"));
        Assert.Contains("nested", ex.Message);
        Assert.Contains(".azurefunctions", ex.Message);
    }

    [Fact]
    public void DeployAndInvoke_HappyPath()
    {
        var state = FreshWithApp();
        SeedGoodArtifact(state);
        var deployment = LabEngine.Deploy(state, "hello-lab", "production", "test");
        Assert.Equal(1, deployment.Version);
        Assert.True(deployment.Compatible);

        var result = LabEngine.Invoke(state, "hello-lab", "HelloHttp", "World", "production");
        Assert.Equal(200, result.Status);
        Assert.Equal("Hello, World!", result.Body);

        var fallback = LabEngine.Invoke(state, "hello-lab", "HelloHttp", null, null);
        Assert.Equal("Hello, world!", fallback.Body);
    }

    [Fact]
    public void Invoke_503OnStackMismatch()
    {
        var state = LabEngine.FreshState();
        LabEngine.CreateApp(state, "hello-lab", "DOTNET-ISOLATED|8.0", "dotnet-isolated",
            "/home/site/wwwroot/HelloHttp",
            new Dictionary<string, string> { ["FUNCTIONS_WORKER_RUNTIME"] = "dotnet-isolated" }, null);
        SeedGoodArtifact(state);
        LabEngine.Deploy(state, "hello-lab", "production", "test");
        var result = LabEngine.Invoke(state, "hello-lab", "HelloHttp", "CI", null);
        Assert.Equal(503, result.Status);
        Assert.Contains("code 150", result.Body);
    }

    [Fact]
    public void Invoke_500OnMissingScriptRoot()
    {
        var state = LabEngine.FreshState();
        LabEngine.CreateApp(state, "hello-lab", "DOTNET-ISOLATED|10.0", "dotnet-isolated",
            null, new Dictionary<string, string> { ["FUNCTIONS_WORKER_RUNTIME"] = "dotnet-isolated" }, null);
        SeedGoodArtifact(state);
        LabEngine.Deploy(state, "hello-lab", "production", "test");
        var result = LabEngine.Invoke(state, "hello-lab", "HelloHttp", "CI", null);
        Assert.Equal(500, result.Status);
        Assert.Contains("Function host failed to start", result.Body);
    }

    [Fact]
    public void Invoke_500OnMissingWorkerRuntime()
    {
        var state = LabEngine.FreshState();
        LabEngine.CreateApp(state, "hello-lab", "DOTNET-ISOLATED|10.0", "dotnet-isolated",
            "/home/site/wwwroot/HelloHttp", null, null);
        SeedGoodArtifact(state);
        LabEngine.Deploy(state, "hello-lab", "production", "test");
        var result = LabEngine.Invoke(state, "hello-lab", "HelloHttp", "CI", null);
        Assert.Equal(500, result.Status);
        Assert.Contains("FUNCTIONS_WORKER_RUNTIME", result.Body);
    }

    [Fact]
    public void Invoke_404WithoutDeployment()
    {
        var state = FreshWithApp();
        var result = LabEngine.Invoke(state, "hello-lab", "HelloHttp", "CI", null);
        Assert.Equal(404, result.Status);
    }

    [Fact]
    public void Swap_ExchangesDeploymentsAndRecords()
    {
        var state = FreshWithApp();
        SeedGoodArtifact(state);
        LabEngine.Deploy(state, "hello-lab", "production", "test"); // v1
        LabEngine.Deploy(state, "hello-lab", "staging", "test");    // v2

        var record = LabEngine.Swap(state, "hello-lab", "staging", "production");
        Assert.Equal(1, record.FromVersion);
        Assert.Equal(2, record.ToVersion);

        var app = state.Apps[0];
        Assert.Equal(2, app.FindSlot("production")!.Deployment!.Version);
        Assert.Equal(1, app.FindSlot("staging")!.Deployment!.Version);

        // rollback
        var back = LabEngine.Swap(state, "hello-lab", "production", "staging");
        Assert.Equal(2, back.FromVersion);
        Assert.Equal(1, back.ToVersion);
        Assert.Equal(1, app.FindSlot("production")!.Deployment!.Version);
    }

    [Fact]
    public void Redaction_HidesSecretSettingValues()
    {
        var state = FreshWithApp();
        state.SecretStore["STORAGE_CONNECTION_STRING"] = LabEngine.StorageConnectionString;
        var app = state.Apps[0];
        app.Settings["AzureWebJobsStorage"] = LabEngine.StorageConnectionString;

        var dto = LabEngine.CloneRedacted(state);
        Assert.Equal("***", dto.Apps[0].Settings["AzureWebJobsStorage"]);
        Assert.Contains("***", LabEngine.Mask(state, $"conn={LabEngine.StorageConnectionString}"));
    }

    [Fact]
    public void SetupOps_ApplyInOrder()
    {
        var engine = new LabEngine();
        engine.Reset();
        engine.Locked(s =>
        {
            LabEngine.ApplySetup(s, [
                new SetupOp { Op = "createApp", Name = "hello-lab", Stack = "DOTNET-ISOLATED|8.0", ScriptRoot = "/home/site/wwwroot/HelloHttp" },
                new SetupOp { Op = "seedArtifact", Published = true, Packaged = true, RootValid = true },
                new SetupOp { Op = "seedDeployment", App = "hello-lab", Slot = "production", Version = 1, Compatible = false, Source = "seed" },
                new SetupOp { Op = "updateApp", App = "hello-lab", Stack = "DOTNET-ISOLATED|10.0" },
                new SetupOp { Op = "setSetting", App = "hello-lab", Key = "FUNCTIONS_WORKER_RUNTIME", Value = "dotnet-isolated" },
            ]);
            return true;
        });
        var dto = engine.Snapshot();
        var app = Assert.Single(dto.Apps);
        Assert.Equal("DOTNET-ISOLATED|10.0", app.Stack);
        Assert.Equal(1, app.FindSlot("production")!.Deployment!.Version);
        Assert.Equal(200, LabEngine.Invoke(dto, "hello-lab", "HelloHttp", "CI", null).Status);
    }

    [Fact]
    public void Cli_CreateInspectRestart()
    {
        var state = FreshWithApp();
        var (helpLines, helpExit) = CliRunner.Run(state, "help");
        Assert.Equal(0, helpExit);
        Assert.Contains(helpLines, l => l.Contains("floci inspect"));

        var (lines, exit) = CliRunner.Run(state, "floci inspect hello-lab");
        Assert.Equal(0, exit);
        Assert.Contains(lines, l => l.Contains("DOTNET-ISOLATED|10.0"));

        var (missing, missingExit) = CliRunner.Run(state, "floci inspect nope");
        Assert.Equal(1, missingExit);
    }
}

public class PipelineTests
{
    private const string FullPipeline = """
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
        """;

    private static (LabEngine Engine, PipelineRunner Runner) LabWithApp()
    {
        var engine = new LabEngine();
        engine.Reset();
        engine.Locked(s =>
        {
            LabEngine.CreateApp(s, "hello-lab", "DOTNET-ISOLATED|10.0", "dotnet-isolated",
                "/home/site/wwwroot/HelloHttp",
                new Dictionary<string, string> { ["FUNCTIONS_WORKER_RUNTIME"] = "dotnet-isolated" }, null);
            return true;
        });
        return (engine, new PipelineRunner(engine));
    }

    [Fact]
    public void FullPipeline_SucceedsAndDeploys()
    {
        var (engine, runner) = LabWithApp();
        var run = runner.Run(FullPipeline);
        Assert.Equal("succeeded", run.Status);
        Assert.Equal(3, run.Stages.Count);
        Assert.All(run.Stages, s => Assert.Equal("succeeded", s.Status));

        var state = engine.Snapshot();
        var app = Assert.Single(state.Apps);
        Assert.NotNull(app.FindSlot("production")!.Deployment);
        Assert.Equal("***", app.Settings["AzureWebJobsStorage"]); // redacted in DTO

        var checks = CheckEvaluator.Evaluate(
            engine.Locked(s => s),
            [
                new CheckItem { Type = "invoke", App = "hello-lab", Function = "HelloHttp", QueryName = "CI", Status = new StatusValue { Number = 200 }, BodyIncludes = "Hello, CI" },
                new CheckItem { Type = "pipeline", Status = new StatusValue { Text = "succeeded" }, Stages = ["Build", "Deploy", "Smoke"] },
            ], FullPipeline);
        Assert.All(checks, c => Assert.True(c.Passed, c.Detail));
    }

    [Fact]
    public void NestedZip_FailsDeployWithHelpfulMessage()
    {
        var (engine, runner) = LabWithApp();
        var bad = FullPipeline.Replace("workingDirectory: publish", "");
        Assert.DoesNotContain("workingDirectory", bad);
        var run = runner.Run(bad);
        Assert.Equal("failed", run.Status);
        Assert.Contains("ZIP root is wrong", run.Error ?? "");
        Assert.Equal("skipped", run.Stages[2].Status);
    }

    [Fact]
    public void UndefinedVariable_FailsDeploy()
    {
        var (engine, runner) = LabWithApp();
        var noVars = FullPipeline.Replace("variables:\n  appName: hello-lab\n  functionName: HelloHttp\n", "");
        var run = runner.Run(noVars);
        Assert.Equal("failed", run.Status);
        Assert.Contains("appName is empty", run.Error ?? "");
    }

    [Fact]
    public void ParseError_ThrowsWithLine()
    {
        var ex = Assert.Throws<PipelineParseException>(() =>
            PipelineRunner.Parse("stages:\n  - stage: [unclosed\n"));
        Assert.True(ex.Line is > 0, "expected a line number");
    }

    [Fact]
    public void UnknownTask_Fails()
    {
        var (engine, runner) = LabWithApp();
        var yaml = """
            stages:
              - stage: Weird
                steps:
                  - task: MadeUpTask@9
            """;
        var run = runner.Run(yaml);
        Assert.Equal("failed", run.Status);
        Assert.Contains("Unsupported task", run.Error ?? "");
    }

    [Fact]
    public void SecretScan_CatchesLeakedKey()
    {
        var yaml = "AzureWebJobsStorage=DefaultEndpointsProtocol=http;AccountKey=abc==";
        var state = LabEngine.FreshState();
        var results = CheckEvaluator.Evaluate(state,
            [new CheckItem { Type = "secretScan", Forbidden = ["AccountKey=", "DefaultEndpointsProtocol="], MustContain = ["$(STORAGE_CONNECTION_STRING)"] }],
            yaml);
        Assert.False(results[0].Passed);
        Assert.Contains("AccountKey=", results[0].Detail);
    }

    [Fact]
    public void YamlContains_AndNotContains()
    {
        var state = LabEngine.FreshState();
        var yaml = "stages:\n  - stage: Build\n";
        var results = CheckEvaluator.Evaluate(state,
            [
                new CheckItem { Type = "yamlContains", Patterns = ["- stage: Build"] },
                new CheckItem { Type = "yamlContains", Patterns = ["workingDirectory: publish"] },
                new CheckItem { Type = "yamlNotContains", Patterns = ["AccountKey="] },
            ], yaml);
        Assert.True(results[0].Passed);
        Assert.False(results[1].Passed);
        Assert.True(results[2].Passed);
    }

    [Fact]
    public void SettingCheck_WithSecretName()
    {
        var state = LabEngine.FreshState();
        LabEngine.CreateApp(state, "hello-lab", "DOTNET-ISOLATED|10.0", "dotnet-isolated", null, null, null);
        LabEngine.SetSetting(state, "hello-lab", "AzureWebJobsStorage", LabEngine.StorageConnectionString);
        var results = CheckEvaluator.Evaluate(state,
            [new CheckItem { Type = "setting", App = "hello-lab", Key = "AzureWebJobsStorage", SecretName = "STORAGE_CONNECTION_STRING" }],
            "");
        Assert.True(results[0].Passed, results[0].Detail);
    }
}

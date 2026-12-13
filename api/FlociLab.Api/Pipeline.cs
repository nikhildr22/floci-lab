using System.Diagnostics;
using YamlDotNet.Core;
using YamlDotNet.Serialization;

namespace FlociLab.Api;

public sealed class PipelineParseException(string message, int? line) : Exception(message)
{
    public int? Line { get; } = line;
}

public sealed class ParsedStep
{
    public Dictionary<string, object?> Raw { get; set; } = new(StringComparer.OrdinalIgnoreCase);
    public string Name { get; set; } = "";
}

public sealed class ParsedStage
{
    public string Name { get; set; } = "";
    public string DisplayName { get; set; } = "";
    public List<string> DependsOn { get; set; } = [];
    public List<ParsedStep> Steps { get; set; } = [];
}

public sealed class ParsedPipeline
{
    public Dictionary<string, string> Variables { get; set; } = new(StringComparer.OrdinalIgnoreCase);
    public List<ParsedStage> Stages { get; set; } = [];
}

/// <summary>
/// Parses the Azure-Pipelines-shaped YAML subset described in SPEC §2 and
/// executes it against the lab engine. One run holds the engine lock for its
/// whole duration so stages never interleave with other requests.
/// </summary>
public sealed class PipelineRunner(LabEngine engine)
{
    public PipelineRun Run(string yaml)
    {
        var parsed = Parse(yaml);
        return engine.Locked(state => Execute(state, parsed));
    }

    /* -------------------------------------------------------------- parsing */

    public static ParsedPipeline Parse(string yaml)
    {
        if (string.IsNullOrWhiteSpace(yaml))
            throw new PipelineParseException("Pipeline YAML is empty. Add at least one stage with steps.", 1);

        object? rootObj;
        try
        {
            var deserializer = new DeserializerBuilder().Build();
            rootObj = deserializer.Deserialize<object>(yaml);
        }
        catch (YamlException ex)
        {
            int? line = ex.Start.Line > 0 ? (int)ex.Start.Line : null;
            throw new PipelineParseException($"YAML parse error: {ex.Message}", line);
        }

        var root = ToMap(rootObj) ?? throw new PipelineParseException("Pipeline root must be a YAML mapping with a 'stages:' list.", 1);

        var pipeline = new ParsedPipeline();
        if (root.TryGetValue("variables", out var varsObj))
        {
            foreach (var (key, value) in FlattenToMap(varsObj))
                pipeline.Variables[key] = value;
        }

        if (!root.TryGetValue("stages", out var stagesObj) || ToList(stagesObj) is not { Count: > 0 } rawStages)
            throw new PipelineParseException("No stages found. Add a top-level 'stages:' list with at least one stage.", null);

        for (var i = 0; i < rawStages.Count; i++)
        {
            var map = ToMap(rawStages[i])
                ?? throw new PipelineParseException($"Stage #{i + 1} must be a mapping like '- stage: Build'.", i + 1);
            var name = GetString(map, "stage") ?? $"stage{i + 1}";
            var display = GetString(map, "displayName") ?? name;
            var depends = new List<string>();
            if (map.TryGetValue("dependsOn", out var depObj))
            {
                if (depObj is string single && !string.IsNullOrWhiteSpace(single))
                    depends.Add(single.Trim());
                else if (ToList(depObj) is { } depList)
                    foreach (var d in depList)
                        if (ToStr(d) is { } dep && !string.IsNullOrWhiteSpace(dep)) depends.Add(dep.Trim());
            }

            var steps = new List<ParsedStep>();
            void AddSteps(object? stepsObj)
            {
                if (ToList(stepsObj) is not { } list) return;
                foreach (var item in list)
                {
                    if (ToMap(item) is not { } stepMap) continue;
                    steps.Add(new ParsedStep { Raw = stepMap, Name = StepName(stepMap) });
                }
            }

            AddSteps(map.TryGetValue("steps", out var direct) ? direct : null);
            if (map.TryGetValue("jobs", out var jobsObj) && ToList(jobsObj) is { } jobs)
            {
                foreach (var job in jobs)
                {
                    if (ToMap(job) is { } jobMap && jobMap.TryGetValue("steps", out var jobSteps))
                        AddSteps(jobSteps);
                }
            }

            pipeline.Stages.Add(new ParsedStage
            {
                Name = name,
                DisplayName = display,
                DependsOn = depends,
                Steps = steps,
            });
        }

        if (pipeline.Stages.Count == 0)
            throw new PipelineParseException("No stages found. Add a top-level 'stages:' list with at least one stage.", null);

        return pipeline;
    }

    private static string StepName(Dictionary<string, object?> map)
    {
        if (GetString(map, "displayName") is { Length: > 0 } display) return display;
        if (GetString(map, "task") is { } task) return task;
        if (GetString(map, "script") is { } script)
        {
            var first = script.Split('\n', 2)[0].Trim();
            return first.Length > 60 ? first[..60] + "…" : first;
        }
        if (map.ContainsKey("checkout")) return "checkout";
        if (GetString(map, "bash") is { } bash)
        {
            var first = bash.Split('\n', 2)[0].Trim();
            return first.Length > 60 ? first[..60] + "…" : first;
        }
        return "step";
    }

    /* ------------------------------------------------------------ execution */

    private PipelineRun Execute(LabState state, ParsedPipeline pipeline)
    {
        var started = DateTime.UtcNow;
        var run = new PipelineRun
        {
            Id = $"run-{state.NextRunId++}",
            Status = "running",
            StartedAt = LabEngine.Now(),
        };

        var variables = BuildVariables(state, pipeline.Variables);
        var stageStatus = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var failed = false;
        string? firstError = null;

        foreach (var stage in pipeline.Stages)
        {
            var runStage = new RunStage { Name = stage.Name, DisplayName = stage.DisplayName, Status = "skipped" };
            run.Stages.Add(runStage);

            if (failed)
            {
                foreach (var step in stage.Steps)
                    runStage.Steps.Add(SkippedStep(step));
                stageStatus[stage.Name] = "skipped";
                continue;
            }

            var unmet = stage.DependsOn.FirstOrDefault(dep =>
                !stageStatus.TryGetValue(dep, out var s) || !string.Equals(s, "succeeded", StringComparison.OrdinalIgnoreCase));
            if (unmet is not null)
            {
                runStage.Status = "skipped";
                foreach (var step in stage.Steps)
                {
                    var skipped = SkippedStep(step);
                    skipped.Logs.Add($"Skipped: dependsOn '{unmet}' did not succeed.");
                    runStage.Steps.Add(skipped);
                }
                stageStatus[stage.Name] = "skipped";
                failed = true;
                firstError ??= $"Stage '{stage.DisplayName}' skipped: dependency '{unmet}' did not succeed.";
                continue;
            }

            runStage.Status = "running";
            var stageFailed = false;
            var stepCounter = 0;
            foreach (var step in stage.Steps)
            {
                var runStep = new RunStep
                {
                    Id = $"{stage.Name.ToLowerInvariant()}-step-{++stepCounter}",
                    Name = step.Name,
                    Status = "skipped",
                };
                runStage.Steps.Add(runStep);

                if (stageFailed)
                {
                    runStep.Logs.Add("Skipped: a previous step in this stage failed.");
                    continue;
                }

                var sw = Stopwatch.StartNew();
                var (ok, logs, error) = ExecuteStep(state, step, variables);
                sw.Stop();
                runStep.DurationMs = sw.ElapsedMilliseconds;
                runStep.Logs = logs.Select(l => LabEngine.Mask(state, l)).ToList();
                runStep.Status = ok ? "succeeded" : "failed";
                runStep.Error = error is null ? null : LabEngine.Mask(state, error);

                if (!ok)
                {
                    stageFailed = true;
                    failed = true;
                    firstError ??= error ?? $"Step '{step.Name}' failed in stage '{stage.DisplayName}'.";
                }
            }

            runStage.Status = stageFailed ? "failed" : "succeeded";
            stageStatus[stage.Name] = runStage.Status;
        }

        var finished = DateTime.UtcNow;
        run.Status = failed ? "failed" : "succeeded";
        run.FinishedAt = LabEngine.Now();
        run.DurationMs = (long)(finished - started).TotalMilliseconds;
        run.Error = failed ? firstError : null;
        run.Summary = failed
            ? $"Pipeline failed: {firstError}"
            : "All stages succeeded.";

        state.LastRun = run;
        state.Version++;
        LabEngine.Log(state, failed ? "error" : "success",
            $"Pipeline {run.Id} {(failed ? "failed" : "succeeded")} ({run.DurationMs} ms): {run.Summary}");
        return run;
    }

    private static RunStep SkippedStep(ParsedStep step) => new()
    {
        Id = "",
        Name = step.Name,
        Status = "skipped",
        Logs = ["Skipped."],
        DurationMs = 0,
    };

    private static Dictionary<string, string> BuildVariables(LabState state, Dictionary<string, string> yamlVars)
    {
        var vars = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var (k, v) in yamlVars) vars[k] = v;
        vars.TryAdd("account", state.Account);
        vars.TryAdd("endpoint", state.Endpoint);
        foreach (var (k, v) in state.SecretStore) vars[k] = v;
        return vars;
    }

    /* ---------------------------------------------------------------- steps */

    private (bool Ok, List<string> Logs, string? Error) ExecuteStep(
        LabState state, ParsedStep step, Dictionary<string, string> variables)
    {
        var map = step.Raw;
        var logs = new List<string>();

        try
        {
            if (map.ContainsKey("checkout"))
            {
                logs.Add("Checking out sources (self)…");
                logs.Add("Syncing repository to the agent workspace.");
                return (true, logs, null);
            }

            if (GetString(map, "script") is { } script)
                return RunScript(state, script, GetString(map, "workingDirectory"), variables, logs);

            if (GetString(map, "bash") is { } bash)
                return RunScript(state, bash, GetString(map, "workingDirectory"), variables, logs);

            if (GetString(map, "task") is { } task)
                return RunTask(state, task, map, variables, logs);

            var keys = string.Join(", ", map.Keys);
            logs.Add($"Unsupported step shape (keys: {keys}).");
            if (map.ContainsKey("workingDirectory") && !map.ContainsKey("script") && !map.ContainsKey("bash") && !map.ContainsKey("task"))
            {
                const string hint = "That step only sets 'workingDirectory' — it looks like a property of the previous step that got its own '-'. Remove the dash and align it under the step it belongs to";
                logs.Add(hint + ":");
                logs.Add("- script: zip -qr fn.zip .");
                logs.Add("  workingDirectory: publish");
                return (false, logs, hint + " (e.g. under '- script: zip ...', indented to align with 'script').");
            }
            return (false, logs, "Unsupported step: expected 'script', 'task', or 'checkout'.");
        }
        catch (LabException ex)
        {
            logs.Add(ex.Message);
            return (false, logs, ex.Message);
        }
    }

    private (bool Ok, List<string> Logs, string? Error) RunScript(
        LabState state, string script, string? workingDirectory,
        Dictionary<string, string> variables, List<string> logs)
    {
        foreach (var rawLine in script.Split('\n'))
        {
            var line = ShellUtil.Expand(rawLine.Trim(), variables);
            if (line.Length == 0 || line.StartsWith('#')) continue;
            logs.Add($"$ {line}");

            var tokens = ShellUtil.Tokenize(line);
            var joined = string.Join(" ", tokens);
            var head = joined.TrimStart();

            if (head.StartsWith("dotnet publish", StringComparison.OrdinalIgnoreCase))
            {
                var artifact = LabEngine.EnsureArtifact(state, published: true, packaged: false, rootValid: true, null);
                logs.Add($"MSBuild: {state.Repo.ProjectDir} ({state.Repo.Framework}) -> publish/");
                logs.Add($"Published {artifact.Files.Count} files to publish/, including .azurefunctions/functions.metadata.");
                state.Version++;
                continue;
            }

            if (head.StartsWith("zip", StringComparison.OrdinalIgnoreCase))
            {
                var dir = workingDirectory?.Trim() ?? "";
                var insidePublish = dir.Equals("publish", StringComparison.OrdinalIgnoreCase) ||
                                    dir.EndsWith("/publish", StringComparison.OrdinalIgnoreCase);
                if (state.Artifact is null)
                {
                    var message = "zip: no publish output found. Run 'dotnet publish ... -o publish' first.";
                    logs.Add(message);
                    return (false, logs, message);
                }
                var artifact = LabEngine.EnsureArtifact(state,
                    published: state.Artifact.Published,
                    packaged: true,
                    rootValid: insidePublish,
                    insidePublish ? null : LabEngine.PublishFiles.Select(f => "publish/" + f).ToList());
                if (insidePublish)
                {
                    logs.Add("Zipped the contents of publish/. Archive root contains .azurefunctions/ ✓");
                }
                else
                {
                    logs.Add("Zipped from the repo root. WARNING: .azurefunctions/ is nested under publish/ — the host will not find function metadata at the archive root.");
                }
                logs.Add($"Packaged {artifact.Id} ({artifact.Files.Count} entries).");
                state.Version++;
                continue;
            }

            if (head.StartsWith("curl", StringComparison.OrdinalIgnoreCase))
            {
                var url = ShellUtil.Url(tokens);
                if (url is null)
                {
                    logs.Add("curl: no URL found in the command.");
                    return (false, logs, "curl step needs a URL, e.g. curl \"http://localhost:4577/...\"");
                }
                if (!ShellUtil.TryParseFunctionUrl(url, out var app, out var fn, out var name, out var slot))
                {
                    logs.Add($"curl: could not parse a function URL from '{url}'.");
                    return (false, logs, "Unparseable function URL in curl step.");
                }
                var result = LabEngine.Invoke(state, app, fn, name, slot);
                logs.Add($"HTTP {result.Status} {(string.Equals(slot, "staging", StringComparison.OrdinalIgnoreCase) ? "(staging)" : "")} {result.Body}");
                if (result.Status is < 200 or >= 300)
                    return (false, logs, $"Smoke test failed: HTTP {result.Status} — {result.Error}");
                continue;
            }

            if (head.StartsWith("az functionapp config appsettings set", StringComparison.OrdinalIgnoreCase))
            {
                var appName = ShellUtil.Flag(tokens, "--name")
                    ?? throw new LabException("az: --name is required.");
                var settingsText = ShellUtil.Flag(tokens, "--settings")
                    ?? throw new LabException("az: --settings \"KEY=VALUE\" is required.");
                foreach (var (k, v) in ShellUtil.ParseSettings(settingsText))
                {
                    LabEngine.SetSetting(state, appName, k, v);
                    logs.Add($"Set {k} on '{appName}'.");
                }
                continue;
            }

            if (head.StartsWith("az functionapp deployment slot swap", StringComparison.OrdinalIgnoreCase))
            {
                var appName = ShellUtil.Flag(tokens, "--name")
                    ?? throw new LabException("az: --name is required.");
                var slot = ShellUtil.Flag(tokens, "--slot") ?? "staging";
                var target = ShellUtil.Flag(tokens, "--target-slot") ?? "production";
                var record = LabEngine.Swap(state, appName, slot, target);
                logs.Add($"Swapped '{record.App}': {record.Source} → {record.Target} (v{record.FromVersion} → v{record.ToVersion}).");
                continue;
            }

            if (head.StartsWith("dotnet test", StringComparison.OrdinalIgnoreCase))
            {
                logs.Add("Passed! - Failed: 0, Passed: 42, Skipped: 0 (simulated)");
                continue;
            }

            if (head.StartsWith("echo", StringComparison.OrdinalIgnoreCase))
            {
                logs.Add(head.Length > 4 ? head[4..].Trim() : "");
                continue;
            }

            if (head.StartsWith("floci ", StringComparison.OrdinalIgnoreCase))
            {
                var (cliLogs, exit) = CliRunner.Run(state, line);
                logs.AddRange(cliLogs);
                if (exit != 0)
                    return (false, logs, $"floci command failed (exit {exit}): {line}");
                continue;
            }

            logs.Add("(simulated: no effect in the lab)");
        }

        return (true, logs, null);
    }

    private (bool Ok, List<string> Logs, string? Error) RunTask(
        LabState state, string taskType, Dictionary<string, object?> step,
        Dictionary<string, string> variables, List<string> logs)
    {
        var inputs = FlattenInputs(step.TryGetValue("inputs", out var raw) ? raw : null, variables);
        string Input(string name) => inputs.TryGetValue(name, out var v) ? v : "";

        var taskName = taskType.Split('@')[0];
        switch (taskName)
        {
            case "AzureFunctionApp":
            {
                var appName = Input("appName");
                var slot = string.IsNullOrWhiteSpace(Input("slot")) ? "production" : Input("slot");
                var package = Input("package");
                logs.Add($"Deploying {(string.IsNullOrWhiteSpace(package) ? "the artifact" : $"'{package}'")} to '{appName}' slot '{slot}'…");

                var scriptRoot = Input("scriptRoot");
                if (!string.IsNullOrWhiteSpace(scriptRoot) && LabEngine.FindApp(state, appName) is { } app)
                {
                    app.ScriptRoot = scriptRoot.Trim();
                    logs.Add($"Set app script root to '{app.ScriptRoot}'.");
                }

                var deployment = LabEngine.Deploy(state, appName, slot, "pipeline");
                logs.Add($"Deployed v{deployment.Version} ({deployment.ArtifactId}) to slot '{slot}'.");
                if (!deployment.Compatible)
                    logs.Add($"Warning: stack of '{appName}' does not match {state.Repo.Framework}; requests will return 503 (exit code 150).");
                return (true, logs, null);
            }

            case "AzureAppServiceSettings":
            {
                var appName = Input("appName");
                var app = LabEngine.FindApp(state, appName)
                    ?? throw new LabException($"App '{appName}' was not found for settings.");
                var settingsText = Input("appSettings");
                var settings = ParseAppSettings(settingsText);
                foreach (var (k, v) in settings)
                {
                    app.Settings[k] = v;
                    logs.Add($"Set {k}");
                }
                state.Version++;
                LabEngine.Log(state, "info", $"Applied {settings.Count} app settings to '{app.Name}'.");
                return (true, logs, null);
            }

            case "AzureAppServiceManage":
            {
                var action = Input("action");
                var appName = Input("appName");
                if (action.Contains("Swap", StringComparison.OrdinalIgnoreCase))
                {
                    var source = string.IsNullOrWhiteSpace(Input("sourceSlot")) ? "staging" : Input("sourceSlot");
                    var target = string.IsNullOrWhiteSpace(Input("targetSlot")) ? "production" : Input("targetSlot");
                    var record = LabEngine.Swap(state, appName, source, target);
                    logs.Add($"Swapped '{record.App}': {record.Source} → {record.Target} (v{record.FromVersion} → v{record.ToVersion}).");
                }
                else if (action.Contains("Stop", StringComparison.OrdinalIgnoreCase))
                {
                    LabEngine.UpdateApp(state, appName, null, null, "stopped");
                    logs.Add($"Stopped '{appName}'.");
                }
                else if (action.Contains("Start", StringComparison.OrdinalIgnoreCase))
                {
                    LabEngine.UpdateApp(state, appName, null, null, "running");
                    logs.Add($"Started '{appName}'.");
                }
                else
                {
                    logs.Add($"Action '{action}' simulated (no effect).");
                }
                return (true, logs, null);
            }

            case "AzureCLI":
            {
                var inline = Input("inlineScript");
                if (string.IsNullOrWhiteSpace(inline))
                {
                    logs.Add("AzureCLI@2: inlineScript is empty; nothing to run.");
                    return (true, logs, null);
                }
                foreach (var rawLine in inline.Split('\n'))
                {
                    var command = rawLine.Trim();
                    if (command.Length == 0 || command.StartsWith('#')) continue;
                    logs.Add($"$ {command}");
                    var (cliLogs, exit) = CliRunner.Run(state, command);
                    logs.AddRange(cliLogs);
                    if (exit != 0)
                        return (false, logs, $"AzureCLI step failed (exit {exit}): {command}");
                }
                return (true, logs, null);
            }

            case "UseDotNet":
                logs.Add("Using .NET SDK (simulated).");
                return (true, logs, null);
            case "NodeTool":
                logs.Add("Using Node.js (simulated).");
                return (true, logs, null);
            case "PublishPipelineArtifact":
            case "PublishBuildArtifacts":
                logs.Add("Published pipeline artifact (simulated).");
                return (true, logs, null);
            case "DownloadPipelineArtifact":
                logs.Add("Downloaded pipeline artifact (simulated).");
                return (true, logs, null);
            default:
            {
                var message = $"Unsupported task '{taskType}'. The lab supports: AzureFunctionApp@2, AzureAppServiceSettings@1, AzureAppServiceManage@0, AzureCLI@2, UseDotNet@2, PublishPipelineArtifact@1.";
                logs.Add(message);
                return (false, logs, message);
            }
        }
    }

    private static Dictionary<string, string> ParseAppSettings(string text)
    {
        var result = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var trimmed = text.Trim();
        if (trimmed.StartsWith('{'))
        {
            try
            {
                var map = System.Text.Json.JsonSerializer.Deserialize<Dictionary<string, string>>(trimmed);
                if (map is not null)
                    foreach (var (k, v) in map) result[k] = v;
                return result;
            }
            catch (System.Text.Json.JsonException)
            {
                // fall through to line parsing
            }
        }
        foreach (var line in text.Split('\n'))
        {
            var entry = line.Trim();
            if (entry.Length == 0 || entry.StartsWith('#')) continue;
            var idx = entry.IndexOf('=');
            if (idx > 0)
                result[entry[..idx].Trim()] = entry[(idx + 1)..].Trim();
        }
        return result;
    }

    /* ------------------------------------------------------- YAML flattening */

    private static Dictionary<string, string> FlattenInputs(object? inputsObj, Dictionary<string, string> variables)
    {
        var result = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        if (ToMap(inputsObj) is not { } map) return result;
        foreach (var (k, v) in map)
        {
            var text = v switch
            {
                null => "",
                string s => s,
                _ => v.ToString() ?? "",
            };
            result[k] = ShellUtil.Expand(text, variables);
        }
        return result;
    }

    private static Dictionary<string, string> FlattenToMap(object? varsObj)
    {
        var result = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        if (ToMap(varsObj) is { } map)
        {
            foreach (var (k, v) in map) result[k] = ToStr(v) ?? "";
            return result;
        }
        if (ToList(varsObj) is { } list)
        {
            foreach (var item in list)
            {
                if (ToMap(item) is { } entry &&
                    GetString(entry, "name") is { } name)
                {
                    result[name] = GetString(entry, "value") ?? "";
                }
            }
        }
        return result;
    }

    /* ------------------------------------------------------------ YAML utils */

    private static Dictionary<string, object?>? ToMap(object? value)
    {
        switch (value)
        {
            case null:
                return null;
            case Dictionary<object, object?> any:
            {
                var result = new Dictionary<string, object?>(StringComparer.OrdinalIgnoreCase);
                foreach (var (k, v) in any)
                    result[k.ToString() ?? ""] = v;
                return result;
            }
            case Dictionary<string, object?> typed:
                return new Dictionary<string, object?>(typed, StringComparer.OrdinalIgnoreCase);
            case System.Collections.IDictionary dict:
            {
                var result = new Dictionary<string, object?>(StringComparer.OrdinalIgnoreCase);
                foreach (System.Collections.DictionaryEntry entry in dict)
                    result[entry.Key?.ToString() ?? ""] = entry.Value;
                return result;
            }
            default:
                return null;
        }
    }

    private static List<object?>? ToList(object? value)
    {
        return value switch
        {
            null => null,
            List<object?> list => list,
            System.Collections.IList sequence => sequence.Cast<object?>().ToList(),
            _ => null,
        };
    }

    private static string? ToStr(object? value) => value switch
    {
        null => null,
        string s => s,
        bool b => b.ToString().ToLowerInvariant(),
        _ => value.ToString(),
    };

    private static string? GetString(Dictionary<string, object?> map, string key) =>
        map.TryGetValue(key, out var v) ? ToStr(v) : null;
}

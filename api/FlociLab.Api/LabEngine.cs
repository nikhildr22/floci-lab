namespace FlociLab.Api;

public class LabException(string message) : Exception(message)
{
}

/// <summary>Maps to HTTP 404 at the API boundary (missing app/resource/function).</summary>
public sealed class NotFoundException(string message) : LabException(message)
{
}

/// <summary>Maps to HTTP 403 at the API boundary (Key Vault access denied).</summary>
public sealed class ForbiddenException(string message) : LabException(message)
{
}

/// <summary>Maps to HTTP 409 at the API boundary (Cosmos/Table duplicate create).</summary>
public sealed class ConflictException(string message) : LabException(message)
{
}

/// <summary>Maps to HTTP 412 at the API boundary (stale If-Match etag).</summary>
public sealed class PreconditionException(string message) : LabException(message)
{
}

/// <summary>
/// The simulated Floci lab. Single in-memory state, thread-safe via one gate.
/// All public methods lock internally; the pipeline runner calls them in
/// sequence (single-user lab, so interleaving with other requests is fine).
/// </summary>
public sealed class LabEngine
{
    private readonly object _gate = new();
    private LabState _state = FreshState();

    public object Gate => _gate;

    public const string Account = "devstoreaccount1";
    public const string Endpoint = "http://localhost:4577";

    public static readonly string[] PublishFiles =
    [
        ".azurefunctions/functions.metadata",
        "MyFunctionApp.dll",
        "MyFunctionApp.runtimeconfig.json",
        "host.json",
    ];

    public const string StorageConnectionString =
        "DefaultEndpointsProtocol=http;AccountName=devstoreaccount1;" +
        "AccountKey=FAKEDEVLOCALKEY000000000000000000000000000000000000000000000000000000000000000==;" +
        "BlobEndpoint=http://127.0.0.1:4577/devstoreaccount1;" +
        "QueueEndpoint=http://127.0.0.1:4577/devstoreaccount1-queue;" +
        "TableEndpoint=http://127.0.0.1:4577/devstoreaccount1-table;";

    /* ------------------------------------------------------------ lifecycle */

    public static LabState FreshState()
    {
        var state = new LabState
        {
            Account = Account,
            Endpoint = Endpoint,
            Region = "westus",
            Groups = [new ResourceGroup { Name = "rg-floci-lab", Location = "westus" }],
            Storage =
            [
                new StorageAccount { Name = Account, Kind = "StorageV2", Services = ["blob", "queue", "table"] },
            ],
            Repo = new RepoInfo(),
            Version = 1,
            Containers = [],
            ServiceBus = new ServiceBusInfo { Namespace = "sb-floci-lab", Queues = [], Topics = [] },
            EventHubs = new EventHubsInfo { Namespace = "eh-floci-lab", Hubs = [] },
            KeyVaults = [],
            Cosmos = new CosmosInfo { Account = "cosmos-floci-lab", Databases = [] },
            Tables = [],
            Sql = new SqlInfo { Server = "sql-floci-lab", Databases = [] },
            Caches = [new RedisCache { Name = "redis-floci-lab", Keys = [] }],
        };
        state.SecretStore["STORAGE_CONNECTION_STRING"] = StorageConnectionString;
        AddSecretPreview(state, "STORAGE_CONNECTION_STRING", StorageConnectionString);
        return state;
    }

    public LabState Snapshot()
    {
        lock (_gate)
        {
            return CloneRedacted(_state);
        }
    }

    /// <summary>Access the live state. Caller must hold <see cref="Gate"/> via <see cref="Locked{T}"/>.</summary>
    public T Locked<T>(Func<LabState, T> body)
    {
        lock (_gate)
        {
            return body(_state);
        }
    }

    public void Reset()
    {
        lock (_gate)
        {
            _state = FreshState();
            Log(_state, "info", "Lab reset. Fresh Floci environment (rg-floci-lab).");
        }
    }

    /* -------------------------------------------------------------- helpers */

    public static string Now() => DateTime.UtcNow.ToString("o");

    public static void Log(LabState state, string level, string text)
    {
        state.Activity.Add(new ActivityItem { At = Now(), Level = level, Text = Mask(state, text) });
        if (state.Activity.Count > 80)
            state.Activity.RemoveRange(0, state.Activity.Count - 80);
    }

    public static string Mask(LabState state, string? text)
    {
        if (string.IsNullOrEmpty(text)) return text ?? "";
        var result = text;
        /* Mask both the lab secret store and every Key Vault secret value. */
        var values = state.SecretStore.Values
            .Concat(state.KeyVaults.SelectMany(v => v.Secrets).Select(s => s.Value))
            .Where(v => !string.IsNullOrEmpty(v))
            .Distinct(StringComparer.Ordinal)
            .OrderByDescending(v => v.Length);
        foreach (var secret in values)
        {
            if (result.Contains(secret, StringComparison.Ordinal))
                result = result.Replace(secret, "***", StringComparison.Ordinal);
        }
        return result;
    }

    public static string Preview(string value)
    {
        var parts = value.Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        var masked = parts.Select(p =>
        {
            var idx = p.IndexOf('=');
            if (idx <= 0) return p;
            var key = p[..idx];
            return key.Contains("Key", StringComparison.OrdinalIgnoreCase) ||
                   key.Contains("Secret", StringComparison.OrdinalIgnoreCase)
                ? $"{key}=***"
                : p;
        });
        return string.Join(";", masked) + ";";
    }

    private static void AddSecretPreview(LabState state, string name, string value)
    {
        var existing = state.Secrets.FirstOrDefault(s => string.Equals(s.Name, name, StringComparison.OrdinalIgnoreCase));
        if (existing is null)
            state.Secrets.Add(new SecretInfo { Name = name, Preview = Preview(value) });
        else
            existing.Preview = Preview(value);
    }

    public static string InferRuntime(string stack)
    {
        var upper = stack.ToUpperInvariant();
        if (upper.Contains("NODE")) return "node";
        if (upper.Contains("PYTHON")) return "python";
        return "dotnet-isolated";
    }

    /// <summary>DOTNET-ISOLATED|10.0 pairs with net10.0. NODE/PYTHON never match the .NET repo.</summary>
    public static bool StackCompatible(string stack, string framework)
    {
        var stackVersion = stack.Split('|', 2).LastOrDefault()?.Trim();
        var frameworkVersion = framework.Replace("net", "", StringComparison.OrdinalIgnoreCase).Trim();
        if (string.IsNullOrEmpty(stackVersion) || string.IsNullOrEmpty(frameworkVersion)) return false;
        return string.Equals(stackVersion, frameworkVersion, StringComparison.Ordinal);
    }

    public static AppResource? FindApp(LabState state, string? name) =>
        string.IsNullOrWhiteSpace(name)
            ? null
            : state.Apps.FirstOrDefault(a => string.Equals(a.Name, name.Trim(), StringComparison.OrdinalIgnoreCase));

    public static string ExpectedScriptRoot(LabState state) => $"/home/site/wwwroot/{state.Repo.FunctionName}";

    private static string FunctionEndpoint(LabState state, string app) =>
        $"/{state.Account}-functions/api/{app}/{state.Repo.FunctionName}";

    /* ----------------------------------------------------------------- apps */

    /// <summary>Canonicalizes known hosting-plan names; unknown values pass through trimmed.</summary>
    public static string NormalizePlan(string? plan)
    {
        if (string.IsNullOrWhiteSpace(plan)) return "Consumption";
        var trimmed = plan.Trim();
        foreach (var known in new[] { "Consumption", "Premium", "Dedicated" })
            if (string.Equals(trimmed, known, StringComparison.OrdinalIgnoreCase))
                return known;
        return trimmed;
    }

    public static string NormalizeTrigger(string? trigger)
    {
        if (string.IsNullOrWhiteSpace(trigger)) return "http";
        var value = trigger.Trim().ToLowerInvariant();
        return value switch
        {
            "http" or "timer" or "queue" or "blob" => value,
            _ => throw new LabException($"Invalid trigger '{trigger}'. Use http, timer, queue, or blob."),
        };
    }

    public static AppResource CreateApp(LabState state, string name, string stack, string? runtime,
        string? scriptRoot, Dictionary<string, string>? settings, string? status, string? plan = null)
    {
        name = (name ?? "").Trim();
        stack = (stack ?? "").Trim();
        if (string.IsNullOrWhiteSpace(name))
            throw new LabException("App name is required (e.g. hello-lab).");
        if (string.IsNullOrWhiteSpace(stack))
            throw new LabException("Stack is required (e.g. DOTNET-ISOLATED|10.0).");
        if (FindApp(state, name) is not null)
            throw new LabException($"App '{name}' already exists. Pick a different name or reset the lab.");

        var app = new AppResource
        {
            Name = name,
            Stack = stack,
            Plan = NormalizePlan(plan),
            Runtime = string.IsNullOrWhiteSpace(runtime) ? InferRuntime(stack) : runtime.Trim(),
            ScriptRoot = string.IsNullOrWhiteSpace(scriptRoot) ? null : scriptRoot.Trim(),
            Status = string.Equals(status, "stopped", StringComparison.OrdinalIgnoreCase) ? "stopped" : "running",
            Slots =
            [
                new Slot { Name = "production" },
                new Slot { Name = "staging" },
            ],
            Functions =
            [
                new FunctionRef
                {
                    Name = state.Repo.FunctionName,
                    Methods = ["GET", "POST"],
                    Endpoint = FunctionEndpoint(state, name),
                    Trigger = "http",
                    Invocations = 0,
                },
            ],
        };
        if (settings is not null)
        {
            foreach (var (k, v) in settings)
                app.Settings[k] = v ?? "";
        }

        state.Apps.Add(app);
        state.Version++;
        Log(state, "success", $"Created function app '{name}' ({app.Stack}, runtime {app.Runtime}).");
        return app;
    }

    public static void UpdateApp(LabState state, string name, string? stack, string? scriptRoot, string? status, string? plan = null)
    {
        var app = FindApp(state, name) ?? throw new LabException($"App '{name}' was not found.");
        if (!string.IsNullOrWhiteSpace(plan))
            app.Plan = NormalizePlan(plan);
        if (!string.IsNullOrWhiteSpace(stack))
        {
            app.Stack = stack.Trim();
            app.Runtime = InferRuntime(stack);
        }
        if (scriptRoot is not null)
            app.ScriptRoot = string.IsNullOrWhiteSpace(scriptRoot) ? null : scriptRoot.Trim();
        if (!string.IsNullOrWhiteSpace(status))
            app.Status = string.Equals(status, "stopped", StringComparison.OrdinalIgnoreCase) ? "stopped" : "running";
        state.Version++;
        Log(state, "info", $"Updated app '{app.Name}' (stack {app.Stack}, script root {app.ScriptRoot ?? "(unset)"}, status {app.Status}).");
    }

    public static void SetSetting(LabState state, string appName, string key, string value)
    {
        var app = FindApp(state, appName) ?? throw new LabException($"App '{appName}' was not found.");
        key = (key ?? "").Trim();
        if (string.IsNullOrWhiteSpace(key))
            throw new LabException("Setting key is required.");
        app.Settings[key] = value ?? "";
        state.Version++;
        Log(state, "info", $"Set {key} on '{app.Name}' = {Mask(state, value?.Length > 60 ? value[..60] + "…" : value ?? "")}");
    }

    public static void RemoveSetting(LabState state, string appName, string key)
    {
        var app = FindApp(state, appName) ?? throw new LabException($"App '{appName}' was not found.");
        app.Settings.Remove(key);
        state.Version++;
        Log(state, "info", $"Removed setting {key} from '{app.Name}'.");
    }

    public static void SetPlan(LabState state, string appName, string? plan)
    {
        var app = FindApp(state, appName) ?? throw new NotFoundException($"App '{appName}' was not found.");
        if (string.IsNullOrWhiteSpace(plan))
            throw new LabException("Plan is required (Consumption, Premium, or Dedicated).");
        app.Plan = NormalizePlan(plan);
        state.Version++;
        Log(state, "info", $"Set plan of '{app.Name}' to {app.Plan}.");
    }

    /// <summary>Assigns the deterministic system-assigned identity principal id.</summary>
    public static string AssignIdentity(LabState state, string appName)
    {
        var app = FindApp(state, appName) ?? throw new NotFoundException($"App '{appName}' was not found.");
        app.IdentityPrincipalId = $"principal-{app.Name}";
        state.Version++;
        Log(state, "success", $"Assigned managed identity to '{app.Name}' (principal {app.IdentityPrincipalId}).");
        return app.IdentityPrincipalId;
    }

    /// <summary>Registers an extra function on an app. Duplicate names are rejected.</summary>
    public static FunctionRef AddFunction(LabState state, string? appName, string? name,
        IReadOnlyList<string>? methods, string? trigger)
    {
        var app = FindApp(state, appName)
            ?? throw new NotFoundException($"App '{(appName ?? "").Trim()}' was not found.");
        name = (name ?? "").Trim();
        if (string.IsNullOrWhiteSpace(name))
            throw new LabException("Function name is required (e.g. floci function add hello-lab Timer1 --trigger timer).");
        if (app.Functions.Any(f => string.Equals(f.Name, name, StringComparison.OrdinalIgnoreCase)))
            throw new LabException($"Function '{name}' is already registered on '{app.Name}'.");
        var kind = NormalizeTrigger(trigger);
        var fnMethods = methods is { Count: > 0 }
            ? methods.Select(m => (m ?? "").Trim()).Where(m => m.Length > 0).Select(m => m.ToUpperInvariant()).ToList()
            : kind == "http" ? ["GET", "POST"] : [];
        var function = new FunctionRef
        {
            Name = name,
            Methods = fnMethods,
            Endpoint = $"/{state.Account}-functions/api/{app.Name}/{name}",
            Trigger = kind,
            Invocations = 0,
        };
        app.Functions.Add(function);
        state.Version++;
        Log(state, "success", $"Added {kind}-triggered function '{name}' to '{app.Name}' ({function.Endpoint}).");
        return function;
    }

    /* ------------------------------------------------------------- artifact */

    public static Artifact EnsureArtifact(LabState state, bool published, bool packaged, bool rootValid, List<string>? files)
    {
        state.Artifact ??= new Artifact { Id = $"drop-{state.NextArtifactId++}" };
        var artifact = state.Artifact;
        artifact.Published = published;
        artifact.Packaged = packaged;
        artifact.RootValid = rootValid;
        artifact.Files = files is { Count: > 0 }
            ? files
            : rootValid
                ? [.. PublishFiles]
                : PublishFiles.Select(f => "publish/" + f).ToList();
        return artifact;
    }

    /* -------------------------------------------------------------- deploy */

    /// <summary>Validates the artifact, then records a deployment. Stack mismatch still deploys.</summary>
    public static Deployment Deploy(LabState state, string appName, string slot, string source)
    {
        if (string.IsNullOrWhiteSpace(appName))
            throw new LabException("appName is empty. Define it in the pipeline variables block (e.g. appName: hello-lab).");
        var app = FindApp(state, appName) ?? throw new LabException($"App '{appName.Trim()}' was not found. Create it first (Resources tab or az functionapp create).");

        slot = string.IsNullOrWhiteSpace(slot) ? "production" : slot.Trim();
        var target = app.FindSlot(slot) ?? throw new LabException($"App '{app.Name}' has no slot '{slot}'. Slots: production, staging.");

        var artifact = state.Artifact ?? throw new LabException("No build artifact. Run 'dotnet publish' and zip the publish output first (Build stage).");
        if (!artifact.Published)
            throw new LabException("Artifact was not published. Run the Build stage: dotnet publish ... -o publish.");
        if (!artifact.Packaged)
            throw new LabException("Artifact was not packaged. Zip the publish output (cd publish && zip -qr fn.zip .).");
        if (!artifact.RootValid)
            throw new LabException("ZIP root is wrong: '.azurefunctions/' is nested under 'publish/'. Zip from inside publish (workingDirectory: publish) so .azurefunctions/ sits at the archive root.");

        var deployment = new Deployment
        {
            Version = state.NextDeploymentVersion++,
            ArtifactId = artifact.Id,
            Compatible = StackCompatible(app.Stack, state.Repo.Framework),
            HasMetadata = true,
            Source = source,
            DeployedAt = Now(),
            Slot = slot,
        };
        target.Deployment = deployment;
        state.Version++;
        Log(state, "success", $"Deployed {artifact.Id} (v{deployment.Version}) to '{app.Name}' slot '{slot}'" +
            (deployment.Compatible ? "." : $" — warning: stack {app.Stack} does not match {state.Repo.Framework}; invocation will return 503."));
        return deployment;
    }

    public static SwapRecord Swap(LabState state, string appName, string source, string target)
    {
        var app = FindApp(state, appName) ?? throw new LabException($"App '{appName}' was not found.");
        var sourceSlot = app.FindSlot(source) ?? throw new LabException($"App '{app.Name}' has no slot '{source}'.");
        var targetSlot = app.FindSlot(target) ?? throw new LabException($"App '{app.Name}' has no slot '{target}'.");

        // fromVersion/toVersion describe production's transition:
        // production held fromVersion before the swap and toVersion after it.
        var productionSlot = app.FindSlot("production")!;
        var fromVersion = productionSlot.Deployment?.Version;

        (sourceSlot.Deployment, targetSlot.Deployment) = (targetSlot.Deployment, sourceSlot.Deployment);
        if (sourceSlot.Deployment is not null) sourceSlot.Deployment.Slot = sourceSlot.Name;
        if (targetSlot.Deployment is not null) targetSlot.Deployment.Slot = targetSlot.Name;

        var toVersion = productionSlot.Deployment?.Version;

        var record = new SwapRecord
        {
            App = app.Name,
            Source = sourceSlot.Name,
            Target = targetSlot.Name,
            FromVersion = fromVersion,
            ToVersion = toVersion,
            At = Now(),
        };
        state.LastSwap = record;
        state.Version++;
        Log(state, "success", $"Swapped '{app.Name}': {sourceSlot.Name} → {targetSlot.Name} (v{fromVersion?.ToString() ?? "∅"} → v{toVersion?.ToString() ?? "∅"}).");
        return record;
    }

    /* -------------------------------------------------------------- invoke */

    /// <summary>Simulates GET /{account}-functions/api/{app}/{function}?name=…&amp;slot=…</summary>
    public static InvokeResult Invoke(LabState state, string appName, string functionName, string? name, string? slot)
    {
        InvokeResult Fail(int status, string message) => new()
        {
            Status = status,
            Body = message,
            Headers = new() { ["content-type"] = "text/plain" },
            Error = message,
        };

        var app = FindApp(state, appName);
        if (app is null)
            return Fail(404, $"App '{appName}' was not found. Function apps on this account: {(state.Apps.Count == 0 ? "(none)" : string.Join(", ", state.Apps.Select(a => a.Name)))}.");

        if (string.Equals(app.Status, "stopped", StringComparison.OrdinalIgnoreCase))
            return Fail(503, $"Function app '{app.Name}' is stopped. Start it again (Resources or az functionapp restart).");

        var slotName = string.IsNullOrWhiteSpace(slot) ? "production" : slot.Trim();
        var targetSlot = app.FindSlot(slotName);
        if (targetSlot?.Deployment is null)
            return Fail(404, $"No deployment in slot '{slotName}' for '{app.Name}'. Deploy the artifact first.");

        var function = app.Functions.FirstOrDefault(f =>
            string.Equals(f.Name, (functionName ?? "").Trim(), StringComparison.OrdinalIgnoreCase));
        if (function is null)
            return Fail(404, $"Function '{functionName}' is not registered on '{app.Name}'. Registered: {(app.Functions.Count == 0 ? "(none)" : string.Join(", ", app.Functions.Select(f => f.Name)))}.");

        var triggerKind = string.IsNullOrWhiteSpace(function.Trigger) ? "http" : function.Trigger.Trim();
        if (!string.Equals(triggerKind, "http", StringComparison.OrdinalIgnoreCase))
            return Fail(400, $"Function '{function.Name}' is {triggerKind.ToLowerInvariant()}-triggered; use the trigger fire endpoint.");

        if (!StackCompatible(app.Stack, state.Repo.Framework) && !targetSlot.Deployment.Compatible)
            return Fail(503, $"Host exited with code 150: stack {app.Stack} cannot run {state.Repo.Framework}. " +
                              $"Use DOTNET-ISOLATED|{state.Repo.Framework.Replace("net", "", StringComparison.OrdinalIgnoreCase)} for this repo.");

        var expectedRuntime = app.Runtime;
        var actualRuntime = app.Settings.TryGetValue("FUNCTIONS_WORKER_RUNTIME", out var r) ? r : null;
        if (!string.Equals(actualRuntime, expectedRuntime, StringComparison.OrdinalIgnoreCase))
            return Fail(500, $"Function host failed to start: FUNCTIONS_WORKER_RUNTIME is '{actualRuntime ?? "(unset)"}', expected '{expectedRuntime}' for stack {app.Stack}.");

        var expectedRoot = ExpectedScriptRoot(state);
        var effectiveRoot = app.EffectiveScriptRoot;
        if (!string.Equals(effectiveRoot?.Trim(), expectedRoot, StringComparison.OrdinalIgnoreCase))
            return Fail(500, $"Function host failed to start: expected script root '{expectedRoot}' but found '{effectiveRoot ?? "(unset)"}'. " +
                              $"Floci nests code per function; set AzureWebJobsScriptRoot (or the app script root) to '{expectedRoot}'.");

        var who = string.IsNullOrWhiteSpace(name) ? "world" : name.Trim();
        /* Successful invokes mutate the live function counter. Invoke has
           historically been pure, but every caller (endpoints, checks, CLI,
           pipeline) holds the engine gate, so this increment is serialized. */
        function.Invocations++;
        var isRepoFunction = string.Equals(function.Name, state.Repo.FunctionName, StringComparison.OrdinalIgnoreCase);
        return new InvokeResult
        {
            Status = 200,
            Body = isRepoFunction ? $"Hello, {who}!" : $"{function.Name} invoked (name={who})",
            Headers = new()
            {
                ["content-type"] = "text/plain",
                ["x-app"] = app.Name,
                ["x-slot"] = slotName,
                ["x-deployment"] = $"v{targetSlot.Deployment.Version}",
            },
            Error = null,
        };
    }

    /// <summary>
    /// Fires a non-HTTP trigger directly (timer / queue / blob). Returns the
    /// simulated status, body, and the function's invocation count afterwards.
    /// Unknown app/function throws <see cref="NotFoundException"/> (404);
    /// a stopped app returns status 503 without incrementing invocations.
    /// </summary>
    public static (int Status, string Body, int Invocations) FireTrigger(LabState state, string? appName, string? functionName)
    {
        var app = FindApp(state, appName)
            ?? throw new NotFoundException($"App '{(appName ?? "").Trim()}' was not found.");
        var function = app.Functions.FirstOrDefault(f =>
                string.Equals(f.Name, (functionName ?? "").Trim(), StringComparison.OrdinalIgnoreCase))
            ?? throw new NotFoundException($"Function '{(functionName ?? "").Trim()}' is not registered on '{app.Name}'. Registered: {(app.Functions.Count == 0 ? "(none)" : string.Join(", ", app.Functions.Select(f => f.Name)))}.");

        if (string.Equals(app.Status, "stopped", StringComparison.OrdinalIgnoreCase))
            return (503, $"Function app '{app.Name}' is stopped. Start it again (Resources or az functionapp restart).", function.Invocations);

        var kind = string.IsNullOrWhiteSpace(function.Trigger) ? "http" : function.Trigger.Trim().ToLowerInvariant();
        switch (kind)
        {
            case "timer":
                function.Invocations++;
                state.Version++;
                Log(state, "success", $"Timer function '{function.Name}' fired on '{app.Name}' (invocations={function.Invocations}).");
                return (200, $"Timer function '{function.Name}' fired on '{app.Name}'.", function.Invocations);

            case "queue":
            {
                /* A queue trigger must see expired locks as available, not "empty". */
                DataServices.UnlockExpiredLocks(state);
                var queue = DataServices.FindQueue(state, function.Name);
                var next = queue?.Messages.FirstOrDefault(m => m.LockToken is null);
                if (next is null)
                    return (200, $"Queue function '{function.Name}' fired; queue '{function.Name}' is empty.", function.Invocations);
                var received = DataServices.ReceiveFromQueue(state, function.Name, 1);
                var message = received[0];
                DataServices.CompleteInQueue(state, function.Name, message.LockToken);
                function.Invocations++;
                state.Version++;
                Log(state, "success", $"Queue function '{function.Name}' on '{app.Name}' processed {message.Id}.");
                return (200, $"Queue function '{function.Name}' processed: {message.Body}", function.Invocations);
            }

            default: /* blob, http via the fire endpoint, and any future kinds */
                function.Invocations++;
                state.Version++;
                Log(state, "success", $"Function '{function.Name}' fired on '{app.Name}' (trigger={kind}, invocations={function.Invocations}).");
                return (200, $"Function '{function.Name}' fired on '{app.Name}'.", function.Invocations);
        }
    }

    /* --------------------------------------------------------------- setup */

    public static void ApplySetup(LabState state, IReadOnlyList<SetupOp> ops)
    {
        foreach (var op in ops)
        {
            switch ((op.Op ?? "").Trim().ToLowerInvariant())
            {
                case "createapp":
                    CreateApp(state, op.Name ?? "", op.Stack ?? "", op.Runtime, op.ScriptRoot, op.Settings, op.Status, op.Plan);
                    break;
                case "updateapp":
                    UpdateApp(state, op.App ?? op.Name ?? "", op.Stack, op.ScriptRoot, op.Status);
                    break;
                case "setsetting":
                    SetSetting(state, op.App ?? "", op.Key ?? "", op.Value ?? "");
                    break;
                case "removesetting":
                    RemoveSetting(state, op.App ?? "", op.Key ?? "");
                    break;
                case "setrepo":
                    if (!string.IsNullOrWhiteSpace(op.ProjectDir)) state.Repo.ProjectDir = op.ProjectDir;
                    if (!string.IsNullOrWhiteSpace(op.Framework)) state.Repo.Framework = op.Framework;
                    if (!string.IsNullOrWhiteSpace(op.FunctionName)) state.Repo.FunctionName = op.FunctionName;
                    if (op.HasRollForward is bool roll) state.Repo.HasRollForward = roll;
                    state.Version++;
                    break;
                case "seedartifact":
                    EnsureArtifact(state, op.Published ?? true, op.Packaged ?? true, op.RootValid ?? true, op.Files);
                    state.Version++;
                    break;
                case "seeddeployment":
                    SeedDeployment(state, op);
                    break;
                case "setsecret":
                    if (!string.IsNullOrWhiteSpace(op.Name))
                    {
                        state.SecretStore[op.Name] = op.Value ?? "";
                        AddSecretPreview(state, op.Name, op.Value ?? "");
                    }
                    state.Version++;
                    break;
                case "setstatus":
                {
                    var app = FindApp(state, op.App) ?? throw new LabException($"App '{op.App}' was not found.");
                    app.Status = string.Equals(op.Status, "stopped", StringComparison.OrdinalIgnoreCase) ? "stopped" : "running";
                    state.Version++;
                    break;
                }
                case "setplan":
                    SetPlan(state, op.App ?? op.Name ?? "", op.Plan);
                    break;
                case "assignidentity":
                    AssignIdentity(state, op.App ?? op.Name ?? "");
                    break;
                case "addfunction":
                    AddFunction(state, op.App ?? "", op.Name ?? "", op.Methods, op.Trigger);
                    break;
                case "createcontainer":
                    DataServices.CreateContainer(state, op.Name, op.PublicAccess);
                    break;
                case "seedblob":
                {
                    /* seedBlob auto-creates its container (teaching convenience). */
                    var containerName = (op.Container ?? "").Trim();
                    if (DataServices.FindContainer(state, containerName) is null)
                        DataServices.CreateContainer(state, containerName);
                    DataServices.UploadBlob(state, containerName, op.Name, op.Content, op.ContentType);
                    break;
                }
                case "createsbqueue":
                    DataServices.CreateQueue(state, op.Name);
                    break;
                case "createsbtopic":
                    DataServices.CreateTopic(state, op.Name, op.Subscriptions);
                    break;
                case "seedsbmessage":
                    if (!string.IsNullOrWhiteSpace(op.Queue))
                        DataServices.SendToQueue(state, op.Queue, op.Body);
                    else if (!string.IsNullOrWhiteSpace(op.Topic) && !string.IsNullOrWhiteSpace(op.Subscription))
                        DataServices.SendToSubscription(state, op.Topic, op.Subscription, op.Body);
                    else if (!string.IsNullOrWhiteSpace(op.Topic))
                        DataServices.SendToTopic(state, op.Topic, op.Body);
                    else
                        throw new LabException("seedSbMessage needs a queue, or a topic (optionally with a subscription).");
                    break;
                case "createeventhub":
                    DataServices.CreateHub(state, op.Name, op.Partitions);
                    break;
                case "seedevent":
                    DataServices.SendEvent(state, op.Hub ?? op.Name, op.Body, op.PartitionKey);
                    break;
                case "createkeyvault":
                    DataServices.CreateVault(state, op.Name, op.Policies);
                    break;
                case "setvaultsecret":
                    DataServices.SetSecret(state, op.Vault ?? "", op.Name ?? "", op.Value);
                    break;
                case "grantvaultaccess":
                    DataServices.GrantAccess(state, op.Vault, op.Principal, op.Permissions);
                    break;
                case "createcosmosdb":
                    CosmosTables.CreateCosmosDb(state, op.Name);
                    break;
                case "createcosmoscontainer":
                    CosmosTables.CreateCosmosContainer(state, op.Db, op.Name, op.PartitionKeyPath);
                    break;
                case "seedcosmositem":
                {
                    /* seedCosmosItem auto-creates its db + container and upserts. */
                    var dbName = (op.Db ?? "").Trim();
                    if (CosmosTables.FindCosmosDb(state, dbName) is null)
                        CosmosTables.CreateCosmosDb(state, dbName);
                    var containerName = (op.Container ?? "").Trim();
                    if (CosmosTables.FindCosmosContainer(state, dbName, containerName) is null)
                        CosmosTables.CreateCosmosContainer(state, dbName, containerName, op.PartitionKeyPath);
                    CosmosTables.UpsertCosmosItem(state, dbName, containerName, op.Id ?? op.Name, op.PartitionKey, op.Body);
                    break;
                }
                case "createtable":
                    CosmosTables.CreateTable(state, op.Name);
                    break;
                case "seedtableentity":
                {
                    /* seedTableEntity auto-creates its table and upserts. */
                    var tableName = (op.Table ?? op.Name ?? "").Trim();
                    if (CosmosTables.FindTable(state, tableName) is null)
                        CosmosTables.CreateTable(state, tableName);
                    CosmosTables.UpsertTableEntity(state, tableName, op.PartitionKey, op.RowKey, op.Properties);
                    break;
                }
                case "createsqldb":
                    SqlRedis.CreateSqlDb(state, op.Name);
                    break;
                case "createsqltable":
                    SqlRedis.CreateSqlTable(state, op.Db, op.Name ?? op.Table, op.Columns);
                    break;
                case "seedsqlrow":
                    SqlRedis.SeedSqlRow(state, op.Db, op.Table ?? op.Name, op.Row);
                    break;
                case "createrediscache":
                    SqlRedis.CreateRedisCache(state, op.Name);
                    break;
                case "":
                case "reset":
                    // setup always starts from a fresh state; a reset op mid-list is a no-op marker.
                    break;
                default:
                    throw new LabException($"Unknown setup op '{op.Op}'. Supported: createApp, updateApp, setSetting, removeSetting, setRepo, seedArtifact, seedDeployment, setSecret, setStatus, setPlan, assignIdentity, addFunction, createContainer, seedBlob, createSbQueue, createSbTopic, seedSbMessage, createEventHub, seedEvent, createKeyVault, setVaultSecret, grantVaultAccess, createCosmosDb, createCosmosContainer, seedCosmosItem, createTable, seedTableEntity, createSqlDb, createSqlTable, seedSqlRow, createRedisCache.");
            }
        }
    }

    private static void SeedDeployment(LabState state, SetupOp op)
    {
        var app = FindApp(state, op.App) ?? throw new LabException($"seedDeployment: app '{op.App}' was not found.");
        var slot = app.FindSlot(op.Slot ?? "production") ?? throw new LabException($"seedDeployment: app '{app.Name}' has no slot '{op.Slot}'.");
        var version = op.Version ?? state.NextDeploymentVersion;
        slot.Deployment = new Deployment
        {
            Version = version,
            ArtifactId = state.Artifact?.Id ?? $"drop-{state.NextArtifactId - 1}",
            Compatible = op.Compatible ?? StackCompatible(app.Stack, state.Repo.Framework),
            HasMetadata = op.HasMetadata ?? true,
            Source = op.Source ?? "seed",
            DeployedAt = Now(),
            Slot = slot.Name,
        };
        state.NextDeploymentVersion = Math.Max(state.NextDeploymentVersion, version + 1);
        state.Version++;
    }

    /* ----------------------------------------------------------------- DTO */

    public static LabState CloneRedacted(LabState state)
    {
        /* Lazy lock expiry on the state-DTO read path: any peek-lock past its
           LockedUntilUtc is released before cloning, so DTO consumers never
           see a dead lock as live. Callers hold the gate (Snapshot) or own the
           state (tests); expiry never changes counts, only lock fields. */
        DataServices.UnlockExpiredLocks(state);
        /* Lazy Redis expiry on the DTO read path (mutates live state under the gate). */
        SqlRedis.SweepExpired(state);

        var secretValues = state.SecretStore.Values
            .Concat(state.KeyVaults.SelectMany(v => v.Secrets).Select(s => s.Value))
            .Where(v => !string.IsNullOrEmpty(v))
            .ToHashSet(StringComparer.Ordinal);

        AppResource CloneApp(AppResource a) => new()
        {
            Name = a.Name,
            Stack = a.Stack,
            Runtime = a.Runtime,
            Plan = a.Plan,
            IdentityPrincipalId = a.IdentityPrincipalId,
            ScriptRoot = a.ScriptRoot,
            Status = a.Status,
            Settings = a.Settings.ToDictionary(
                kv => kv.Key,
                kv => secretValues.Contains(kv.Value) ? "***" : kv.Value,
                StringComparer.OrdinalIgnoreCase),
            Slots = a.Slots.Select(s => new Slot
            {
                Name = s.Name,
                Deployment = s.Deployment is null ? null : new Deployment
                {
                    Version = s.Deployment.Version,
                    ArtifactId = s.Deployment.ArtifactId,
                    Compatible = s.Deployment.Compatible,
                    HasMetadata = s.Deployment.HasMetadata,
                    Source = s.Deployment.Source,
                    DeployedAt = s.Deployment.DeployedAt,
                    Slot = s.Deployment.Slot,
                },
            }).ToList(),
            Functions = a.Functions.Select(f => new FunctionRef
            {
                Name = f.Name,
                Methods = [.. f.Methods],
                Endpoint = f.Endpoint,
                Trigger = f.Trigger,
                Invocations = f.Invocations,
            }).ToList(),
        };

        SbMessage CloneMessage(SbMessage m) => new()
        {
            Id = m.Id,
            Body = m.Body,
            EnqueuedAt = m.EnqueuedAt,
            DeliveryCount = m.DeliveryCount,
            LockedBy = m.LockedBy,
            LockToken = m.LockToken,
            LockedUntilUtc = m.LockedUntilUtc,
            DeadLetterReason = m.DeadLetterReason,
        };

        PipelineRun? ClonePipeline(PipelineRun? run) => run is null ? null : new PipelineRun
        {
            Id = run.Id,
            Status = run.Status,
            StartedAt = run.StartedAt,
            FinishedAt = run.FinishedAt,
            DurationMs = run.DurationMs,
            Summary = run.Summary,
            Error = run.Error is null ? null : Mask(state, run.Error),
            Stages = run.Stages.Select(st => new RunStage
            {
                Name = st.Name,
                DisplayName = st.DisplayName,
                Status = st.Status,
                Steps = st.Steps.Select(sp => new RunStep
                {
                    Id = sp.Id,
                    Name = sp.Name,
                    Status = sp.Status,
                    Logs = sp.Logs.Select(l => Mask(state, l)).ToList(),
                    DurationMs = sp.DurationMs,
                    Error = sp.Error is null ? null : Mask(state, sp.Error),
                }).ToList(),
            }).ToList(),
        };

        return new LabState
        {
            Account = state.Account,
            Endpoint = state.Endpoint,
            Region = state.Region,
            Groups = state.Groups.Select(g => new ResourceGroup { Name = g.Name, Location = g.Location }).ToList(),
            Apps = state.Apps.Select(CloneApp).ToList(),
            Storage = state.Storage.Select(s => new StorageAccount { Name = s.Name, Kind = s.Kind, Services = [.. s.Services] }).ToList(),
            Secrets = state.Secrets.Select(s => new SecretInfo { Name = s.Name, Preview = s.Preview }).ToList(),
            Repo = new RepoInfo
            {
                ProjectDir = state.Repo.ProjectDir,
                Framework = state.Repo.Framework,
                FunctionName = state.Repo.FunctionName,
                HasRollForward = state.Repo.HasRollForward,
            },
            Artifact = state.Artifact is null ? null : new Artifact
            {
                Id = state.Artifact.Id,
                Published = state.Artifact.Published,
                Packaged = state.Artifact.Packaged,
                RootValid = state.Artifact.RootValid,
                Files = [.. state.Artifact.Files],
            },
            LastRun = ClonePipeline(state.LastRun),
            LastSwap = state.LastSwap is null ? null : new SwapRecord
            {
                App = state.LastSwap.App,
                Source = state.LastSwap.Source,
                Target = state.LastSwap.Target,
                FromVersion = state.LastSwap.FromVersion,
                ToVersion = state.LastSwap.ToVersion,
                At = state.LastSwap.At,
            },
            Activity = state.Activity.Select(a => new ActivityItem { At = a.At, Level = a.Level, Text = a.Text }).ToList(),
            Version = state.Version,
            Containers = state.Containers.Select(c => new BlobContainer
            {
                Name = c.Name,
                PublicAccess = c.PublicAccess,
                Blobs = c.Blobs.Select(b => new BlobItem
                {
                    Name = b.Name,
                    Content = b.Content,
                    Size = b.Size,
                    ContentType = b.ContentType,
                    LastModified = b.LastModified,
                }).ToList(),
            }).ToList(),
            ServiceBus = new ServiceBusInfo
            {
                Namespace = state.ServiceBus.Namespace,
                Queues = state.ServiceBus.Queues.Select(q => new SbQueue
                {
                    Name = q.Name,
                    Messages = q.Messages.Select(CloneMessage).ToList(),
                    DeadLetters = q.DeadLetters.Select(CloneMessage).ToList(),
                }).ToList(),
                Topics = state.ServiceBus.Topics.Select(t => new SbTopic
                {
                    Name = t.Name,
                    Subscriptions = t.Subscriptions.Select(s => new SbSubscription
                    {
                        Name = s.Name,
                        Messages = s.Messages.Select(CloneMessage).ToList(),
                        DeadLetters = s.DeadLetters.Select(CloneMessage).ToList(),
                    }).ToList(),
                }).ToList(),
            },
            EventHubs = new EventHubsInfo
            {
                Namespace = state.EventHubs.Namespace,
                Hubs = state.EventHubs.Hubs.Select(h => new EventHub
                {
                    Name = h.Name,
                    Partitions = h.Partitions,
                    Events = h.Events.Select(e => new EhEvent
                    {
                        Offset = e.Offset,
                        Partition = e.Partition,
                        Body = e.Body,
                        EnqueuedAt = e.EnqueuedAt,
                        PartitionKey = e.PartitionKey,
                    }).ToList(),
                    ConsumerOffsets = new Dictionary<string, int>(h.ConsumerOffsets, StringComparer.OrdinalIgnoreCase),
                }).ToList(),
            },
            KeyVaults = state.KeyVaults.Select(v => new KeyVault
            {
                Name = v.Name,
                VaultUri = v.VaultUri,
                AccessPolicies = v.AccessPolicies.Select(p => new VaultPolicy
                {
                    Principal = p.Principal,
                    Permissions = [.. p.Permissions],
                }).ToList(),
                /* Vault secret values are always redacted in DTOs; preview stays. */
                Secrets = v.Secrets.Select(s => new VaultSecret
                {
                    Name = s.Name,
                    Value = "***",
                    Preview = s.Preview,
                    Enabled = s.Enabled,
                    Version = s.Version,
                    UpdatedAt = s.UpdatedAt,
                }).ToList(),
            }).ToList(),
            Cosmos = new CosmosInfo
            {
                Account = state.Cosmos.Account,
                Databases = state.Cosmos.Databases.Select(db => new CosmosDb
                {
                    Name = db.Name,
                    Containers = db.Containers.Select(c => new CosmosContainer
                    {
                        Name = c.Name,
                        PartitionKeyPath = c.PartitionKeyPath,
                        Items = c.Items.Select(i => new CosmosItem
                        {
                            Id = i.Id,
                            PartitionKey = i.PartitionKey,
                            Body = i.Body,
                            Etag = i.Etag,
                            LastModified = i.LastModified,
                        }).ToList(),
                    }).ToList(),
                }).ToList(),
            },
            Tables = state.Tables.Select(t => new StorageTable
            {
                Name = t.Name,
                Entities = t.Entities.Select(e => new TableEntity
                {
                    PartitionKey = e.PartitionKey,
                    RowKey = e.RowKey,
                    Properties = new Dictionary<string, string>(e.Properties, StringComparer.OrdinalIgnoreCase),
                    Etag = e.Etag,
                    Timestamp = e.Timestamp,
                }).ToList(),
            }).ToList(),
            Sql = new SqlInfo
            {
                Server = state.Sql.Server,
                Databases = state.Sql.Databases.Select(db => new SqlDb
                {
                    Name = db.Name,
                    Tables = db.Tables.Select(t => new SqlTable
                    {
                        Name = t.Name,
                        Columns = t.Columns.Select(c => new SqlColumn { Name = c.Name, Type = c.Type }).ToList(),
                        Rows = t.Rows.Select(r => new SqlRow
                        {
                            Values = new Dictionary<string, string>(r.Values, StringComparer.OrdinalIgnoreCase),
                        }).ToList(),
                    }).ToList(),
                }).ToList(),
            },
            Caches = state.Caches.Select(c => new RedisCache
            {
                Name = c.Name,
                Keys = c.Keys.Select(k => new RedisKey
                {
                    Key = k.Key,
                    Type = k.Type,
                    StringValue = k.StringValue,
                    HashValue = k.HashValue is null ? null : new Dictionary<string, string>(k.HashValue, StringComparer.Ordinal),
                    ListValue = k.ListValue is null ? null : [.. k.ListValue],
                    SetValue = k.SetValue is null ? null : [.. k.SetValue],
                    ExpiresAtUtc = k.ExpiresAtUtc,
                }).ToList(),
            }).ToList(),
            SecretStore = new Dictionary<string, string>(state.SecretStore, StringComparer.OrdinalIgnoreCase),
            NextDeploymentVersion = state.NextDeploymentVersion,
            NextArtifactId = state.NextArtifactId,
            NextRunId = state.NextRunId,
            NextMessageId = state.NextMessageId,
            NextLockId = state.NextLockId,
            NextEtag = state.NextEtag,
        };
    }
}

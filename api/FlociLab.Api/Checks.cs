namespace FlociLab.Api;

public sealed class CheckOutcome
{
    public string Label { get; set; } = "";
    public bool Passed { get; set; }
    public string Detail { get; set; } = "";
}

/// <summary>Evaluates the check DSL from SPEC §3.2 against live lab state.</summary>
public static class CheckEvaluator
{
    public static List<CheckOutcome> Evaluate(LabState state, IReadOnlyList<CheckItem> checks, string? yaml)
    {
        return checks.Select(c => EvaluateOne(state, c, yaml ?? "")).ToList();
    }

    private static CheckOutcome Outcome(CheckItem check, string fallbackLabel, bool passed, string detail) => new()
    {
        Label = string.IsNullOrWhiteSpace(check.Label) ? fallbackLabel : check.Label,
        Passed = passed,
        Detail = detail,
    };

    private static List<string> Missing(List<string> problems, bool condition, string problem)
    {
        if (!condition) problems.Add(problem);
        return problems;
    }

    private static CheckOutcome EvaluateOne(LabState state, CheckItem check, string yaml)
    {
        switch ((check.Type ?? "").Trim())
        {
            case "appExists":
            {
                var label = $"App '{check.Name ?? "(any)"}' exists with the expected stack/script root";
                var app = check.Name is null ? state.Apps.FirstOrDefault() : LabEngine.FindApp(state, check.Name);
                if (app is null && check.Name is not null)
                    return Outcome(check, label, false, $"App '{check.Name}' not found. Create it in the Resources tab or with az functionapp create.");
                if (app is null)
                    return Outcome(check, label, false, "No function apps exist yet.");
                var problems = new List<string>();
                Missing(problems, check.Stack is null || string.Equals(app.Stack, check.Stack, StringComparison.OrdinalIgnoreCase),
                    $"Stack is '{app.Stack}', expected '{check.Stack}'.");
                Missing(problems, check.Runtime is null || string.Equals(app.Runtime, check.Runtime, StringComparison.OrdinalIgnoreCase),
                    $"Runtime is '{app.Runtime}', expected '{check.Runtime}'.");
                Missing(problems, check.ScriptRoot is null || string.Equals(app.EffectiveScriptRoot, check.ScriptRoot, StringComparison.OrdinalIgnoreCase),
                    $"Effective script root is '{app.EffectiveScriptRoot ?? "(unset)"}', expected '{check.ScriptRoot}'.");
                Missing(problems, check.Status?.Text is not { } wantAppStatus || string.Equals(app.Status, wantAppStatus, StringComparison.OrdinalIgnoreCase),
                    $"Status is '{app.Status}', expected '{check.Status?.Text}'.");
                Missing(problems, check.Plan is null || string.Equals(app.Plan, check.Plan, StringComparison.OrdinalIgnoreCase),
                    $"Plan is '{app.Plan}', expected '{check.Plan}'.");
                if (check.IdentityAssigned is bool wantIdentity)
                    Missing(problems, (app.IdentityPrincipalId is not null) == wantIdentity,
                        wantIdentity
                            ? $"App '{app.Name}' has no managed identity. Assign one: az functionapp identity assign --name {app.Name}."
                            : $"App '{app.Name}' unexpectedly has a managed identity ({app.IdentityPrincipalId}).");
                return Outcome(check, label, problems.Count == 0,
                    problems.Count == 0 ? $"Found '{app.Name}' ({app.Stack}, {app.Status})." : string.Join(" ", problems));
            }

            case "setting":
            {
                var key = check.Key ?? "";
                var label = $"Setting {key} on '{check.App}' is correct";
                var app = LabEngine.FindApp(state, check.App);
                if (app is null)
                    return Outcome(check, label, false, $"App '{check.App}' not found.");
                app.Settings.TryGetValue(key, out var actual);
                if (check.Exists == false)
                {
                    return Outcome(check, label, actual is null,
                        actual is null ? $"{key} is not set (as expected)." : $"{key} is set but should not exist.");
                }
                if (actual is null)
                    return Outcome(check, label, false, $"{key} is not set on '{app.Name}'.");
                if (check.SecretName is not null)
                {
                    var expected = state.SecretStore.TryGetValue(check.SecretName, out var s) ? s : null;
                    return Outcome(check, label, expected is not null && string.Equals(actual, expected, StringComparison.Ordinal),
                        expected is null
                            ? $"Secret '{check.SecretName}' is not in the secret store."
                            : string.Equals(actual, expected, StringComparison.Ordinal)
                                ? $"{key} resolves to secret {check.SecretName}."
                                : $"{key} does not match secret {check.SecretName}. Set it from $( {check.SecretName} ) or the secret store.");
                }
                if (check.Value is not null)
                {
                    return Outcome(check, label, string.Equals(actual, check.Value, StringComparison.Ordinal),
                        string.Equals(actual, check.Value, StringComparison.Ordinal)
                            ? $"{key} = {Display(actual)}"
                            : $"{key} is '{Display(actual)}', expected '{check.Value}'.");
                }
                return Outcome(check, label, true, $"{key} is set.");
            }

            case "deployed":
            {
                var slotName = string.IsNullOrWhiteSpace(check.Slot) ? "production" : check.Slot;
                var label = $"Deployment exists on '{check.App}' slot '{slotName}'";
                var app = LabEngine.FindApp(state, check.App);
                if (app is null) return Outcome(check, label, false, $"App '{check.App}' not found.");
                var deployment = app.FindSlot(slotName)?.Deployment;
                if (deployment is null)
                    return Outcome(check, label, false, $"Slot '{slotName}' is empty. Deploy the artifact (pipeline or Deploy button).");
                if (check.Version is int expected && deployment.Version != expected)
                    return Outcome(check, label, false, $"Slot '{slotName}' has v{deployment.Version}, expected v{expected}.");
                return Outcome(check, label, true, $"Slot '{slotName}' has v{deployment.Version} ({deployment.ArtifactId}, {deployment.Source}).");
            }

            case "artifact":
            {
                var label = "Build artifact is published, packaged, and correctly rooted";
                var artifact = state.Artifact;
                if (artifact is null)
                    return Outcome(check, label, false, "No artifact yet. Run the Build stage (dotnet publish, then zip from publish/).");
                var problems = new List<string>();
                Missing(problems, check.Published is not bool p || artifact.Published == p,
                    artifact.Published ? "Artifact unexpectedly published." : "Not published — run dotnet publish first.");
                Missing(problems, check.Packaged is not bool pk || artifact.Packaged == pk,
                    artifact.Packaged ? "Artifact unexpectedly packaged." : "Not packaged — zip the publish output.");
                Missing(problems, check.RootValid is not bool rv || artifact.RootValid == rv,
                    artifact.RootValid ? "Archive root is unexpectedly valid." : "ZIP root is wrong: .azurefunctions/ must sit at the archive root (zip from inside publish/).");
                if (check.Includes is not null)
                    foreach (var file in check.Includes)
                        Missing(problems, artifact.Files.Contains(file), $"Artifact is missing '{file}' (has: {string.Join(", ", artifact.Files)}).");
                return Outcome(check, label, problems.Count == 0,
                    problems.Count == 0 ? $"{artifact.Id} is ready ({artifact.Files.Count} files)." : string.Join(" ", problems));
            }

            case "pipeline":
            {
                var label = "Last pipeline run succeeded with the expected stages";
                var run = state.LastRun;
                if (run is null)
                    return Outcome(check, label, false, "No pipeline has run yet. Press Run in the pipeline dock.");
                var problems = new List<string>();
                if (check.Status?.Text is { } wantStatus)
                    Missing(problems, string.Equals(run.Status, wantStatus, StringComparison.OrdinalIgnoreCase),
                        $"Run status is '{run.Status}', expected '{wantStatus}'. {run.Summary}");
                if (check.Stages is not null)
                {
                    foreach (var wanted in check.Stages)
                    {
                        var stage = run.Stages.FirstOrDefault(s =>
                            string.Equals(s.Name, wanted, StringComparison.OrdinalIgnoreCase) ||
                            string.Equals(s.DisplayName, wanted, StringComparison.OrdinalIgnoreCase));
                        if (stage is null)
                            problems.Add($"Stage '{wanted}' is missing from the run.");
                        else if (!string.Equals(stage.Status, "succeeded", StringComparison.OrdinalIgnoreCase))
                            problems.Add($"Stage '{stage.DisplayName}' is '{stage.Status}', expected succeeded.");
                    }
                }
                return Outcome(check, label, problems.Count == 0,
                    problems.Count == 0 ? $"Run {run.Id} succeeded." : string.Join(" ", problems));
            }

            case "invoke":
            {
                var slotName = string.IsNullOrWhiteSpace(check.Slot) ? "production" : check.Slot;
                var label = $"Invoke {check.Function} on '{check.App}' ({slotName}) returns the expected response";
                var app = LabEngine.FindApp(state, check.App);
                if (app is null) return Outcome(check, label, false, $"App '{check.App}' not found.");
                var result = LabEngine.Invoke(state, check.App ?? "", check.Function ?? state.Repo.FunctionName,
                    check.QueryName, check.Slot);
                var problems = new List<string>();
                if (check.Status?.Number is int wantStatus)
                    Missing(problems, result.Status == wantStatus,
                        $"Got HTTP {result.Status}: {result.Body}");
                if (check.BodyIncludes is not null)
                    Missing(problems, result.Body.Contains(check.BodyIncludes, StringComparison.Ordinal),
                        $"Body is '{result.Body}', expected it to include '{check.BodyIncludes}'.");
                return Outcome(check, label, problems.Count == 0,
                    problems.Count == 0 ? $"HTTP {result.Status}: {result.Body}" : string.Join(" ", problems));
            }

            case "swap":
            {
                var label = $"Slot swap on '{check.App}' moved the expected versions";
                var app = LabEngine.FindApp(state, check.App);
                if (app is null) return Outcome(check, label, false, $"App '{check.App}' not found.");
                var swap = state.LastSwap;
                if (swap is null)
                    return Outcome(check, label, false, "No swap has been recorded yet.");
                if (!string.Equals(swap.App, app.Name, StringComparison.OrdinalIgnoreCase))
                    return Outcome(check, label, false, $"Last swap was on '{swap.App}', not '{app.Name}'.");
                var problems = new List<string>();
                Missing(problems, check.Source is null || string.Equals(swap.Source, check.Source, StringComparison.OrdinalIgnoreCase),
                    $"Last swap source is '{swap.Source}', expected '{check.Source}'.");
                Missing(problems, check.Target is null || string.Equals(swap.Target, check.Target, StringComparison.OrdinalIgnoreCase),
                    $"Last swap target is '{swap.Target}', expected '{check.Target}'.");
                if (check.FromVersion is { } fv)
                    Missing(problems, swap.FromVersion == fv,
                        $"Swap fromVersion is {swap.FromVersion}, expected {fv}.");
                if (check.ToVersion is { } tv)
                    Missing(problems, swap.ToVersion == tv,
                        $"Swap toVersion is {swap.ToVersion}, expected {tv}.");
                return Outcome(check, label, problems.Count == 0,
                    problems.Count == 0
                        ? $"Swapped {swap.Source} → {swap.Target} (v{swap.FromVersion} → v{swap.ToVersion})."
                        : string.Join(" ", problems));
            }

            case "yamlContains":
            {
                var patterns = check.Patterns ?? [];
                var label = $"YAML contains: {string.Join(", ", patterns.Take(2))}";
                var missing = patterns.Where(p => !yaml.Contains(p, StringComparison.Ordinal)).ToList();
                return Outcome(check, label, missing.Count == 0,
                    missing.Count == 0
                        ? "All expected YAML text is present."
                        : $"Missing in YAML: {string.Join(" | ", missing.Select(m => $"'{m}'"))}.");
            }

            case "yamlNotContains":
            {
                var patterns = check.Patterns ?? [];
                var label = $"YAML does not contain forbidden text";
                var found = patterns.Where(p => yaml.Contains(p, StringComparison.Ordinal)).ToList();
                return Outcome(check, label, found.Count == 0,
                    found.Count == 0
                        ? "No forbidden text found."
                        : $"Forbidden text present: {string.Join(" | ", found.Select(m => $"'{m}'"))}.");
            }

            case "secretScan":
            {
                var label = "YAML has no leaked secrets";
                var problems = new List<string>();
                foreach (var bad in check.Forbidden ?? [])
                    Missing(problems, !yaml.Contains(bad, StringComparison.Ordinal), $"Forbidden text '{bad}' is present in the YAML.");
                foreach (var good in check.MustContain ?? [])
                    Missing(problems, yaml.Contains(good, StringComparison.Ordinal), $"Expected reference '{good}' is missing.");
                return Outcome(check, label, problems.Count == 0,
                    problems.Count == 0 ? "No secrets found; required references present." : string.Join(" ", problems));
            }

            case "blobContainer":
            {
                var label = $"Blob container '{check.Name}' exists";
                var container = DataServices.FindContainer(state, check.Name);
                return container is null
                    ? Outcome(check, label, false, $"Container '{check.Name}' not found. Create it: floci storage container create {check.Name}.")
                    : Outcome(check, label, true, $"Container '{container.Name}' exists (publicAccess={container.PublicAccess}, {container.Blobs.Count} blob(s)).");
            }

            case "blob":
            {
                var containerName = check.Container ?? check.Name ?? "";
                var label = $"Blob '{check.Name ?? "(any)"}' in container '{containerName}' matches";
                var container = DataServices.FindContainer(state, containerName);
                var problems = new List<string>();
                var blob = (container is null || string.IsNullOrWhiteSpace(check.Name))
                    ? null
                    : container.Blobs.FirstOrDefault(b => string.Equals(b.Name, check.Name.Trim(), StringComparison.OrdinalIgnoreCase));

                if (check.Name is not null || check.ContentIncludes is not null || check.MinCount is not null)
                {
                    if (container is null)
                        problems.Add($"Container '{containerName}' not found. Create it: floci storage container create {containerName}.");
                }

                if (check.Name is not null)
                {
                    var expectedExists = check.Exists ?? true;
                    Missing(problems, (blob is not null) == expectedExists,
                        expectedExists
                            ? $"Blob '{check.Name}' not found in container '{containerName}'. Upload it: floci storage blob upload {containerName} {check.Name} \"...\"."
                            : $"Blob '{check.Name}' exists in '{containerName}' but should not.");
                }
                else if (check.Exists is bool wantContainer)
                {
                    Missing(problems, (container is not null) == wantContainer,
                        wantContainer ? $"Container '{containerName}' not found." : $"Container '{containerName}' unexpectedly exists.");
                }

                if (check.ContentIncludes is not null && container is not null)
                {
                    var haystacks = blob is not null
                        ? [blob.Content]
                        : container.Blobs.Select(b => b.Content).ToList();
                    Missing(problems, haystacks.Any(c => c.Contains(check.ContentIncludes, StringComparison.Ordinal)),
                        $"No blob content in '{containerName}' includes '{check.ContentIncludes}'.");
                }
                if (check.MinCount is int min && container is not null)
                    Missing(problems, container.Blobs.Count >= min,
                        $"Container '{containerName}' has {container.Blobs.Count} blob(s), expected at least {min}.");

                return Outcome(check, label, problems.Count == 0,
                    problems.Count == 0
                        ? $"Blob check passed for container '{containerName}' ({container?.Blobs.Count ?? 0} blob(s))."
                        : string.Join(" ", problems));
            }

            case "sbQueue":
            {
                var label = $"Service Bus queue '{check.Name}' has the expected messages";
                var queue = DataServices.FindQueue(state, check.Name);
                if (queue is null)
                    return Outcome(check, label, false, $"Queue '{check.Name}' not found. Create it: floci sb queue create {check.Name}.");
                var problems = new List<string>();
                if (check.MessageCount is int wantMessages)
                    Missing(problems, queue.Messages.Count == wantMessages,
                        $"Queue '{queue.Name}' has {queue.Messages.Count} message(s), expected {wantMessages}.");
                if (check.MinMessageCount is int minMessages)
                    Missing(problems, queue.Messages.Count >= minMessages,
                        $"Queue '{queue.Name}' has {queue.Messages.Count} message(s), expected at least {minMessages}.");
                if (check.DeadLetterCount is int wantDead)
                    Missing(problems, queue.DeadLetters.Count == wantDead,
                        $"Queue '{queue.Name}' has {queue.DeadLetters.Count} dead-letter(s), expected {wantDead}.");
                return Outcome(check, label, problems.Count == 0,
                    problems.Count == 0
                        ? $"Queue '{queue.Name}' has {queue.Messages.Count} message(s), {queue.DeadLetters.Count} dead-letter(s)."
                        : string.Join(" ", problems));
            }

            case "sbTopic":
            {
                var label = $"Service Bus topic '{check.Name}'{(check.Subscription is null ? "" : $" subscription '{check.Subscription}'")} has the expected messages";
                var topic = DataServices.FindTopic(state, check.Name);
                if (topic is null)
                    return Outcome(check, label, false, $"Topic '{check.Name}' not found. Create it: floci sb topic create {check.Name}.");
                var problems = new List<string>();
                int actual;
                if (check.Subscription is not null)
                {
                    var subscription = topic.Subscriptions.FirstOrDefault(s =>
                        string.Equals(s.Name, check.Subscription.Trim(), StringComparison.OrdinalIgnoreCase));
                    if (subscription is null)
                        return Outcome(check, label, false, $"Subscription '{check.Subscription}' not found on topic '{topic.Name}'. Subscriptions: {(topic.Subscriptions.Count == 0 ? "(none)" : string.Join(", ", topic.Subscriptions.Select(s => s.Name)))}.");
                    actual = subscription.Messages.Count;
                    if (check.MessageCount is int want)
                        Missing(problems, actual == want,
                            $"Topic '{topic.Name}' subscription '{subscription.Name}' has {actual} message(s), expected {want}.");
                    if (check.MinMessageCount is int minWant)
                        Missing(problems, actual >= minWant,
                            $"Topic '{topic.Name}' subscription '{subscription.Name}' has {actual} message(s), expected at least {minWant}.");
                }
                else
                {
                    actual = topic.Subscriptions.Sum(s => s.Messages.Count);
                    if (check.MessageCount is int want)
                        Missing(problems, actual == want,
                            $"Topic '{topic.Name}' has {actual} message(s) across all subscriptions, expected {want}.");
                    if (check.MinMessageCount is int minWant)
                        Missing(problems, actual >= minWant,
                            $"Topic '{topic.Name}' has {actual} message(s) across all subscriptions, expected at least {minWant}.");
                }
                return Outcome(check, label, problems.Count == 0,
                    problems.Count == 0
                        ? $"Topic '{topic.Name}' has {actual} message(s){(check.Subscription is null ? " across all subscriptions" : $" in '{check.Subscription}'")}."
                        : string.Join(" ", problems));
            }

            case "eventHub":
            {
                var label = $"Event hub '{check.Name}' has the expected events";
                var hub = DataServices.FindHub(state, check.Name);
                if (hub is null)
                    return Outcome(check, label, false, $"Event hub '{check.Name}' not found. Create it: floci eh create {check.Name}.");
                var problems = new List<string>();
                if (check.MinEvents is int min)
                    Missing(problems, hub.Events.Count >= min,
                        $"Hub '{hub.Name}' has {hub.Events.Count} event(s), expected at least {min}. Send one: floci eh send {hub.Name} \"...\".");
                if (check.BodyIncludes is not null)
                    Missing(problems, hub.Events.Any(e => e.Body.Contains(check.BodyIncludes, StringComparison.Ordinal)),
                        $"No event body on '{hub.Name}' includes '{check.BodyIncludes}'.");
                return Outcome(check, label, problems.Count == 0,
                    problems.Count == 0
                        ? $"Hub '{hub.Name}' has {hub.Events.Count} event(s) across {hub.Partitions} partition(s)."
                        : string.Join(" ", problems));
            }

            case "keyVault":
            {
                var label = $"Key vault '{check.Name}'{(check.Secret is null ? "" : $" secret '{check.Secret}'")} is as expected";
                var vault = DataServices.FindVault(state, check.Name);
                if (vault is null)
                {
                    var missingOk = check.Exists == false && check.Secret is null;
                    return Outcome(check, label, missingOk,
                        missingOk ? $"Vault '{check.Name}' does not exist (as expected)." : $"Key vault '{check.Name}' not found. Create it: floci kv create {check.Name}.");
                }
                if (check.Secret is null) return Outcome(check, label, true, $"Vault '{vault.Name}' exists ({vault.Secrets.Count} secret(s)).");
                var secret = DataServices.FindSecret(vault, check.Secret);
                var expectedExists = check.Exists ?? true;
                if (secret is null)
                    return Outcome(check, label, !expectedExists,
                        expectedExists
                            ? $"Secret '{check.Secret}' not found in vault '{vault.Name}'. Set it: floci kv secret set {vault.Name} {check.Secret} \"...\"."
                            : $"Secret '{check.Secret}' is absent from '{vault.Name}' (as expected).");
                var problems = new List<string>();
                if (!expectedExists)
                    problems.Add($"Secret '{check.Secret}' exists in '{vault.Name}' but should not.");
                if (check.ValueEquals is not null)
                    Missing(problems, string.Equals(secret.Value, check.ValueEquals, StringComparison.Ordinal),
                        $"Secret '{secret.Name}' value does not match the expected value on vault '{vault.Name}'.");
                if (check.Enabled is bool wantEnabled)
                    Missing(problems, secret.Enabled == wantEnabled,
                        $"Secret '{secret.Name}' enabled={secret.Enabled}, expected {wantEnabled}.");
                return Outcome(check, label, problems.Count == 0,
                    problems.Count == 0
                        ? $"Secret '{secret.Name}' on '{vault.Name}' is present (version {secret.Version}, enabled={secret.Enabled})."
                        : string.Join(" ", problems));
            }

            case "functionInvoked":
            {
                var label = $"Function '{check.Function}' on '{check.App}' was invoked the expected number of times";
                var app = LabEngine.FindApp(state, check.App);
                if (app is null) return Outcome(check, label, false, $"App '{check.App}' not found.");
                var function = app.Functions.FirstOrDefault(f =>
                    string.Equals(f.Name, (check.Function ?? "").Trim(), StringComparison.OrdinalIgnoreCase));
                if (function is null)
                    return Outcome(check, label, false, $"Function '{check.Function}' is not registered on '{app.Name}'. Registered: {(app.Functions.Count == 0 ? "(none)" : string.Join(", ", app.Functions.Select(f => f.Name)))}.");
                var problems = new List<string>();
                if (check.Count is int exact)
                    Missing(problems, function.Invocations == exact,
                        $"Function '{function.Name}' has {function.Invocations} invocation(s), expected exactly {exact}.");
                if (check.MinCount is int min)
                    Missing(problems, function.Invocations >= min,
                        $"Function '{function.Name}' has {function.Invocations} invocation(s), expected at least {min}.");
                return Outcome(check, label, problems.Count == 0,
                    problems.Count == 0
                        ? $"Function '{function.Name}' on '{app.Name}' has {function.Invocations} invocation(s)."
                        : string.Join(" ", problems));
            }

            case "vaultReference":
            {
                var label = $"Setting {check.Key} on '{check.App}' references vault '{check.Vault}' secret '{check.Secret}'";
                var app = LabEngine.FindApp(state, check.App);
                if (app is null) return Outcome(check, label, false, $"App '{check.App}' not found.");
                var problems = new List<string>();
                var expected = $"@Microsoft.KeyVault(VaultName={check.Vault};SecretName={check.Secret})";
                var key = check.Key ?? "";
                if (!app.Settings.TryGetValue(key, out var actual))
                    problems.Add($"Setting {key} is not set on '{app.Name}'. Set it to {expected}.");
                else if (!string.Equals(actual, expected, StringComparison.Ordinal))
                    problems.Add($"Setting {key} is '{Display(actual)}', expected the case-sensitive reference '{expected}'.");
                var vault = DataServices.FindVault(state, check.Vault);
                if (vault is null)
                    problems.Add($"Key vault '{check.Vault}' not found. Create it: floci kv create {check.Vault}.");
                else
                {
                    var secret = DataServices.FindSecret(vault, check.Secret);
                    if (secret is null)
                        problems.Add($"Secret '{check.Secret}' not found in vault '{vault.Name}'. Set it: floci kv secret set {vault.Name} {check.Secret} \"...\".");
                    else if (!secret.Enabled)
                        problems.Add($"Secret '{secret.Name}' on '{vault.Name}' is disabled.");
                }
                return Outcome(check, label, problems.Count == 0,
                    problems.Count == 0
                        ? $"{key} on '{app.Name}' references {expected} and the secret is enabled."
                        : string.Join(" ", problems));
            }

            case "cosmosDb":
            {
                var label = $"Cosmos database '{check.Name}' exists";
                var db = CosmosTables.FindCosmosDb(state, check.Name);
                return db is null
                    ? Outcome(check, label, false, $"Cosmos database '{check.Name}' not found in account '{state.Cosmos.Account}'. Create it: floci cosmos db create {check.Name}.")
                    : Outcome(check, label, true, $"Cosmos database '{db.Name}' exists ({db.Containers.Count} container(s)).");
            }

            case "cosmosContainer":
            {
                var label = $"Cosmos container '{check.Name}' exists in database '{check.Db}'";
                var db = CosmosTables.FindCosmosDb(state, check.Db);
                if (db is null)
                    return Outcome(check, label, false, $"Cosmos database '{check.Db}' not found. Create it: floci cosmos db create {check.Db}.");
                var container = CosmosTables.FindCosmosContainer(state, check.Db, check.Name);
                return container is null
                    ? Outcome(check, label, false, $"Cosmos container '{check.Name}' not found in database '{db.Name}'. Create it: floci cosmos container create {db.Name} {check.Name}.")
                    : Outcome(check, label, true, $"Container '{container.Name}' exists in '{db.Name}' (partitionKeyPath={container.PartitionKeyPath}, {container.Items.Count} item(s)).");
            }

            case "cosmosItem":
            {
                var scope = check.PartitionKey is null ? $"'{check.Container}'" : $"'{check.Container}' partition '{check.PartitionKey}'";
                var label = check.Id is null
                    ? $"Cosmos items in {scope} match the expected count/body"
                    : $"Cosmos item '{check.Id}'{(check.PartitionKey is null ? "" : $" (partition '{check.PartitionKey}')")} in '{check.Container}' is as expected";
                var db = CosmosTables.FindCosmosDb(state, check.Db);
                if (db is null)
                    return Outcome(check, label, false, $"Cosmos database '{check.Db}' not found. Create it: floci cosmos db create {check.Db}.");
                var container = CosmosTables.FindCosmosContainer(state, check.Db, check.Container);
                if (container is null)
                    return Outcome(check, label, false, $"Cosmos container '{check.Container}' not found in database '{db.Name}'. Create it: floci cosmos container create {db.Name} {check.Container}.");

                var problems = new List<string>();
                var item = check.Id is null
                    ? null
                    : container.Items.FirstOrDefault(i => string.Equals(i.Id, check.Id.Trim(), StringComparison.Ordinal) &&
                        (check.PartitionKey is null || string.Equals(i.PartitionKey, check.PartitionKey.Trim(), StringComparison.Ordinal)));

                if (check.Id is not null)
                {
                    var expectedExists = check.Exists ?? true;
                    Missing(problems, (item is not null) == expectedExists,
                        expectedExists
                            ? $"Cosmos item '{check.Id}'{(check.PartitionKey is null ? "" : $" with partitionKey='{check.PartitionKey}'")} not found in container '{container.Name}'. Note: the same id may exist under a different partition key — Cosmos identity is (id, partitionKey), so re-read with the partition key it was created under. Create it: floci cosmos item create {db.Name} {container.Name} --id {check.Id} --pk <partitionKey> --body '{{...}}'."
                            : $"Cosmos item '{check.Id}' exists in '{container.Name}' but should not.");
                }
                else if (check.Exists is bool wantAny)
                {
                    var anyMatching = check.PartitionKey is null
                        ? container.Items.Count > 0
                        : container.Items.Any(i => string.Equals(i.PartitionKey, check.PartitionKey.Trim(), StringComparison.Ordinal));
                    Missing(problems, anyMatching == wantAny,
                        wantAny ? $"No Cosmos items found in {scope}." : $"Cosmos items unexpectedly exist in {scope}.");
                }

                if (check.MinCount is int min)
                {
                    var matching = check.PartitionKey is null
                        ? container.Items.Count
                        : container.Items.Count(i => string.Equals(i.PartitionKey, check.PartitionKey.Trim(), StringComparison.Ordinal));
                    Missing(problems, matching >= min,
                        $"Container '{container.Name}' has {matching} matching item(s){(check.PartitionKey is null ? "" : $" in partition '{check.PartitionKey}'")}, expected at least {min}.");
                }

                if (check.BodyIncludes is not null)
                {
                    var candidates = item is not null
                        ? [item]
                        : container.Items.Where(i =>
                            (check.Id is null || string.Equals(i.Id, check.Id.Trim(), StringComparison.Ordinal)) &&
                            (check.PartitionKey is null || string.Equals(i.PartitionKey, check.PartitionKey.Trim(), StringComparison.Ordinal))).ToList();
                    Missing(problems, candidates.Any(i => i.Body.Contains(check.BodyIncludes, StringComparison.Ordinal)),
                        $"No Cosmos item body in {scope} includes '{check.BodyIncludes}'.");
                }

                return Outcome(check, label, problems.Count == 0,
                    problems.Count == 0
                        ? $"Cosmos item check passed for '{db.Name}/{container.Name}' ({container.Items.Count} item(s){(item is null ? "" : $", item '{item.Id}' etag={item.Etag}")})."
                        : string.Join(" ", problems));
            }

            case "table":
            {
                var label = $"Table '{check.Name}' exists";
                var table = CosmosTables.FindTable(state, check.Name);
                return table is null
                    ? Outcome(check, label, false, $"Table '{check.Name}' not found. Create it: floci table create {check.Name}.")
                    : Outcome(check, label, true, $"Table '{table.Name}' exists ({table.Entities.Count} entit(y/ies)).");
            }

            case "tableEntity":
            {
                var tableName = check.Table ?? check.Name ?? "";
                var keyLabel = (check.PartitionKey is null && check.RowKey is null)
                    ? ""
                    : $" (partitionKey='{(check.PartitionKey ?? "*")}', rowKey='{(check.RowKey ?? "*")}')";
                var label = $"Table entities in '{tableName}'{keyLabel} are as expected";
                var table = CosmosTables.FindTable(state, tableName);
                if (table is null)
                {
                    var missingOk = check.Exists == false && check.PartitionKey is null && check.RowKey is null && check.MinCount is null;
                    return Outcome(check, label, missingOk,
                        missingOk
                            ? $"Table '{tableName}' does not exist (as expected)."
                            : $"Table '{tableName}' not found. Create it: floci table create {tableName}.");
                }

                var filtered = table.Entities.Where(e =>
                    (check.PartitionKey is null || string.Equals(e.PartitionKey, check.PartitionKey.Trim(), StringComparison.Ordinal)) &&
                    (check.RowKey is null || string.Equals(e.RowKey, check.RowKey.Trim(), StringComparison.Ordinal))).ToList();
                var problems = new List<string>();
                var hasKeyFilter = check.PartitionKey is not null || check.RowKey is not null;
                if (hasKeyFilter || check.Exists is not null)
                {
                    var expectedExists = check.Exists ?? true;
                    var entityExists = hasKeyFilter ? filtered.Count > 0 : table.Entities.Count > 0;
                    Missing(problems, entityExists == expectedExists,
                        expectedExists
                            ? $"Table entity{keyLabel} not found in table '{table.Name}'. Note the same rowKey under a different partitionKey is a different entity. Upsert it: floci table entity upsert {table.Name} --pk <pk> --rk <rk> --props \"...\"."
                            : $"Table entity{keyLabel} exists in '{table.Name}' but should not.");
                }
                if (check.MinCount is int min)
                    Missing(problems, filtered.Count >= min,
                        $"Table '{table.Name}' has {filtered.Count} matching entit(y/ies){keyLabel}, expected at least {min}.");

                return Outcome(check, label, problems.Count == 0,
                    problems.Count == 0
                        ? $"Table '{table.Name}' has {filtered.Count} matching entit(y/ies) ({table.Entities.Count} total)."
                        : string.Join(" ", problems));
            }

            case "sqlDb":
            {
                var label = $"SQL database '{check.Name}' exists";
                var db = SqlRedis.FindSqlDb(state, check.Name);
                var expectedExists = check.Exists ?? true;
                if (db is null)
                    return Outcome(check, label, !expectedExists,
                        expectedExists
                            ? $"SQL database '{check.Name}' not found on server '{state.Sql.Server}'. Create it: floci sql db create {check.Name} (or CREATE DATABASE via floci sql exec)."
                            : $"SQL database '{check.Name}' does not exist (as expected).");
                if (!expectedExists)
                    return Outcome(check, label, false, $"SQL database '{check.Name}' exists but should not.");
                return Outcome(check, label, true, $"SQL database '{db.Name}' exists on '{state.Sql.Server}' ({db.Tables.Count} table(s)).");
            }

            case "sqlTable":
            {
                var tableName = check.Name ?? check.Table ?? "";
                var label = $"SQL table '{tableName}' exists in database '{check.Db}'";
                var expectedExists = check.Exists ?? true;
                var db = SqlRedis.FindSqlDb(state, check.Db);
                if (db is null)
                    return Outcome(check, label, !expectedExists,
                        expectedExists
                            ? $"SQL database '{check.Db}' not found on server '{state.Sql.Server}'. Create it: floci sql db create {check.Db}."
                            : $"SQL database '{check.Db}' does not exist (as expected).");
                var table = SqlRedis.FindSqlTable(db, tableName);
                if (table is null)
                    return Outcome(check, label, !expectedExists,
                        expectedExists
                            ? $"SQL table '{tableName}' not found in database '{db.Name}'. Create it: floci sql exec \"CREATE TABLE {tableName} (...)\" --db {db.Name}."
                            : $"SQL table '{tableName}' does not exist in '{db.Name}' (as expected).");
                if (!expectedExists)
                    return Outcome(check, label, false, $"SQL table '{tableName}' exists in '{db.Name}' but should not.");
                return Outcome(check, label, true, $"SQL table '{table.Name}' exists in '{db.Name}' ({table.Columns.Count} column(s), {table.Rows.Count} row(s)).");
            }

            case "sqlRows":
            {
                var tableName = check.Table ?? check.Name ?? "";
                var label = $"SQL table '{tableName}' in database '{check.Db}' has the expected rows";
                var expectedExists = check.Exists ?? true;
                var db = SqlRedis.FindSqlDb(state, check.Db);
                if (db is null)
                    return Outcome(check, label, false,
                        $"SQL database '{check.Db}' not found on server '{state.Sql.Server}'. Create it: floci sql db create {check.Db}.");
                var table = SqlRedis.FindSqlTable(db, tableName);
                if (table is null)
                    return Outcome(check, label, !expectedExists && check.MinCount is null,
                        expectedExists
                            ? $"SQL table '{tableName}' not found in database '{db.Name}'. Create it: floci sql exec \"CREATE TABLE {tableName} (...)\" --db {db.Name}."
                            : $"SQL table '{tableName}' does not exist in '{db.Name}' (as expected).");
                var problems = new List<string>();
                if (!expectedExists)
                    problems.Add($"SQL table '{tableName}' exists in '{db.Name}' but should not.");
                if (check.MinCount is int min)
                    Missing(problems, table.Rows.Count >= min,
                        $"SQL table '{table.Name}' in '{db.Name}' has {table.Rows.Count} row(s), expected at least {min}. Insert rows: floci sql exec \"INSERT INTO {table.Name} ...\" --db {db.Name}.");
                return Outcome(check, label, problems.Count == 0,
                    problems.Count == 0
                        ? $"SQL table '{table.Name}' in '{db.Name}' has {table.Rows.Count} row(s)."
                        : string.Join(" ", problems));
            }

            case "redisKey":
            {
                var cacheName = check.Cache;
                var keyName = check.Key ?? check.Name ?? "";
                var label = $"Redis key '{keyName}' is as expected";
                var cache = string.IsNullOrWhiteSpace(cacheName)
                    ? state.Caches.FirstOrDefault()
                    : SqlRedis.FindRedisCache(state, cacheName);
                if (cache is null)
                    return Outcome(check, label, false,
                        string.IsNullOrWhiteSpace(cacheName)
                            ? "No Redis caches exist. Create one: floci redis cache create <name>."
                            : $"Redis cache '{cacheName}' not found. Caches: {(state.Caches.Count == 0 ? "(none)" : string.Join(", ", state.Caches.Select(c => c.Name)))}. Create it: floci redis cache create {cacheName}.");
                SqlRedis.SweepExpired(cache);
                var entry = cache.Keys.FirstOrDefault(k => string.Equals(k.Key, keyName, StringComparison.Ordinal));
                var expectedExists = check.Exists ?? true;
                if (entry is null)
                    return Outcome(check, label,
                        !expectedExists && check.KeyType is null && check.ValueEquals is null,
                        expectedExists
                            ? $"Redis key '{keyName}' not found in cache '{cache.Name}'. Set it: floci redis {cache.Name} SET {keyName} \"...\"."
                            : $"Redis key '{keyName}' is absent from '{cache.Name}' (as expected).");
                var problems = new List<string>();
                if (!expectedExists)
                    problems.Add($"Redis key '{keyName}' exists in '{cache.Name}' but should not.");
                if (check.KeyType is not null)
                    Missing(problems, string.Equals(entry.Type, check.KeyType, StringComparison.OrdinalIgnoreCase),
                        $"Redis key '{keyName}' in '{cache.Name}' is type '{entry.Type}', expected '{check.KeyType}'.");
                if (check.ValueEquals is not null)
                {
                    if (!string.Equals(entry.Type, "string", StringComparison.OrdinalIgnoreCase))
                        problems.Add($"Redis key '{keyName}' in '{cache.Name}' is type '{entry.Type}'; valueEquals only compares string values.");
                    else
                        Missing(problems, string.Equals(entry.StringValue ?? "", check.ValueEquals, StringComparison.Ordinal),
                            $"Redis key '{keyName}' in '{cache.Name}' does not hold the expected string value.");
                }
                return Outcome(check, label, problems.Count == 0,
                    problems.Count == 0
                        ? $"Redis key '{keyName}' exists in '{cache.Name}' (type {entry.Type})."
                        : string.Join(" ", problems));
            }

            case "redisKeys":
            {
                var cacheName = check.Cache;
                var label = "Redis cache holds at least the expected number of keys";
                var cache = string.IsNullOrWhiteSpace(cacheName)
                    ? state.Caches.FirstOrDefault()
                    : SqlRedis.FindRedisCache(state, cacheName);
                if (cache is null)
                    return Outcome(check, label, false,
                        string.IsNullOrWhiteSpace(cacheName)
                            ? "No Redis caches exist. Create one: floci redis cache create <name>."
                            : $"Redis cache '{cacheName}' not found. Create it: floci redis cache create {cacheName}.");
                SqlRedis.SweepExpired(cache);
                var live = cache.Keys.Count;
                var problems = new List<string>();
                if (check.MinCount is int min)
                    Missing(problems, live >= min,
                        $"Redis cache '{cache.Name}' has {live} live key(s), expected at least {min}.");
                return Outcome(check, label, problems.Count == 0,
                    problems.Count == 0
                        ? $"Redis cache '{cache.Name}' has {live} live key(s)."
                        : string.Join(" ", problems));
            }

            default:
                return Outcome(check, $"Check '{check.Type}'", false, $"Unknown check type '{check.Type}'.");
        }
    }

    private static string Display(string? value)
    {
        if (string.IsNullOrEmpty(value)) return "(empty)";
        return value.Length > 48 ? value[..48] + "…" : value;
    }
}

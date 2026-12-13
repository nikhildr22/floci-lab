namespace FlociLab.Api;

/// <summary>Implements the small CLI subset from SPEC §3.3.</summary>
public static class CliRunner
{
    public static (List<string> Lines, int ExitCode) Run(LabState state, string command)
    {
        var lines = new List<string>();
        var tokens = ShellUtil.Tokenize(command ?? "");
        if (tokens.Count == 0) return (lines, 0);

        string Mask(string? s) => LabEngine.Mask(state, s ?? "");

        try
        {
            var head = string.Join(" ", tokens[..Math.Min(5, tokens.Count)]).ToLowerInvariant();

            if (tokens[0].Equals("help", StringComparison.OrdinalIgnoreCase))
            {
                lines.AddRange([
                    "Floci Lab CLI — supported commands:",
                    "",
                    "Apps & functions:",
                    "  floci status                              show the lab environment",
                    "  floci apps                                list function apps",
                    "  floci inspect <app>                       details for one app",
                    "  az functionapp create --name <n> --stack <stack> [--plan Consumption|Premium|Dedicated]",
                    "  az functionapp config appsettings set --name <n> --settings \"K=V\"",
                    "  az functionapp deployment slot swap --name <n> --slot staging --target-slot production",
                    "  az functionapp restart --name <n>",
                    "  az functionapp identity assign --name <n>   assign a managed identity",
                    "  floci function add <app> <name> [--trigger http|timer|queue|blob]",
                    "  floci trigger fire <app> <fn>             fire a timer/queue/blob trigger",
                    "  curl \"<function URL>\"                   invoke a function",
                    "",
                    "Blob storage:",
                    "  floci storage container create <name> [--public-access off|blob|container]",
                    "  floci storage blob upload <container> <blob> \"<content>\"",
                    "  floci storage blob list <container>",
                    "  floci storage blob download <container> <blob>",
                    "  floci storage blob delete <container> <blob>",
                    "",
                    "Service Bus:",
                    "  floci sb queue create <name>",
                    "  floci sb topic create <name> [--subscription <s>]",
                    "  floci sb send <queue|topic> \"<body>\"",
                    "  floci sb receive <queue|topic/sub>",
                    "  floci sb complete <target> <lockToken>",
                    "  floci sb abandon <target> <lockToken>",
                    "  floci sb list",
                    "",
                    "Event Hubs:",
                    "  floci eh create <name> [--partitions n]",
                    "  floci eh send <hub> \"<body>\" [--key <k>]",
                    "  floci eh read <hub> [--group <g>] [--count n]",
                    "  floci eh list",
                    "",
                    "Key Vault:",
                    "  floci kv create <name>",
                    "  floci kv secret set <vault> <name> \"<value>\"",
                    "  floci kv secret show <vault> <name> [--principal <p>]   (needs 'get')",
                    "  floci kv secret list <vault> [--principal <p>]          (needs 'list')",
                    "  floci kv grant <vault> <principal> <get,list,...>",
                ]);
                return (lines, 0);
            }

            if (tokens[0].Equals("floci", StringComparison.OrdinalIgnoreCase) && tokens.Count >= 2)
            {
                switch (tokens[1].ToLowerInvariant())
                {
                    case "status":
                        lines.Add($"Account      {state.Account}");
                        lines.Add($"Endpoint     {state.Endpoint}");
                        lines.Add($"Region       {state.Region}");
                        lines.Add($"Groups       {string.Join(", ", state.Groups.Select(g => $"{g.Name} ({g.Location})"))}");
                        lines.Add($"Storage      {string.Join(", ", state.Storage.Select(s => s.Name))}");
                        lines.Add($"Apps         {state.Apps.Count}");
                        lines.Add($"Blob         {state.Containers.Count} container(s)");
                        lines.Add($"Service Bus  {state.ServiceBus.Queues.Count} queue(s), {state.ServiceBus.Topics.Count} topic(s) in {state.ServiceBus.Namespace}");
                        lines.Add($"Event Hubs   {state.EventHubs.Hubs.Count} hub(s) in {state.EventHubs.Namespace}");
                        lines.Add($"Key Vault    {state.KeyVaults.Count} vault(s)");
                        lines.Add($"Repo         {state.Repo.ProjectDir} ({state.Repo.Framework}, {state.Repo.FunctionName})");
                        if (state.Artifact is { } artifact)
                            lines.Add($"Artifact     {artifact.Id} published={artifact.Published} packaged={artifact.Packaged} rootValid={artifact.RootValid}");
                        else
                            lines.Add("Artifact     (none — run dotnet publish)");
                        lines.Add($"Last run     {state.LastRun?.Id ?? "(none)"} {state.LastRun?.Status ?? ""}");
                        return (lines, 0);

                    case "apps":
                        if (state.Apps.Count == 0)
                        {
                            lines.Add("No function apps yet. Create one: az functionapp create --name hello-lab --stack \"DOTNET-ISOLATED|10.0\"");
                        }
                        else
                        {
                            foreach (var app in state.Apps)
                            {
                                var prod = app.FindSlot("production")?.Deployment;
                                var staging = app.FindSlot("staging")?.Deployment;
                                lines.Add($"{app.Name}  {app.Stack}  {app.Status}  production={(prod is null ? "empty" : $"v{prod.Version}")} staging={(staging is null ? "empty" : $"v{staging.Version}")}");
                            }
                        }
                        return (lines, 0);

                    case "inspect":
                    {
                        var appName = tokens.Count >= 3 ? tokens[2] : "";
                        var app = LabEngine.FindApp(state, appName);
                        if (app is null)
                        {
                            lines.Add($"App '{appName}' not found.");
                            return (lines, 1);
                        }
                        lines.Add($"Name          {app.Name}");
                        lines.Add($"Stack         {app.Stack}");
                        lines.Add($"Runtime       {app.Runtime}");
                        lines.Add($"ScriptRoot    {app.ScriptRoot ?? "(unset)"}");
                        lines.Add($"EffectiveRoot {app.EffectiveScriptRoot ?? "(unset)"}");
                        lines.Add($"Status        {app.Status}");
                        lines.Add("Settings:");
                        if (app.Settings.Count == 0) lines.Add("  (none)");
                        foreach (var (k, v) in app.Settings.OrderBy(kv => kv.Key, StringComparer.OrdinalIgnoreCase))
                            lines.Add($"  {k} = {Mask(v)}");
                        foreach (var slot in app.Slots)
                        {
                            var d = slot.Deployment;
                            lines.Add($"Slot {slot.Name}: {(d is null ? "empty" : $"v{d.Version} ({d.ArtifactId}, compatible={d.Compatible}, source={d.Source})")}");
                        }
                        foreach (var fn in app.Functions)
                            lines.Add($"Function {fn.Name} [{string.Join(",", fn.Methods)}] trigger={fn.Trigger} invocations={fn.Invocations} {state.Endpoint}{fn.Endpoint}");
                        lines.Add($"Plan          {app.Plan}");
                        lines.Add($"Identity      {app.IdentityPrincipalId ?? "(none — az functionapp identity assign --name " + app.Name + ")"}");
                        return (lines, 0);
                    }

                    case "storage":
                    {
                        if (tokens.Count < 4)
                            throw new LabException("Usage: floci storage container create <name> | floci storage blob upload|list|download|delete …");
                        var kind = tokens[2].ToLowerInvariant();
                        var verb = tokens[3].ToLowerInvariant();
                        if (kind == "container" && verb == "create")
                        {
                            var name = tokens.Count >= 5 ? tokens[4] : throw new LabException("Usage: floci storage container create <name> [--public-access off|blob|container]");
                            var container = DataServices.CreateContainer(state, name, ShellUtil.Flag(tokens, "--public-access"));
                            lines.Add($"Created container '{container.Name}' (publicAccess={container.PublicAccess}).");
                            return (lines, 0);
                        }
                        if (kind == "blob" && verb == "upload")
                        {
                            var container = tokens.Count >= 5 ? tokens[4] : throw new LabException("Usage: floci storage blob upload <container> <blob> \"<content>\"");
                            var blobName = tokens.Count >= 6 ? tokens[5] : throw new LabException("Usage: floci storage blob upload <container> <blob> \"<content>\"");
                            var content = ShellUtil.Flag(tokens, "--content") ?? JoinFrom(tokens, 6);
                            if (string.IsNullOrEmpty(content) && ShellUtil.Flag(tokens, "--content") is null && tokens.Count < 7)
                                throw new LabException("Usage: floci storage blob upload <container> <blob> \"<content>\"");
                            var blob = DataServices.UploadBlob(state, container, blobName, content, ShellUtil.Flag(tokens, "--content-type"));
                            lines.Add($"Uploaded blob '{blob.Name}' to container '{container}' ({blob.Size} bytes, {blob.ContentType}).");
                            return (lines, 0);
                        }
                        if (kind == "blob" && verb == "list")
                        {
                            var container = tokens.Count >= 5 ? tokens[4] : throw new LabException("Usage: floci storage blob list <container>");
                            var found = DataServices.FindContainerOrThrow(state, container);
                            lines.Add($"Container '{found.Name}' (publicAccess={found.PublicAccess}):");
                            if (found.Blobs.Count == 0) lines.Add("  (no blobs)");
                            foreach (var b in found.Blobs)
                                lines.Add($"  {b.Name}  {b.Size} bytes  {b.ContentType}  modified {b.LastModified}");
                            return (lines, 0);
                        }
                        if (kind == "blob" && verb == "download")
                        {
                            var container = tokens.Count >= 5 ? tokens[4] : throw new LabException("Usage: floci storage blob download <container> <blob>");
                            var blobName = tokens.Count >= 6 ? tokens[5] : throw new LabException("Usage: floci storage blob download <container> <blob>");
                            lines.Add(Mask(DataServices.GetBlob(state, container, blobName).Content));
                            return (lines, 0);
                        }
                        if (kind == "blob" && verb == "delete")
                        {
                            var container = tokens.Count >= 5 ? tokens[4] : throw new LabException("Usage: floci storage blob delete <container> <blob>");
                            var blobName = tokens.Count >= 6 ? tokens[5] : throw new LabException("Usage: floci storage blob delete <container> <blob>");
                            DataServices.DeleteBlob(state, container, blobName);
                            lines.Add($"Deleted blob '{blobName}' from container '{container}'.");
                            return (lines, 0);
                        }
                        throw new LabException("Usage: floci storage container create <name> | floci storage blob upload|list|download|delete …");
                    }

                    case "sb":
                    {
                        var verb = tokens.Count >= 3 ? tokens[2].ToLowerInvariant() : "";
                        if (verb == "queue" && tokens.Count >= 4 && tokens[3].Equals("create", StringComparison.OrdinalIgnoreCase))
                        {
                            // floci sb queue create <name>
                            if (tokens.Count < 5) throw new LabException("Usage: floci sb queue create <name>");
                            var queue = DataServices.CreateQueue(state, tokens[4]);
                            lines.Add($"Created queue '{queue.Name}' in namespace '{state.ServiceBus.Namespace}'.");
                            return (lines, 0);
                        }
                        if (verb == "topic" && tokens.Count >= 4 && tokens[3].Equals("create", StringComparison.OrdinalIgnoreCase))
                        {
                            // floci sb topic create <name> [--subscription <s>] (repeatable)
                            if (tokens.Count < 5) throw new LabException("Usage: floci sb topic create <name> [--subscription <s>]");
                            var topic = DataServices.CreateTopic(state, tokens[4], FlagValues(tokens, "--subscription"));
                            lines.Add($"Created topic '{topic.Name}' (subscriptions: {string.Join(", ", topic.Subscriptions.Select(s => s.Name))}).");
                            return (lines, 0);
                        }
                        if (verb == "send")
                        {
                            if (tokens.Count < 4) throw new LabException("Usage: floci sb send <queue|topic> \"<body>\"");
                            var target = tokens[3];
                            var body = JoinFrom(tokens, 4);
                            if (DataServices.FindTopic(state, target) is not null)
                            {
                                var copies = DataServices.SendToTopic(state, target, body);
                                lines.Add($"Sent to topic '{target}' ({copies.Count} subscription copies: {string.Join(", ", copies.Select(c => c.Id))}).");
                            }
                            else
                            {
                                var message = DataServices.SendToQueue(state, target, body);
                                lines.Add($"Sent {message.Id} to queue '{target}': {Mask(message.Body)}");
                            }
                            return (lines, 0);
                        }
                        if (verb == "receive")
                        {
                            if (tokens.Count < 4) throw new LabException("Usage: floci sb receive <queue|topic/sub>");
                            var received = DataServices.ReceiveTarget(state, tokens[3], 1);
                            if (received.Count == 0)
                                lines.Add($"No messages available on '{tokens[3]}'.");
                            foreach (var m in received)
                                lines.Add($"Received {m.Id}: {Mask(m.Body)} (lockToken={m.LockToken}, deliveryCount={m.DeliveryCount}, lockedBy={m.LockedBy})");
                            return (lines, 0);
                        }
                        if (verb is "complete" or "abandon")
                        {
                            if (tokens.Count < 5) throw new LabException($"Usage: floci sb {verb} <target> <lockToken>");
                            if (verb == "complete")
                            {
                                var done = DataServices.CompleteTarget(state, tokens[3], tokens[4]);
                                lines.Add($"Completed {done.Id} on '{tokens[3]}'.");
                            }
                            else
                            {
                                var (message, dead) = DataServices.AbandonTarget(state, tokens[3], tokens[4]);
                                lines.Add(dead
                                    ? $"Dead-lettered {message.Id} on '{tokens[3]}' (deliveryCount={message.DeliveryCount} >= {DataServices.DeadLetterThreshold}): {Mask(message.Body)}"
                                    : $"Abandoned {message.Id} on '{tokens[3]}'; it is available again (deliveryCount={message.DeliveryCount}).");
                            }
                            return (lines, 0);
                        }
                        if (verb == "list")
                        {
                            lines.Add($"Service Bus namespace '{state.ServiceBus.Namespace}':");
                            foreach (var q in state.ServiceBus.Queues)
                                lines.Add($"  queue   {q.Name}  messages={q.Messages.Count} deadLetters={q.DeadLetters.Count}");
                            foreach (var t in state.ServiceBus.Topics)
                            {
                                lines.Add($"  topic   {t.Name}");
                                foreach (var s in t.Subscriptions)
                                    lines.Add($"    subscription {s.Name}  messages={s.Messages.Count} deadLetters={s.DeadLetters.Count}");
                            }
                            if (state.ServiceBus.Queues.Count == 0 && state.ServiceBus.Topics.Count == 0)
                                lines.Add("  (no queues or topics yet)");
                            return (lines, 0);
                        }
                        throw new LabException("Usage: floci sb queue|topic create … | floci sb send|receive|complete|abandon|list …");
                    }

                    case "eh":
                    {
                        var verb = tokens.Count >= 3 ? tokens[2].ToLowerInvariant() : "";
                        if (verb == "create")
                        {
                            if (tokens.Count < 4) throw new LabException("Usage: floci eh create <name> [--partitions n]");
                            int? partitions = null;
                            if (ShellUtil.Flag(tokens, "--partitions") is { } pText)
                            {
                                if (!int.TryParse(pText, out var parsed)) throw new LabException($"--partitions must be a number (got '{pText}').");
                                partitions = parsed;
                            }
                            var hub = DataServices.CreateHub(state, tokens[3], partitions);
                            lines.Add($"Created event hub '{hub.Name}' ({hub.Partitions} partition(s)) in namespace '{state.EventHubs.Namespace}'.");
                            return (lines, 0);
                        }
                        if (verb == "send")
                        {
                            if (tokens.Count < 4) throw new LabException("Usage: floci eh send <hub> \"<body>\" [--key <k>]");
                            var hubName = tokens[3];
                            var key = ShellUtil.Flag(tokens, "--key");
                            var body = JoinFrom(tokens, 4);
                            var evt = DataServices.SendEvent(state, hubName, body, key);
                            lines.Add($"Sent event to hub '{hubName}' partition {evt.Partition} offset {evt.Offset}: {Mask(evt.Body)}");
                            return (lines, 0);
                        }
                        if (verb == "read")
                        {
                            if (tokens.Count < 4) throw new LabException("Usage: floci eh read <hub> [--group <g>] [--count n]");
                            var group = ShellUtil.Flag(tokens, "--group") ?? "$Default";
                            var count = 10;
                            if (ShellUtil.Flag(tokens, "--count") is { } cText)
                            {
                                if (!int.TryParse(cText, out count)) throw new LabException($"--count must be a number (got '{cText}').");
                            }
                            var (events, nextOffset) = DataServices.ReadEvents(state, tokens[3], group, count);
                            if (events.Count == 0)
                                lines.Add($"No events available on '{tokens[3]}' for group '{group}'.");
                            foreach (var e in events)
                                lines.Add($"[{e.Partition}/{e.Offset}] {Mask(e.Body)}");
                            lines.Add($"Next offset for group '{group}': {nextOffset}");
                            return (lines, 0);
                        }
                        if (verb == "list")
                        {
                            lines.Add($"Event Hubs namespace '{state.EventHubs.Namespace}':");
                            if (state.EventHubs.Hubs.Count == 0) lines.Add("  (no hubs yet)");
                            foreach (var h in state.EventHubs.Hubs)
                                lines.Add($"  {h.Name}  partitions={h.Partitions} events={h.Events.Count}");
                            return (lines, 0);
                        }
                        throw new LabException("Usage: floci eh create|send|read|list …");
                    }

                    case "kv":
                    {
                        var verb = tokens.Count >= 3 ? tokens[2].ToLowerInvariant() : "";
                        if (verb == "create")
                        {
                            if (tokens.Count < 4) throw new LabException("Usage: floci kv create <name>");
                            var vault = DataServices.CreateVault(state, tokens[3]);
                            lines.Add($"Created key vault '{vault.Name}' ({vault.VaultUri}).");
                            return (lines, 0);
                        }
                        if (verb == "secret" && tokens.Count >= 4)
                        {
                            var action = tokens[3].ToLowerInvariant();
                            if (action == "set")
                            {
                                if (tokens.Count < 6) throw new LabException("Usage: floci kv secret set <vault> <name> \"<value>\"");
                                var value = ShellUtil.Flag(tokens, "--value") ?? JoinFrom(tokens, 6);
                                var secret = DataServices.SetSecret(state, tokens[4], tokens[5], value);
                                lines.Add($"Set secret '{secret.Name}' on vault '{tokens[4]}' (version {secret.Version}, preview {Mask(secret.Preview)}).");
                                return (lines, 0);
                            }
                            if (action == "show")
                            {
                                if (tokens.Count < 6) throw new LabException("Usage: floci kv secret show <vault> <name> [--principal <p>]");
                                var principal = ShellUtil.Flag(tokens, "--principal") ?? "you";
                                var secret = DataServices.ShowSecret(state, tokens[4], tokens[5], principal);
                                /* Authorized show prints the real value — that is the point of the command. */
                                lines.Add(secret.Value);
                                return (lines, 0);
                            }
                            if (action == "list")
                            {
                                if (tokens.Count < 5) throw new LabException("Usage: floci kv secret list <vault> [--principal <p>]");
                                var principal = ShellUtil.Flag(tokens, "--principal") ?? "you";
                                var names = DataServices.ListSecretNames(state, tokens[4], principal);
                                lines.Add(names.Count == 0 ? "(no secrets)" : string.Join(", ", names));
                                return (lines, 0);
                            }
                        }
                        if (verb == "grant")
                        {
                            if (tokens.Count < 6) throw new LabException("Usage: floci kv grant <vault> <principal> <get,list,...>");
                            var policy = DataServices.GrantAccess(state, tokens[3], tokens[4], [tokens[5]]);
                            lines.Add($"Granted '{string.Join(",", policy.Permissions)}' on vault '{tokens[3]}' to principal '{policy.Principal}'.");
                            return (lines, 0);
                        }
                        throw new LabException("Usage: floci kv create <name> | floci kv secret set|show|list … | floci kv grant <vault> <principal> <perms>");
                    }

                    case "function":
                    {
                        if (tokens.Count >= 5 && tokens[2].Equals("add", StringComparison.OrdinalIgnoreCase))
                        {
                            var methodsText = ShellUtil.Flag(tokens, "--methods");
                            var methods = methodsText?.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
                            var function = LabEngine.AddFunction(state, tokens[3], tokens[4], methods, ShellUtil.Flag(tokens, "--trigger"));
                            lines.Add($"Added {function.Trigger}-triggered function '{function.Name}' to '{tokens[3]}' ({function.Endpoint}).");
                            return (lines, 0);
                        }
                        throw new LabException("Usage: floci function add <app> <name> [--trigger http|timer|queue|blob]");
                    }

                    case "trigger":
                    {
                        if (tokens.Count >= 5 && tokens[2].Equals("fire", StringComparison.OrdinalIgnoreCase))
                        {
                            var result = LabEngine.FireTrigger(state, tokens[3], tokens[4]);
                            lines.Add(result.Body);
                            lines.Add($"Invocations: {result.Invocations}");
                            return (lines, result.Status is >= 200 and < 300 ? 0 : 1);
                        }
                        throw new LabException("Usage: floci trigger fire <app> <fn>");
                    }
                }
            }

            if (head.StartsWith("az functionapp create", StringComparison.OrdinalIgnoreCase))
            {
                var name = ShellUtil.Flag(tokens, "--name") ?? throw new LabException("--name is required.");
                var stack = ShellUtil.Flag(tokens, "--stack") ?? throw new LabException("--stack is required, e.g. --stack \"DOTNET-ISOLATED|10.0\"");
                var runtime = ShellUtil.Flag(tokens, "--runtime");
                var scriptRoot = ShellUtil.Flag(tokens, "--script-root") ?? ShellUtil.Flag(tokens, "--scriptRoot");
                var plan = ShellUtil.Flag(tokens, "--plan");
                var app = LabEngine.CreateApp(state, name, stack, runtime, scriptRoot, null, null, plan);
                lines.Add($"Created function app '{app.Name}' ({app.Stack}, runtime {app.Runtime}).");
                lines.Add($"Endpoints: {state.Endpoint}{app.Functions.FirstOrDefault()?.Endpoint}");
                return (lines, 0);
            }

            if (head.StartsWith("az functionapp config appsettings set", StringComparison.OrdinalIgnoreCase))
            {
                var name = ShellUtil.Flag(tokens, "--name") ?? throw new LabException("--name is required.");
                var settingsText = ShellUtil.Flag(tokens, "--settings") ?? throw new LabException("--settings \"KEY=VALUE\" is required.");
                var settings = ShellUtil.ParseSettings(settingsText);
                if (settings.Count == 0)
                {
                    lines.Add("No KEY=VALUE pairs found in --settings.");
                    return (lines, 1);
                }
                foreach (var (k, v) in settings)
                {
                    LabEngine.SetSetting(state, name, k, v);
                    lines.Add($"Set {k} on '{name}'.");
                }
                return (lines, 0);
            }

            if (head.StartsWith("az functionapp deployment slot swap", StringComparison.OrdinalIgnoreCase))
            {
                var name = ShellUtil.Flag(tokens, "--name") ?? throw new LabException("--name is required.");
                var slot = ShellUtil.Flag(tokens, "--slot") ?? "staging";
                var target = ShellUtil.Flag(tokens, "--target-slot") ?? "production";
                var record = LabEngine.Swap(state, name, slot, target);
                lines.Add($"Swapped '{record.App}': {record.Source} → {record.Target} (v{record.FromVersion} → v{record.ToVersion}).");
                return (lines, 0);
            }

            if (head.StartsWith("az functionapp identity assign", StringComparison.OrdinalIgnoreCase))
            {
                var name = ShellUtil.Flag(tokens, "--name") ?? throw new LabException("--name is required.");
                var principal = LabEngine.AssignIdentity(state, name);
                lines.Add($"Assigned managed identity to '{name}' (principal {principal}).");
                return (lines, 0);
            }

            if (head.StartsWith("az functionapp restart", StringComparison.OrdinalIgnoreCase))
            {
                var name = ShellUtil.Flag(tokens, "--name") ?? throw new LabException("--name is required.");
                LabEngine.UpdateApp(state, name, null, null, "running");
                lines.Add($"Restarted '{name}'.");
                return (lines, 0);
            }

            if (tokens[0].Equals("curl", StringComparison.OrdinalIgnoreCase))
            {
                var url = ShellUtil.Url(tokens);
                if (url is null)
                {
                    lines.Add("curl: no URL found. Example: curl \"http://localhost:4577/devstoreaccount1-functions/api/hello-lab/HelloHttp?name=CLI\"");
                    return (lines, 1);
                }
                if (!ShellUtil.TryParseFunctionUrl(url, out var app, out var fn, out var name, out var slot))
                {
                    lines.Add($"curl: could not parse '{url}' as a function URL.");
                    return (lines, 1);
                }
                var result = LabEngine.Invoke(state, app, fn, name, slot);
                lines.Add($"HTTP {result.Status}");
                lines.Add(result.Body);
                return (lines, result.Status is >= 200 and < 300 ? 0 : 1);
            }

            lines.Add($"Unknown command: {Mask(command)}");
            lines.Add("Type 'help' to see the supported subset.");
            return (lines, 1);
        }
        catch (LabException ex)
        {
            lines.Add(Mask(ex.Message));
            return (lines, 1);
        }
    }

    /// <summary>Collects every occurrence of a repeatable flag, e.g. --subscription a --subscription b.</summary>
    private static List<string> FlagValues(IReadOnlyList<string> tokens, string name)
    {
        var values = new List<string>();
        for (var i = 0; i < tokens.Count; i++)
        {
            var t = tokens[i];
            if (t.Equals(name, StringComparison.OrdinalIgnoreCase) && i + 1 < tokens.Count)
                values.Add(tokens[++i]);
            else if (t.StartsWith(name + "=", StringComparison.OrdinalIgnoreCase))
                values.Add(t[(name.Length + 1)..]);
        }
        return values;
    }

    /// <summary>
    /// Joins positional tokens from <paramref name="startIndex"/> onward, skipping
    /// --flag pairs. Used for quoted message bodies / blob content / secret values
    /// that may arrive as several tokens when unquoted.
    /// </summary>
    private static string JoinFrom(IReadOnlyList<string> tokens, int startIndex)
    {
        var parts = new List<string>();
        for (var i = startIndex; i < tokens.Count; i++)
        {
            var t = tokens[i];
            if (t.StartsWith("--", StringComparison.Ordinal))
            {
                if (!t.Contains('=') && i + 1 < tokens.Count) i++; /* skip the flag value */
                continue;
            }
            parts.Add(t);
        }
        return string.Join(" ", parts);
    }
}

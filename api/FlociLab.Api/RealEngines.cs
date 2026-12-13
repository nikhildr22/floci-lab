using System.Collections.Concurrent;
using System.Diagnostics;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Xml.Linq;
using Azure.Messaging.EventHubs;
using Azure.Messaging.EventHubs.Consumer;
using Azure.Messaging.EventHubs.Producer;
using Azure.Messaging.ServiceBus;

namespace FlociLab.Api;

/// <summary>
/// Real-mode bridge (SPEC §10): talks to the actual floci-az emulator on
/// http://localhost:4577 (env FLOCI_AZ_URL). PostgreSQL/MySQL/SQL/Redis become
/// Docker containers — queries run via `docker exec`; Service Bus / Event Hubs
/// data planes run over AMQP (Azure.Messaging.* SDKs) when the emulator's
/// Artemis sidecars are up. When a sidecar is down (mocked mode) the data
/// endpoints return 503 naming the exact container env vars to set — never a
/// fake success.
/// </summary>
public static class RealEngines
{
    private const string Account = "devstoreaccount1";
    private const string Subscription = "00000000-0000-0000-0000-000000000001";
    private const string ResourceGroup = "rg-floci-lab";

    private static string Base =>
        (Environment.GetEnvironmentVariable("FLOCI_AZ_URL") ?? "http://localhost:4577").TrimEnd('/');

    private static string ArmBase =>
        $"{Base}/subscriptions/{Subscription}/resourceGroups/{ResourceGroup}/providers";

    private static readonly HttpClient Http = new() { Timeout = Timeout.InfiniteTimeSpan };

    private static volatile bool _rgEnsured;

    /* Server admin credentials remembered at create time (keyed "pg:{name}" etc.).
       Queries fall back to the container's own env when the API restarted. */
    private static readonly ConcurrentDictionary<string, (string User, string Password)> Creds = new(StringComparer.OrdinalIgnoreCase);

    /* Service Bus peek-lock receivers held server-side until settle (lockToken → held). */
    private sealed record HeldMessage(ServiceBusReceiver Receiver, ServiceBusReceivedMessage Message);
    private static readonly ConcurrentDictionary<string, HeldMessage> Held = new();

    private static readonly ConcurrentDictionary<int, ServiceBusClient> SbClients = new();

    /* Event Hub entities are declared when a namespace is created/updated
       (PUT /{account}-eventhub/namespaces/{ns} {entities:"h1:4,h2:2"}); there is
       no per-hub CRUD or list endpoint, so hubs created via this API are tracked here. */
    private static readonly ConcurrentDictionary<string, ConcurrentDictionary<string, int>> EhHubs = new(StringComparer.OrdinalIgnoreCase);

    private const string SbGuidance =
        "AMQP sidecar not running (service mocked). Set FLOCI_AZ_SERVICES_SERVICE_BUS_MOCKED=false " +
        "and FLOCI_AZ_SERVICES_SERVICE_BUS_START_ON_BOOT=true on floci-az (AMQP ports " +
        "FLOCI_AZ_SERVICES_SERVICE_BUS_AMQP_PORT=5673 / FLOCI_AZ_SERVICES_SERVICE_BUS_AMQP_TLS_PORT=5674) " +
        "and recreate the container.";

    private const string EhGuidance =
        "Event Hubs AMQP sidecar not running. Create a namespace (PUT /devstoreaccount1-eventhub/namespaces/{ns} " +
        "starts its Artemis broker on FLOCI_AZ_SERVICES_EVENT_HUB_AMQP_PORT=5672; set " +
        "FLOCI_AZ_SERVICES_EVENT_HUB_ENABLED=true and optionally " +
        "FLOCI_AZ_SERVICES_EVENT_HUB_DEFAULT_NAMESPACE / FLOCI_AZ_SERVICES_EVENT_HUB_ENTITIES) " +
        "on floci-az and recreate the container if needed.";

    private const string SqlGuidance =
        "Azure SQL data plane is disabled (provider=none; /connect returns DataPlaneNotEnabled). " +
        "Set FLOCI_AZ_SERVICES_SQL_DATA_PLANE_PROVIDER=managed (or FLOCI_AZ_SERVICES_SQL_MOCKED=false) " +
        "and FLOCI_AZ_SERVICES_SQL_ACCEPT_EULA=Y on floci-az and recreate the container. " +
        "Note the default mcr.microsoft.com/mssql/server image is x86_64-only (ARM64 hosts need an alternative image).";

    /* ------------------------------------------------------------- DTOs */

    public sealed class CreateDbServerRequest
    {
        public string? Name { get; set; }
        public string? AdminUser { get; set; }
        public string? AdminPassword { get; set; }
        public string? Version { get; set; }
    }

    public sealed class QueryRequest
    {
        public string? Sql { get; set; }
        public string? Database { get; set; }
    }

    public sealed class CreateNameRequest
    {
        public string? Name { get; set; }
        public int? Partitions { get; set; }
        public string[]? Subscriptions { get; set; }
    }

    public sealed class CreateDatabaseRequest
    {
        public string? Name { get; set; }
    }

    public sealed class SendBodyRequest
    {
        public string? Body { get; set; }
        public string? PartitionKey { get; set; }
    }

    public sealed class PeekRequest
    {
        public int? Max { get; set; }
        public int? Count { get; set; }
    }

    public sealed class LockTokenRequest
    {
        public string? LockToken { get; set; }
    }

    public sealed class RedisExecRequest
    {
        public string? Command { get; set; }
    }

    public sealed class EhReadRequest
    {
        public int? Count { get; set; }
    }

    /* ------------------------------------------------- pure helpers (tested) */

    /// <summary>Splits a redis-cli command line respecting quotes (delegates to ShellUtil.Tokenize).</summary>
    public static List<string> SplitCommand(string command) => ShellUtil.Tokenize(command ?? "");

    public static string BuildPostgresBody(string adminUser, string adminPassword, string version) =>
        new JsonObject
        {
            ["location"] = "eastus",
            ["sku"] = new JsonObject { ["name"] = "Standard_B1ms", ["tier"] = "Burstable" },
            ["properties"] = new JsonObject
            {
                ["administratorLogin"] = adminUser,
                ["administratorLoginPassword"] = adminPassword,
                ["version"] = version,
                ["storage"] = new JsonObject { ["storageSizeGB"] = 32 },
            },
        }.ToJsonString();

    public static string BuildMysqlBody(string adminUser, string adminPassword, string version) =>
        new JsonObject
        {
            ["location"] = "eastus",
            ["sku"] = new JsonObject { ["name"] = "Standard_B1ms", ["tier"] = "Burstable" },
            ["properties"] = new JsonObject
            {
                ["administratorLogin"] = adminUser,
                ["administratorLoginPassword"] = adminPassword,
                ["version"] = version,
                ["storage"] = new JsonObject { ["storageSizeGB"] = 32 },
            },
        }.ToJsonString();

    public static string BuildSqlServerBody(string adminUser, string adminPassword) =>
        new JsonObject
        {
            ["location"] = "eastus",
            ["properties"] = new JsonObject
            {
                ["administratorLogin"] = adminUser,
                ["administratorLoginPassword"] = adminPassword,
            },
        }.ToJsonString();

    public static string BuildRedisBody() =>
        new JsonObject
        {
            ["location"] = "eastus",
            ["sku"] = new JsonObject { ["name"] = "Basic", ["family"] = "C", ["capacity"] = 0 },
            ["properties"] = new JsonObject
            {
                ["enableNonTlsPort"] = true,
                ["enableNonSslPort"] = true,
            },
        }.ToJsonString();

    private static readonly XNamespace AtomNs = "http://www.w3.org/2005/Atom";
    private static readonly XNamespace SbNs = "http://schemas.microsoft.com/netservices/2011/06/servicebus";

    private static string AtomEntry(string elementName, params XElement[] children) =>
        new XDocument(
            new XElement(AtomNs + "entry",
                new XElement(AtomNs + "content",
                    new XAttribute("type", "application/xml"),
                    new XElement(SbNs + elementName, children))))
            .ToString();

    public static string BuildAtomQueueXml() => AtomEntry("QueueDescription",
        new XElement(SbNs + "LockDuration", "PT30S"),
        new XElement(SbNs + "RequiresDuplicateDetection", "false"),
        new XElement(SbNs + "MaxDeliveryCount", "10"),
        new XElement(SbNs + "DefaultMessageTimeToLive", "P14D"));

    public static string BuildAtomTopicXml() => AtomEntry("TopicDescription",
        new XElement(SbNs + "RequiresDuplicateDetection", "false"),
        new XElement(SbNs + "DefaultMessageTimeToLive", "P14D"),
        new XElement(SbNs + "MaxSizeInMegabytes", "1024"));

    public static string BuildAtomSubscriptionXml() => AtomEntry("SubscriptionDescription",
        new XElement(SbNs + "LockDuration", "PT30S"),
        new XElement(SbNs + "RequiresSession", "false"),
        new XElement(SbNs + "DefaultMessageTimeToLive", "P14D"),
        new XElement(SbNs + "DeadLetteringOnMessageExpiration", "false"),
        new XElement(SbNs + "MaxDeliveryCount", "10"));

    public sealed record AtomEntity(string Name, int? MessageCount, int? ActiveMessageCount);

    /// <summary>Parses an Atom management feed ($Resources/queues|topics|subscriptions) into name/count rows.</summary>
    public static List<AtomEntity> ParseAtomFeed(string xml)
    {
        var result = new List<AtomEntity>();
        if (string.IsNullOrWhiteSpace(xml)) return result;
        var doc = XDocument.Parse(xml);
        foreach (var entry in doc.Descendants().Where(e => e.Name.LocalName == "entry"))
        {
            var title = entry.Elements().FirstOrDefault(e => e.Name.LocalName == "title")?.Value?.Trim();
            if (string.IsNullOrEmpty(title)) continue;
            int? ReadInt(string local) =>
                int.TryParse(entry.Descendants().FirstOrDefault(e => e.Name.LocalName == local)?.Value, out var v) ? v : null;
            result.Add(new AtomEntity(title, ReadInt("MessageCount"), ReadInt("ActiveMessageCount")));
        }
        return result;
    }

    /// <summary>Extracts properties.provisioningState / properties.state / status / error.code from an ARM body.</summary>
    public static string? ParseProvisioningState(string? body) =>
        JsonGet(TryParseJson(body), "properties", "provisioningState")
        ?? JsonGet(TryParseJson(body), "properties", "state")
        ?? JsonGet(TryParseJson(body), "status");

    public static string BuildEhEntitiesCsv(IEnumerable<KeyValuePair<string, int>> hubs) =>
        string.Join(",", hubs.Select(kv => $"{kv.Key}:{kv.Value}"));

    /* ------------------------------------------------------- http / arm plumbing */

    private sealed record HttpResult(int Status, string Body, string? Location);

    private static async Task<HttpResult> SendAsync(string method, string url, string? body, int timeoutSec, string? contentType = null)
    {
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(timeoutSec));
        using var req = new HttpRequestMessage(new HttpMethod(method), url);
        if (body != null)
        {
            if (contentType != null && contentType.Contains(';'))
            {
                /* e.g. "application/atom+xml;type=entry;charset=utf-8" — the type=entry
                   parameter is unquoted, which StringContent's parser rejects. */
                req.Content = new StringContent(body, Encoding.UTF8);
                req.Content.Headers.Remove("Content-Type");
                req.Content.Headers.TryAddWithoutValidation("Content-Type", contentType);
            }
            else
            {
                req.Content = new StringContent(body, Encoding.UTF8, contentType ?? "application/json");
            }
        }
        using var resp = await Http.SendAsync(req, cts.Token);
        var text = await resp.Content.ReadAsStringAsync(cts.Token);
        return new HttpResult((int)resp.StatusCode, text, resp.Headers.Location?.ToString());
    }

    private static async Task<bool> EnsureRgAsync()
    {
        if (_rgEnsured) return true;
        var r = await SendAsync("PUT",
            $"{Base}/subscriptions/{Subscription}/resourceGroups/{ResourceGroup}?api-version=2024-03-01",
            "{\"location\":\"eastus\"}", 30);
        _rgEnsured = r.Status is >= 200 and < 300;
        return _rgEnsured;
    }

    /// <summary>Polls an ARM GET until provisioningState settles (Succeeded/Ready/Active or Failed:*). Returns last body.</summary>
    private static async Task<(int Status, string Body, string? State)> PollArmAsync(string getUrl, int timeoutSec)
    {
        var deadline = DateTime.UtcNow.AddSeconds(timeoutSec);
        var lastStatus = 0;
        var lastBody = "";
        string? state = null;
        while (true)
        {
            var r = await SendAsync("GET", getUrl, null, 30);
            lastStatus = r.Status;
            lastBody = r.Body;
            state = ParseProvisioningState(r.Body);
            if (r.Status is >= 200 and < 300 &&
                (state is "Succeeded" or "Ready" or "Active" or "Enabled" ||
                 (state == null && ParseProvisioningState(r.Body) == null && r.Status == 200 && deadline < DateTime.UtcNow.AddSeconds(1))))
                return (r.Status, r.Body, state);
            if (state is "Failed" or "Canceled" or "Cancelled")
                return (502, r.Body, state);
            if (DateTime.UtcNow >= deadline)
                return (lastStatus, lastBody, state);
            await Task.Delay(2000);
        }
    }

    private static JsonNode? TryParseJson(string? text)
    {
        if (string.IsNullOrWhiteSpace(text)) return null;
        try { return JsonNode.Parse(text); } catch { return null; }
    }

    private static string? JsonGet(JsonNode? node, params string[] path)
    {
        var cur = node;
        foreach (var seg in path)
        {
            if (cur is not JsonObject obj) return null;
            if (!obj.TryGetPropertyValue(seg, out cur)) return null;
        }
        return cur is JsonValue v && v.TryGetValue<string>(out var s) ? s : cur?.ToJsonString();
    }

    private static string Excerpt(string? text, int max = 800)
    {
        if (string.IsNullOrEmpty(text)) return "";
        var t = text.Trim();
        return t.Length <= max ? t : t[..max] + "…";
    }

    private static IResult Err(int status, string error, string? code = null, params (string Key, object? Value)[] extra)
    {
        var obj = new JsonObject { ["error"] = error };
        if (code != null) obj["code"] = code;
        foreach (var (k, v) in extra)
            obj[k] = v == null ? null : JsonSerializer.SerializeToNode(v, new JsonSerializerOptions { PropertyNamingPolicy = JsonNamingPolicy.CamelCase });
        return Results.Json(obj, statusCode: status);
    }

    private static async Task<IResult> Guard(Func<Task<IResult>> body, string what)
    {
        try { return await body(); }
        catch (Exception ex) { return Err(502, $"{what} failed: {ex.GetType().Name}: {ex.Message}", "upstream_error"); }
    }

    private static IResult Passthrough(HttpResult r, string what) =>
        r.Status is >= 200 and < 300
            ? Results.Content(r.Body, "application/json", statusCode: r.Status)
            : Err(r.Status >= 400 ? r.Status : 502, $"{what} failed (HTTP {r.Status}): {Excerpt(r.Body)}", "upstream_error");

    private static string lines2raw(string stdout) => stdout.TrimEnd('\r', '\n');

    private static string[] raw2lines(string raw) =>
        raw.Length == 0 ? [] : raw.Split('\n').Select(l => l.TrimEnd('\r')).ToArray();

    /* ------------------------------------------------------------ docker plumbing */

    private static async Task<(int ExitCode, string Stdout, string Stderr)> RunProcessAsync(
        string file, IReadOnlyList<string> args, int timeoutSec, IReadOnlyDictionary<string, string>? env = null)
    {
        var psi = new ProcessStartInfo
        {
            FileName = file,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
        };
        foreach (var a in args) psi.ArgumentList.Add(a);
        if (env != null)
            foreach (var (k, v) in env) psi.Environment[k] = v;

        using var proc = new Process { StartInfo = psi };
        proc.Start();
        var outTask = proc.StandardOutput.ReadToEndAsync();
        var errTask = proc.StandardError.ReadToEndAsync();
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(timeoutSec));
        try
        {
            await proc.WaitForExitAsync(cts.Token);
        }
        catch (OperationCanceledException)
        {
            try { proc.Kill(entireProcessTree: true); } catch { /* already gone */ }
            try { await proc.WaitForExitAsync(); } catch { /* ignore */ }
            return (-1, await outTask, (await errTask) + $"\n(timed out after {timeoutSec}s)");
        }
        return (proc.ExitCode, await outTask, await errTask);
    }

    private static async Task<List<string>> DockerPsNamesAsync()
    {
        var (exit, stdout, _) = await RunProcessAsync("docker", ["ps", "--format", "{{.Names}}"], 15);
        if (exit != 0) return [];
        return stdout.Split('\n').Select(l => l.Trim()).Where(l => l.Length > 0).ToList();
    }

    /// <summary>Exact container-name candidates first, then substring match over `docker ps` names.</summary>
    private static async Task<string?> FindContainerAsync(IReadOnlyList<string> exactCandidates, params string[] substrings)
    {
        var names = await DockerPsNamesAsync();
        foreach (var cand in exactCandidates)
            if (names.Contains(cand, StringComparer.OrdinalIgnoreCase)) return cand;
        foreach (var n in names)
            if (substrings.Any(s => !string.IsNullOrEmpty(s) && n.Contains(s, StringComparison.OrdinalIgnoreCase))) return n;
        return null;
    }

    private static async Task<Dictionary<string, string>> ContainerEnvAsync(string container)
    {
        var (exit, stdout, _) = await RunProcessAsync("docker", ["exec", container, "env"], 15);
        var env = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        if (exit != 0) return env;
        foreach (var line in stdout.Split('\n'))
        {
            var idx = line.IndexOf('=');
            if (idx > 0) env[line[..idx].Trim()] = line[(idx + 1)..].TrimEnd('\r');
        }
        return env;
    }

    private static (string User, string Password) ResolveCreds(string key, string containerEnvUserKey,
        string[] passwordEnvKeys, string fallbackUser, Dictionary<string, string> env)
    {
        if (Creds.TryGetValue(key, out var remembered)) return remembered;
        var user = env.TryGetValue(containerEnvUserKey, out var u) && u.Length > 0 ? u : fallbackUser;
        var pwd = "";
        foreach (var k in passwordEnvKeys)
            if (env.TryGetValue(k, out var p) && p.Length > 0) { pwd = p; break; }
        return (user, pwd);
    }

    private static async Task<bool> TcpOpenAsync(string host, int port, int timeoutSec)
    {
        try
        {
            using var client = new TcpClient();
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(timeoutSec));
            await client.ConnectAsync(host, port, cts.Token);
            return true;
        }
        catch { return false; }
    }

    private static string AmqpConnStr(int port) =>
        $"Endpoint=sb://localhost:{port};SharedAccessKeyName=RootManageSharedAccessKey;SharedAccessKey=devkey;UseDevelopmentEmulator=true;";

    /* ============================================================== mapping */

    public static void MapRealEngines(WebApplication app)
    {
        /* ------------------------------------------------ PostgreSQL */
        app.MapPost("/api/real/postgres/servers", (CreateDbServerRequest? req) => Guard(async () =>
        {
            var name = req?.Name?.Trim() ?? "";
            var user = req?.AdminUser?.Trim() ?? "";
            var pwd = req?.AdminPassword ?? "";
            if (name.Length == 0 || user.Length == 0 || pwd.Length == 0)
                return Err(400, "name, adminUser and adminPassword are required.");
            await EnsureRgAsync();
            var url = $"{ArmBase}/Microsoft.DBforPostgreSQL/flexibleServers/{name}?api-version=2025-08-01";
            var r = await SendAsync("PUT", url, BuildPostgresBody(user, pwd, req?.Version ?? "16"), 300);
            if (r.Status is < 200 or >= 300)
                return Err(r.Status >= 400 ? r.Status : 502, $"PostgreSQL server create failed (HTTP {r.Status}): {Excerpt(r.Body)}", "arm_error");
            Creds[$"pg:{name}"] = (user, pwd);
            var (status, body, state) = await PollArmAsync(url, 300);
            if (state is "Failed" or "Canceled" or "Cancelled")
                return Err(502, $"PostgreSQL server '{name}' provisioning failed: {Excerpt(body)}", "provisioning_failed");
            return Results.Json(new
            {
                name,
                provisioningState = state ?? ParseProvisioningState(body),
                statusCode = status,
                server = TryParseJson(body),
                excerpt = Excerpt(body, 1200),
            }, statusCode: 201);
        }, "PostgreSQL create"));

        app.MapGet("/api/real/postgres/servers", () => Guard(async () =>
        {
            await EnsureRgAsync();
            var r = await SendAsync("GET",
                $"{ArmBase}/Microsoft.DBforPostgreSQL/flexibleServers?api-version=2025-08-01", null, 30);
            return Passthrough(r, "PostgreSQL list");
        }, "PostgreSQL list"));

        app.MapGet("/api/real/postgres/servers/{name}/connect", (string name) => Guard(async () =>
        {
            var r = await SendAsync("GET", $"{Base}/{Account}-postgres/flexibleServers/{name}/connect", null, 30);
            return Passthrough(r, "PostgreSQL connect");
        }, "PostgreSQL connect"));

        app.MapPost("/api/real/postgres/servers/{name}/query", (string name, QueryRequest? req) => Guard(async () =>
        {
            var sql = req?.Sql ?? "";
            if (string.IsNullOrWhiteSpace(sql)) return Err(400, "sql is required.");
            var container = await FindContainerAsync([$"floci-az-pg-{name}", name], name);
            if (container == null)
                return Err(404, $"No running container found for PostgreSQL server '{name}' (looked for floci-az-pg-{name}). Create the server first.", "container_not_found");
            var env = await ContainerEnvAsync(container);
            var (user, pwd) = ResolveCreds($"pg:{name}", "POSTGRES_USER", ["POSTGRES_PASSWORD"], "postgres", env);
            var db = string.IsNullOrWhiteSpace(req?.Database) ? "postgres" : req!.Database!;
            var args = new List<string> { "exec" };
            if (pwd.Length > 0) { args.Add("-e"); args.Add($"PGPASSWORD={pwd}"); }
            args.AddRange([container, "psql", "-U", user, "-d", db, "-t", "-A", "-F", "|", "-v", "ON_ERROR_STOP=1", "-c", sql]);
            var (exit, stdout, stderr) = await RunProcessAsync("docker", args, 30);
            var raw = lines2raw(stdout);
            if (exit != 0)
                return Err(400, Excerpt(string.IsNullOrWhiteSpace(stderr) ? stdout : stderr, 1200), "query_failed",
                    ("raw", raw), ("lines", raw2lines(raw)), ("exitCode", exit));
            return Results.Json(new { raw, lines = raw2lines(raw) });
        }, "PostgreSQL query"));

        app.MapDelete("/api/real/postgres/servers/{name}", (string name) => Guard(async () =>
        {
            await EnsureRgAsync();
            var r = await SendAsync("DELETE",
                $"{ArmBase}/Microsoft.DBforPostgreSQL/flexibleServers/{name}?api-version=2025-08-01", null, 120);
            Creds.TryRemove($"pg:{name}", out _);
            return r.Status is >= 200 and < 300
                ? Results.Json(new { deleted = true, name })
                : Err(r.Status >= 400 ? r.Status : 502, $"PostgreSQL delete failed (HTTP {r.Status}): {Excerpt(r.Body)}", "arm_error");
        }, "PostgreSQL delete"));

        /* ------------------------------------------------ MySQL */
        app.MapPost("/api/real/mysql/servers", (CreateDbServerRequest? req) => Guard(async () =>
        {
            var name = req?.Name?.Trim() ?? "";
            var user = req?.AdminUser?.Trim() ?? "";
            var pwd = req?.AdminPassword ?? "";
            if (name.Length == 0 || user.Length == 0 || pwd.Length == 0)
                return Err(400, "name, adminUser and adminPassword are required.");
            await EnsureRgAsync();
            var url = $"{ArmBase}/Microsoft.DBforMySQL/flexibleServers/{name}?api-version=2024-12-01";
            var r = await SendAsync("PUT", url, BuildMysqlBody(user, pwd, req?.Version ?? "8.0"), 300);
            if (r.Status is < 200 or >= 300)
                return Err(r.Status >= 400 ? r.Status : 502, $"MySQL server create failed (HTTP {r.Status}): {Excerpt(r.Body)}", "arm_error");
            Creds[$"mysql:{name}"] = (user, pwd);
            var (status, body, state) = await PollArmAsync(url, 300);
            if (state is "Failed" or "Canceled" or "Cancelled")
                return Err(502, $"MySQL server '{name}' provisioning failed: {Excerpt(body)}", "provisioning_failed");
            return Results.Json(new
            {
                name,
                provisioningState = state ?? ParseProvisioningState(body),
                statusCode = status,
                server = TryParseJson(body),
                excerpt = Excerpt(body, 1200),
            }, statusCode: 201);
        }, "MySQL create"));

        app.MapGet("/api/real/mysql/servers", () => Guard(async () =>
        {
            await EnsureRgAsync();
            var r = await SendAsync("GET",
                $"{ArmBase}/Microsoft.DBforMySQL/flexibleServers?api-version=2024-12-01", null, 30);
            return Passthrough(r, "MySQL list");
        }, "MySQL list"));

        app.MapGet("/api/real/mysql/servers/{name}/connect", (string name) => Guard(async () =>
        {
            var r = await SendAsync("GET", $"{Base}/{Account}-mysql/flexibleServers/{name}/connect", null, 30);
            return Passthrough(r, "MySQL connect");
        }, "MySQL connect"));

        app.MapPost("/api/real/mysql/servers/{name}/query", (string name, QueryRequest? req) => Guard(async () =>
        {
            var sql = req?.Sql ?? "";
            if (string.IsNullOrWhiteSpace(sql)) return Err(400, "sql is required.");
            var container = await FindContainerAsync([$"floci-az-mysql-{name}", name], name);
            if (container == null)
                return Err(404, $"No running container found for MySQL server '{name}' (looked for floci-az-mysql-{name}). Create the server first.", "container_not_found");
            var env = await ContainerEnvAsync(container);
            var (user, pwd) = ResolveCreds($"mysql:{name}", "MYSQL_USER", ["MYSQL_PASSWORD", "MYSQL_ROOT_PASSWORD"], "root", env);
            var db = string.IsNullOrWhiteSpace(req?.Database) ? "floci" : req!.Database!;
            var args = new List<string> { "exec" };
            if (pwd.Length > 0) { args.Add("-e"); args.Add($"MYSQL_PWD={pwd}"); }
            args.AddRange([container, "mysql", "-u", user, "-N", "-B", "-e", sql, db]);
            var (exit, stdout, stderr) = await RunProcessAsync("docker", args, 30);
            var raw = lines2raw(stdout);
            if (exit != 0)
                return Err(400, Excerpt(string.IsNullOrWhiteSpace(stderr) ? stdout : stderr, 1200), "query_failed",
                    ("raw", raw), ("lines", raw2lines(raw)), ("exitCode", exit));
            return Results.Json(new { raw, lines = raw2lines(raw) });
        }, "MySQL query"));

        app.MapDelete("/api/real/mysql/servers/{name}", (string name) => Guard(async () =>
        {
            await EnsureRgAsync();
            var r = await SendAsync("DELETE",
                $"{ArmBase}/Microsoft.DBforMySQL/flexibleServers/{name}?api-version=2024-12-01", null, 120);
            Creds.TryRemove($"mysql:{name}", out _);
            return r.Status is >= 200 and < 300
                ? Results.Json(new { deleted = true, name })
                : Err(r.Status >= 400 ? r.Status : 502, $"MySQL delete failed (HTTP {r.Status}): {Excerpt(r.Body)}", "arm_error");
        }, "MySQL delete"));

        /* ------------------------------------------------ Azure SQL */
        app.MapPost("/api/real/sql/servers", (CreateDbServerRequest? req) => Guard(async () =>
        {
            var name = req?.Name?.Trim() ?? "";
            var user = req?.AdminUser?.Trim() ?? "";
            var pwd = req?.AdminPassword ?? "";
            if (name.Length == 0 || user.Length == 0 || pwd.Length == 0)
                return Err(400, "name, adminUser and adminPassword are required.");
            await EnsureRgAsync();
            var url = $"{ArmBase}/Microsoft.Sql/servers/{name}?api-version=2021-11-01";
            var r = await SendAsync("PUT", url, BuildSqlServerBody(user, pwd), 300);
            if (r.Status is < 200 or >= 300)
            {
                var code = JsonGet(TryParseJson(r.Body), "error", "code");
                if (code == "EulaNotAccepted")
                    return Err(503, SqlGuidance, "EulaNotAccepted", ("detail", Excerpt(r.Body, 600)));
                return Err(r.Status >= 400 ? r.Status : 502, $"SQL server create failed (HTTP {r.Status}): {Excerpt(r.Body)}", code ?? "arm_error");
            }
            Creds[$"sql:{name}"] = (user, pwd);
            if (r.Status == 202)
            {
                var pollUrl = r.Location != null
                    ? (r.Location.StartsWith("http", StringComparison.OrdinalIgnoreCase) ? r.Location : Base + "/" + r.Location.TrimStart('/'))
                    : url;
                var (pStatus, pBody, pState) = await PollArmAsync(pollUrl, 300);
                if (pState is "Failed" or "Canceled" or "Cancelled" || pStatus >= 400)
                    return Err(502, $"SQL server '{name}' provisioning failed: {Excerpt(pBody)}", "provisioning_failed");
            }
            /* In provider=none (default) the ARM create succeeds but there is no
               data plane; /connect then returns 409 DataPlaneNotEnabled. Surface
               that as 503 with the env guidance instead of a fake success. */
            var connect = await SendAsync("GET", $"{Base}/{Account}-sql/servers/{name}/connect", null, 15);
            if (connect.Status == 409 || connect.Body.Contains("DataPlaneNotEnabled", StringComparison.Ordinal))
                return Err(503, SqlGuidance, "DataPlaneNotEnabled",
                    ("name", name), ("server", TryParseJson(r.Body)), ("detail", Excerpt(connect.Body, 600)));
            return Results.Json(new
            {
                name,
                dataPlane = "managed",
                provisioningState = ParseProvisioningState(r.Body),
                connect = TryParseJson(connect.Body),
                server = TryParseJson(r.Body),
                excerpt = Excerpt(r.Body, 1200),
            }, statusCode: 201);
        }, "SQL create"));

        app.MapGet("/api/real/sql/servers", () => Guard(async () =>
        {
            await EnsureRgAsync();
            var r = await SendAsync("GET", $"{ArmBase}/Microsoft.Sql/servers?api-version=2021-11-01", null, 30);
            return Passthrough(r, "SQL list");
        }, "SQL list"));

        app.MapGet("/api/real/sql/servers/{name}/connect", (string name) => Guard(async () =>
        {
            var r = await SendAsync("GET", $"{Base}/{Account}-sql/servers/{name}/connect", null, 15);
            if (r.Status == 409 || r.Body.Contains("DataPlaneNotEnabled", StringComparison.Ordinal))
                return Err(503, SqlGuidance, "DataPlaneNotEnabled", ("detail", Excerpt(r.Body, 600)));
            return Passthrough(r, "SQL connect");
        }, "SQL connect"));

        app.MapPost("/api/real/sql/servers/{name}/databases", (string name, CreateDatabaseRequest? req) => Guard(async () =>
        {
            var db = req?.Name?.Trim() ?? "";
            if (db.Length == 0) return Err(400, "name is required.");
            await EnsureRgAsync();
            var connect = await SendAsync("GET", $"{Base}/{Account}-sql/servers/{name}/connect", null, 15);
            if (connect.Status == 409 || connect.Body.Contains("DataPlaneNotEnabled", StringComparison.Ordinal))
                return Err(503, SqlGuidance, "DataPlaneNotEnabled", ("detail", Excerpt(connect.Body, 600)));
            var url = $"{ArmBase}/Microsoft.Sql/servers/{name}/databases/{db}?api-version=2021-11-01";
            var r = await SendAsync("PUT", url, "{\"location\":\"eastus\",\"properties\":{}}", 300);
            if (r.Status is < 200 or >= 300)
                return Err(r.Status >= 400 ? r.Status : 502, $"SQL database create failed (HTTP {r.Status}): {Excerpt(r.Body)}", "arm_error");
            var (status, body, state) = r.Status == 202 ? await PollArmAsync(url, 300) : (r.Status, r.Body, ParseProvisioningState(r.Body));
            return Results.Json(new
            {
                name = db,
                server = name,
                provisioningState = state,
                statusCode = status,
                database = TryParseJson(body),
                excerpt = Excerpt(body, 1200),
            }, statusCode: 201);
        }, "SQL database create"));

        app.MapPost("/api/real/sql/servers/{name}/query", (string name, QueryRequest? req) => Guard(async () =>
        {
            var sql = req?.Sql ?? "";
            if (string.IsNullOrWhiteSpace(sql)) return Err(400, "sql is required.");
            var connect = await SendAsync("GET", $"{Base}/{Account}-sql/servers/{name}/connect", null, 15);
            if (connect.Status == 409 || connect.Body.Contains("DataPlaneNotEnabled", StringComparison.Ordinal))
                return Err(503, SqlGuidance, "DataPlaneNotEnabled", ("detail", Excerpt(connect.Body, 600)));
            var container = await FindContainerAsync([$"floci-az-sql-{name}", $"floci-az-mssql-{name}", name], name);
            if (container == null)
                return Err(503, SqlGuidance, "DataPlaneNotEnabled",
                    ("detail", $"No SQL container found for server '{name}' (connect probe: HTTP {connect.Status})."));
            var env = await ContainerEnvAsync(container);
            // floci-az managed SQL containers only provision the built-in SA login; the ARM
            // administratorLogin is not created inside (verified live: SA works, admin name
            // gets "Could not find a login"). SA's password is the ARM admin password.
            var (_, rememberedPwd) = ResolveCreds($"sql:{name}", "MSSQL_SA_PASSWORD", ["MSSQL_SA_PASSWORD", "SA_PASSWORD"], "sa", env);
            var user = "SA";
            var pwd = env.TryGetValue("MSSQL_SA_PASSWORD", out var saPwd) && !string.IsNullOrWhiteSpace(saPwd) ? saPwd
                : env.TryGetValue("SA_PASSWORD", out var saPwd2) && !string.IsNullOrWhiteSpace(saPwd2) ? saPwd2
                : rememberedPwd;
            var bin = await ResolveSqlCmdAsync(container);
            var db = string.IsNullOrWhiteSpace(req?.Database) ? "master" : req!.Database!;
            var args = new List<string>
            {
                "exec", container, bin,
                "-S", "localhost", "-U", user, "-P", pwd,
                "-d", db, "-C", "-h", "-1", "-W", "-s", "|", "-b", "-Q", sql,
            };
            var (exit, stdout, stderr) = await RunProcessAsync("docker", args, 30);
            var raw = lines2raw(stdout);
            if (exit != 0)
                return Err(400, Excerpt(string.IsNullOrWhiteSpace(stderr) ? stdout : stderr, 1200), "query_failed",
                    ("raw", raw), ("lines", raw2lines(raw)), ("exitCode", exit));
            return Results.Json(new { raw, lines = raw2lines(raw) });
        }, "SQL query"));

        app.MapDelete("/api/real/sql/servers/{name}", (string name) => Guard(async () =>
        {
            await EnsureRgAsync();
            var r = await SendAsync("DELETE", $"{ArmBase}/Microsoft.Sql/servers/{name}?api-version=2021-11-01", null, 120);
            Creds.TryRemove($"sql:{name}", out _);
            return r.Status is >= 200 and < 300
                ? Results.Json(new { deleted = true, name })
                : Err(r.Status >= 400 ? r.Status : 502, $"SQL delete failed (HTTP {r.Status}): {Excerpt(r.Body)}", "arm_error");
        }, "SQL delete"));

        /* ------------------------------------------------ Redis */
        app.MapPost("/api/real/redis/caches", (CreateNameRequest? req) => Guard(async () =>
        {
            var name = req?.Name?.Trim() ?? "";
            if (name.Length == 0) return Err(400, "name is required.");
            await EnsureRgAsync();
            var url = $"{ArmBase}/Microsoft.Cache/redis/{name}?api-version=2024-11-01";
            var r = await SendAsync("PUT", url, BuildRedisBody(), 120);
            if (r.Status is < 200 or >= 300)
                return Err(r.Status >= 400 ? r.Status : 502, $"Redis cache create failed (HTTP {r.Status}): {Excerpt(r.Body)}", "arm_error");
            var (status, body, state) = await PollArmAsync(url, 120);
            if (state is "Failed" or "Canceled" or "Cancelled")
                return Err(502, $"Redis cache '{name}' provisioning failed: {Excerpt(body)}", "provisioning_failed");
            return Results.Json(new
            {
                name,
                provisioningState = state ?? ParseProvisioningState(body),
                statusCode = status,
                cache = TryParseJson(body),
                excerpt = Excerpt(body, 1200),
            }, statusCode: 201);
        }, "Redis create"));

        app.MapGet("/api/real/redis/caches", () => Guard(async () =>
        {
            await EnsureRgAsync();
            var r = await SendAsync("GET", $"{ArmBase}/Microsoft.Cache/redis?api-version=2024-11-01", null, 30);
            return Passthrough(r, "Redis list");
        }, "Redis list"));

        app.MapPost("/api/real/redis/caches/{cache}/exec", (string cache, RedisExecRequest? req) => Guard(async () =>
        {
            var tokens = SplitCommand(req?.Command ?? "");
            if (tokens.Count == 0) return Err(400, "command is required.");
            await EnsureRgAsync();
            /* ARM GET carries hostName (= container name in Docker mode) and the
               primary access key, which is the Redis password (--requirepass). */
            var getUrl = $"{ArmBase}/Microsoft.Cache/redis/{cache}?api-version=2024-11-01";
            var get = await SendAsync("GET", getUrl, null, 30);
            string? hostName = null, primaryKey = null;
            if (get.Status is >= 200 and < 300)
            {
                var node = TryParseJson(get.Body);
                hostName = JsonGet(node, "properties", "hostName");
                primaryKey = JsonGet(node, "properties", "accessKeys", "primaryKey");
                if (primaryKey == null)
                {
                    var keys = await SendAsync("POST", $"{getUrl}/listKeys", "{}", 30);
                    primaryKey = JsonGet(TryParseJson(keys.Body), "primaryKey");
                }
            }
            var container = hostName != null
                ? await FindContainerAsync([hostName], "redis")
                : await FindContainerAsync([], "redis");
            if (container == null)
                return Err(404, $"No running container found for Redis cache '{cache}'. Create the cache first (mocked caches have no container).", "container_not_found");
            var args = new List<string> { "exec", container, "redis-cli", "--no-auth-warning" };
            if (!string.IsNullOrEmpty(primaryKey)) { args.Add("-a"); args.Add(primaryKey); }
            args.AddRange(tokens);
            var (exit, stdout, stderr) = await RunProcessAsync("docker", args, 30);
            var result = lines2raw(stdout.Length > 0 ? stdout : stderr);
            return Results.Json(new { result, exitCode = exit });
        }, "Redis exec"));

        /* ------------------------------------------------ Service Bus: management (Atom) */
        app.MapGet("/api/real/sb/queues", () => Guard(async () =>
        {
            var r = await SendAsync("GET", $"{Base}/{Account}-servicebus/$Resources/queues", null, 30);
            if (r.Status is < 200 or >= 300)
                return Err(r.Status >= 400 ? r.Status : 502, $"Service Bus queue list failed (HTTP {r.Status}): {Excerpt(r.Body)}", "upstream_error");
            List<AtomEntity> queues;
            try { queues = ParseAtomFeed(r.Body); }
            catch { return Results.Json(new { queues = Array.Empty<object>(), raw = Excerpt(r.Body, 2000) }); }
            return Results.Json(new { queues = queues.Select(q => new { name = q.Name, messageCount = q.MessageCount, activeMessageCount = q.ActiveMessageCount }) });
        }, "SB queue list"));

        app.MapPost("/api/real/sb/queues", (CreateNameRequest? req) => Guard(async () =>
        {
            var name = req?.Name?.Trim() ?? "";
            if (name.Length == 0) return Err(400, "name is required.");
            var r = await SendAsync("PUT", $"{Base}/{Account}-servicebus/{Uri.EscapeDataString(name)}",
                BuildAtomQueueXml(), 30, "application/atom+xml;type=entry;charset=utf-8");
            if (r.Status is >= 200 and < 300)
                return Results.Json(new { name, created = true, statusCode = r.Status }, statusCode: 201);
            if (r.Status == 409)
                return Results.Json(new { name, created = false, existed = true, statusCode = 409 });
            return Err(r.Status >= 400 ? r.Status : 502, $"Service Bus queue create failed (HTTP {r.Status}): {Excerpt(r.Body)}", "upstream_error");
        }, "SB queue create"));

        app.MapDelete("/api/real/sb/queues/{queue}", (string queue) => Guard(async () =>
        {
            var r = await SendAsync("DELETE", $"{Base}/{Account}-servicebus/{Uri.EscapeDataString(queue)}", null, 30);
            return r.Status is >= 200 and < 300
                ? Results.Json(new { deleted = true, name = queue })
                : Err(r.Status >= 400 ? r.Status : 502, $"Service Bus queue delete failed (HTTP {r.Status}): {Excerpt(r.Body)}", "upstream_error");
        }, "SB queue delete"));

        /* ------------------------------------------------ Service Bus: data (AMQP) */
        app.MapPost("/api/real/sb/queues/{queue}/send", (string queue, SendBodyRequest? req) => Guard(async () =>
        {
            if (string.IsNullOrEmpty(req?.Body)) return Err(400, "body is required.");
            var port = await ResolveSbPortAsync();
            if (port == null) return Err(503, SbGuidance, "sidecar_down");
            try
            {
                var client = GetSbClient(port.Value);
                await using var sender = client.CreateSender(queue);
                await sender.SendMessageAsync(new ServiceBusMessage(req!.Body));
                return Results.Json(new { sent = true, queue, body = req.Body });
            }
            catch (ServiceBusException ex) { return Err(502, ex.Message, "servicebus_error"); }
        }, "SB send"));

        app.MapPost("/api/real/sb/queues/{queue}/peek", (string queue, PeekRequest? req) => Guard(async () =>
        {
            var port = await ResolveSbPortAsync();
            if (port == null) return Err(503, SbGuidance, "sidecar_down");
            var max = Math.Clamp(req?.Max ?? req?.Count ?? 10, 1, 250);
            try
            {
                var client = GetSbClient(port.Value);
                await using var receiver = client.CreateReceiver(queue, new ServiceBusReceiverOptions { ReceiveMode = ServiceBusReceiveMode.PeekLock });
                var msgs = await receiver.PeekMessagesAsync(max, null, CancellationToken.None);
                return Results.Json(new { messages = msgs.Select(MapSbMessage).ToList() });
            }
            catch (ServiceBusException ex) { return Err(502, ex.Message, "servicebus_error"); }
        }, "SB peek"));

        app.MapPost("/api/real/sb/queues/{queue}/receive", (string queue) => Guard(async () =>
        {
            var port = await ResolveSbPortAsync();
            if (port == null) return Err(503, SbGuidance, "sidecar_down");
            try
            {
                var client = GetSbClient(port.Value);
                var receiver = client.CreateReceiver(queue, new ServiceBusReceiverOptions { ReceiveMode = ServiceBusReceiveMode.PeekLock });
                var msg = await receiver.ReceiveMessageAsync(TimeSpan.FromSeconds(5), CancellationToken.None);
                if (msg == null)
                {
                    await receiver.DisposeAsync();
                    return Err(404, $"No message available on queue '{queue}'.", "empty");
                }
                var token = Guid.NewGuid().ToString("N");
                Held[token] = new HeldMessage(receiver, msg);
                return Results.Json(new
                {
                    lockToken = token,
                    body = msg.Body.ToString(),
                    deliveryCount = msg.DeliveryCount,
                    enqueuedAt = msg.EnqueuedTime,
                    messageId = msg.MessageId?.ToString(),
                    sequenceNumber = msg.SequenceNumber,
                });
            }
            catch (ServiceBusException ex) { return Err(502, ex.Message, "servicebus_error"); }
        }, "SB receive"));

        app.MapPost("/api/real/sb/queues/{queue}/complete", (string queue, LockTokenRequest? req) =>
            Guard(() => SettleSbAsync(req?.LockToken, complete: true), "SB complete"));

        app.MapPost("/api/real/sb/queues/{queue}/abandon", (string queue, LockTokenRequest? req) =>
            Guard(() => SettleSbAsync(req?.LockToken, complete: false), "SB abandon"));

        /* ------------------------------------------- Service Bus: topics + subscriptions */
        app.MapGet("/api/real/sb/topics", () => Guard(async () =>
        {
            var r = await SendAsync("GET", $"{Base}/{Account}-servicebus/$Resources/topics", null, 30);
            if (r.Status is < 200 or >= 300)
                return Err(r.Status >= 400 ? r.Status : 502, $"Service Bus topic list failed (HTTP {r.Status}): {Excerpt(r.Body)}", "upstream_error");
            List<AtomEntity> topics;
            try { topics = ParseAtomFeed(r.Body); }
            catch { return Results.Json(new { topics = Array.Empty<object>(), raw = Excerpt(r.Body, 2000) }); }
            return Results.Json(new { topics = topics.Select(t => new { name = t.Name, messageCount = t.MessageCount, activeMessageCount = t.ActiveMessageCount }) });
        }, "SB topic list"));

        app.MapPost("/api/real/sb/topics", (CreateNameRequest? req) => Guard(async () =>
        {
            var name = req?.Name?.Trim() ?? "";
            if (name.Length == 0) return Err(400, "name is required.");
            var r = await SendAsync("PUT", $"{Base}/{Account}-servicebus/{Uri.EscapeDataString(name)}",
                BuildAtomTopicXml(), 30, "application/atom+xml;type=entry;charset=utf-8");
            if (r.Status is < 200 or >= 300 && r.Status != 409)
                return Err(r.Status >= 400 ? r.Status : 502, $"Service Bus topic create failed (HTTP {r.Status}): {Excerpt(r.Body)}", "upstream_error");
            var existed = r.Status == 409;
            var subs = new List<string>();
            foreach (var sub in req?.Subscriptions ?? [])
            {
                if (string.IsNullOrWhiteSpace(sub)) continue;
                var sr = await SendAsync("PUT",
                    $"{Base}/{Account}-servicebus/{Uri.EscapeDataString(name)}/subscriptions/{Uri.EscapeDataString(sub.Trim())}",
                    BuildAtomSubscriptionXml(), 30, "application/atom+xml;type=entry;charset=utf-8");
                if (sr.Status is >= 200 and < 300 || sr.Status == 409) subs.Add(sub.Trim());
            }
            return Results.Json(new { name, created = !existed, existed, subscriptions = subs }, statusCode: existed ? 200 : 201);
        }, "SB topic create"));

        app.MapDelete("/api/real/sb/topics/{topic}", (string topic) => Guard(async () =>
        {
            var r = await SendAsync("DELETE", $"{Base}/{Account}-servicebus/{Uri.EscapeDataString(topic)}", null, 30);
            return r.Status is >= 200 and < 300
                ? Results.Json(new { deleted = true, name = topic })
                : Err(r.Status >= 400 ? r.Status : 502, $"Service Bus topic delete failed (HTTP {r.Status}): {Excerpt(r.Body)}", "upstream_error");
        }, "SB topic delete"));

        async Task<IResult> SendToTopicAsync(string topic, SendBodyRequest? req)
        {
            if (string.IsNullOrEmpty(req?.Body)) return Err(400, "body is required.");
            var port = await ResolveSbPortAsync();
            if (port == null) return Err(503, SbGuidance, "sidecar_down");
            try
            {
                var client = GetSbClient(port.Value);
                await using var sender = client.CreateSender(topic);
                await sender.SendMessageAsync(new ServiceBusMessage(req!.Body));
                return Results.Json(new { sent = true, topic, body = req.Body });
            }
            catch (ServiceBusException ex) { return Err(502, ex.Message, "servicebus_error"); }
        }

        app.MapPost("/api/real/sb/topics/{topic}/send", (string topic, SendBodyRequest? req) =>
            Guard(() => SendToTopicAsync(topic, req), "SB topic send"));
        app.MapPost("/api/real/sb/topics/{topic}/messages", (string topic, SendBodyRequest? req) =>
            Guard(() => SendToTopicAsync(topic, req), "SB topic send"));

        app.MapGet("/api/real/sb/topics/{topic}/subscriptions", (string topic) => Guard(async () =>
        {
            var r = await SendAsync("GET", $"{Base}/{Account}-servicebus/{Uri.EscapeDataString(topic)}/subscriptions", null, 30);
            if (r.Status is < 200 or >= 300)
                return Err(r.Status >= 400 ? r.Status : 502, $"Service Bus subscription list failed (HTTP {r.Status}): {Excerpt(r.Body)}", "upstream_error");
            List<AtomEntity> subs;
            try { subs = ParseAtomFeed(r.Body); }
            catch { return Results.Json(new { subscriptions = Array.Empty<object>(), raw = Excerpt(r.Body, 2000) }); }
            return Results.Json(new { subscriptions = subs.Select(s => new { name = s.Name, messageCount = s.MessageCount, activeMessageCount = s.ActiveMessageCount }) });
        }, "SB subscription list"));

        app.MapPost("/api/real/sb/topics/{topic}/subscriptions", (string topic, CreateNameRequest? req) => Guard(async () =>
        {
            var sub = req?.Name?.Trim() ?? "";
            if (sub.Length == 0) return Err(400, "name is required.");
            var r = await SendAsync("PUT",
                $"{Base}/{Account}-servicebus/{Uri.EscapeDataString(topic)}/subscriptions/{Uri.EscapeDataString(sub)}",
                BuildAtomSubscriptionXml(), 30, "application/atom+xml;type=entry;charset=utf-8");
            if (r.Status is >= 200 and < 300)
                return Results.Json(new { name = sub, topic, created = true }, statusCode: 201);
            if (r.Status == 409)
                return Results.Json(new { name = sub, topic, created = false, existed = true });
            return Err(r.Status >= 400 ? r.Status : 502, $"Service Bus subscription create failed (HTTP {r.Status}): {Excerpt(r.Body)}", "upstream_error");
        }, "SB subscription create"));

        app.MapDelete("/api/real/sb/topics/{topic}/subscriptions/{sub}", (string topic, string sub) => Guard(async () =>
        {
            var r = await SendAsync("DELETE",
                $"{Base}/{Account}-servicebus/{Uri.EscapeDataString(topic)}/subscriptions/{Uri.EscapeDataString(sub)}", null, 30);
            return r.Status is >= 200 and < 300
                ? Results.Json(new { deleted = true, name = sub, topic })
                : Err(r.Status >= 400 ? r.Status : 502, $"Service Bus subscription delete failed (HTTP {r.Status}): {Excerpt(r.Body)}", "upstream_error");
        }, "SB subscription delete"));

        app.MapPost("/api/real/sb/topics/{topic}/subscriptions/{sub}/peek", (string topic, string sub, PeekRequest? req) => Guard(async () =>
        {
            var port = await ResolveSbPortAsync();
            if (port == null) return Err(503, SbGuidance, "sidecar_down");
            var max = Math.Clamp(req?.Max ?? req?.Count ?? 10, 1, 250);
            try
            {
                var client = GetSbClient(port.Value);
                await using var receiver = client.CreateReceiver(topic, sub, new ServiceBusReceiverOptions { ReceiveMode = ServiceBusReceiveMode.PeekLock });
                var msgs = await receiver.PeekMessagesAsync(max, null, CancellationToken.None);
                return Results.Json(new { messages = msgs.Select(MapSbMessage).ToList() });
            }
            catch (ServiceBusException ex) { return Err(502, ex.Message, "servicebus_error"); }
        }, "SB subscription peek"));

        app.MapPost("/api/real/sb/topics/{topic}/subscriptions/{sub}/receive", (string topic, string sub) => Guard(async () =>
        {
            var port = await ResolveSbPortAsync();
            if (port == null) return Err(503, SbGuidance, "sidecar_down");
            try
            {
                var client = GetSbClient(port.Value);
                var receiver = client.CreateReceiver(topic, sub, new ServiceBusReceiverOptions { ReceiveMode = ServiceBusReceiveMode.PeekLock });
                var msg = await receiver.ReceiveMessageAsync(TimeSpan.FromSeconds(5), CancellationToken.None);
                if (msg == null)
                {
                    await receiver.DisposeAsync();
                    return Err(404, $"No message available on subscription '{sub}'.", "empty");
                }
                var token = Guid.NewGuid().ToString("N");
                Held[token] = new HeldMessage(receiver, msg);
                return Results.Json(new
                {
                    lockToken = token,
                    body = msg.Body.ToString(),
                    deliveryCount = msg.DeliveryCount,
                    enqueuedAt = msg.EnqueuedTime,
                    messageId = msg.MessageId?.ToString(),
                    sequenceNumber = msg.SequenceNumber,
                });
            }
            catch (ServiceBusException ex) { return Err(502, ex.Message, "servicebus_error"); }
        }, "SB subscription receive"));

        app.MapPost("/api/real/sb/topics/{topic}/subscriptions/{sub}/complete", (string topic, string sub, LockTokenRequest? req) =>
            Guard(() => SettleSbAsync(req?.LockToken, complete: true), "SB subscription complete"));

        app.MapPost("/api/real/sb/topics/{topic}/subscriptions/{sub}/abandon", (string topic, string sub, LockTokenRequest? req) =>
            Guard(() => SettleSbAsync(req?.LockToken, complete: false), "SB subscription abandon"));

        /* ------------------------------------------------ Event Hubs */
        app.MapGet("/api/real/eh/hubs", () => Guard(async () =>
        {
            var ep = await ResolveEhAsync(createForHub: false, null, 0);
            if (ep == null) return Err(503, EhGuidance, "sidecar_down");
            var hubs = EhHubs.TryGetValue(ep.Namespace, out var tracked)
                ? tracked.Select(kv => new { name = kv.Key, partitions = kv.Value }).ToList()
                : [];
            return Results.Json(new { @namespace = ep.Namespace, amqpPort = ep.Port, hubs });
        }, "EH hub list"));

        app.MapPost("/api/real/eh/hubs", (CreateNameRequest? req) => Guard(async () =>
        {
            var name = req?.Name?.Trim() ?? "";
            if (name.Length == 0) return Err(400, "name is required.");
            var partitions = Math.Clamp(req?.Partitions ?? 4, 1, 32);

            /* floci-az declares hubs in the namespace-create `entities` list only:
               a PUT update of an existing namespace does NOT register new hubs
               (probed live), and a second namespace cannot bind the configured
               AMQP ports. So adding a hub to a live namespace means recreating
               that namespace with the merged entity list (broker-restart: events
               retained in memory are lost — acceptable for the lab, and flagged
               in the response). */
            var existing = await ResolveEhAsync(createForHub: false, null, 0);
            if (existing == null)
            {
                var created = await ResolveEhAsync(createForHub: true, name, partitions);
                if (created == null) return Err(503, EhGuidance, "sidecar_down");
                return Results.Json(new
                {
                    name,
                    partitions,
                    @namespace = created.Namespace,
                    amqpPort = created.Port,
                    namespaceCreated = true,
                }, statusCode: 201);
            }

            var tracked = EhHubs.GetOrAdd(existing.Namespace, _ => new ConcurrentDictionary<string, int>(StringComparer.OrdinalIgnoreCase));
            if (tracked.TryGetValue(name, out var existingPartitions))
            {
                return Results.Json(new
                {
                    name,
                    partitions = existingPartitions,
                    @namespace = existing.Namespace,
                    amqpPort = existing.Port,
                    existed = true,
                }, statusCode: 201);
            }

            tracked[name] = partitions;
            var entitiesCsv = BuildEhEntitiesCsv(tracked);
            var del = await SendAsync("DELETE", $"{Base}/{Account}-eventhub/namespaces/{existing.Namespace}", null, 120);
            if (del.Status is < 200 or >= 300)
            {
                tracked.TryRemove(name, out _);
                return Err(del.Status >= 400 ? del.Status : 502,
                    $"Event Hub namespace recreate (delete) failed (HTTP {del.Status}): {Excerpt(del.Body)}", "upstream_error");
            }
            var putBody = new JsonObject
            {
                ["entities"] = entitiesCsv,
                ["consumerGroups"] = "$Default",
            }.ToJsonString();
            var put = await SendAsync("PUT", $"{Base}/{Account}-eventhub/namespaces/{existing.Namespace}", putBody, 180);
            if (put.Status is < 200 or >= 300)
            {
                tracked.TryRemove(name, out _);
                return Err(put.Status >= 400 ? put.Status : 502,
                    $"Event Hub namespace recreate failed (HTTP {put.Status}): {Excerpt(put.Body)}", "upstream_error");
            }
            var refreshed = await ResolveEhAsync(createForHub: false, null, 0);
            return Results.Json(new
            {
                name,
                partitions,
                @namespace = refreshed?.Namespace ?? existing.Namespace,
                amqpPort = refreshed?.Port ?? existing.Port,
                namespaceRecreated = true,
                note = "floci-az registers hubs only at namespace creation; the namespace was recreated with the merged hub list and retained events were lost.",
            }, statusCode: 201);
        }, "EH hub create"));

        app.MapPost("/api/real/eh/hubs/{hub}/send", (string hub, SendBodyRequest? req) => Guard(async () =>
        {
            if (string.IsNullOrEmpty(req?.Body)) return Err(400, "body is required.");
            var ep = await ResolveEhAsync(createForHub: false, null, 0);
            if (ep == null) return Err(503, EhGuidance, "sidecar_down");
            try
            {
                await using var producer = new EventHubProducerClient(AmqpConnStr(ep.Port), hub);
                var data = new EventData(req!.Body);
                if (!string.IsNullOrEmpty(req.PartitionKey))
                    await producer.SendAsync([data], new SendEventOptions { PartitionKey = req.PartitionKey }, CancellationToken.None);
                else
                    await producer.SendAsync([data], CancellationToken.None);
                return Results.Json(new { sent = true, hub, body = req.Body });
            }
            catch (EventHubsException ex) { return Err(502, ex.Message, "eventhubs_error"); }
        }, "EH send"));

        app.MapPost("/api/real/eh/hubs/{hub}/read", (string hub, EhReadRequest? req) => Guard(async () =>
        {
            var ep = await ResolveEhAsync(createForHub: false, null, 0);
            if (ep == null) return Err(503, EhGuidance, "sidecar_down");
            var count = Math.Clamp(req?.Count ?? 10, 1, 100);
            try
            {
                /* ReadEventsAsync reads from the earliest available position on
                   every partition (the per-partition overload NREs against the
                   emulator's management responder — probed live). */
                await using var consumer = new EventHubConsumerClient("$Default", AmqpConnStr(ep.Port), hub);
                var events = new List<object>();
                using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(15));
                var options = new ReadEventOptions { MaximumWaitTime = TimeSpan.FromSeconds(5) };
                try
                {
                    await foreach (var ev in consumer.ReadEventsAsync(options, cts.Token))
                    {
                        var data = ev.Data;
                        if (data == null) continue; /* SDK yields null-data placeholders on wait expiry */
                        events.Add(new
                        {
                            partitionId = ev.Partition?.PartitionId,
                            offset = data?.OffsetString,
                            sequenceNumber = data?.SequenceNumber,
                            body = data?.EventBody == null ? "" : Encoding.UTF8.GetString(data.EventBody.ToArray()),
                            enqueuedAt = data?.EnqueuedTime,
                        });
                        if (events.Count >= count) break;
                    }
                }
                catch (OperationCanceledException) when (cts.IsCancellationRequested)
                {
                    /* overall read timeout: return what arrived */
                }
                return Results.Json(new { events });
            }
            catch (EventHubsException ex) { return Err(502, ex.Message, "eventhubs_error"); }
        }, "EH read"));
    }

    /* ------------------------------------------------------------- SB helpers */

    private static ServiceBusClient GetSbClient(int port) =>
        SbClients.GetOrAdd(port, p => new ServiceBusClient(AmqpConnStr(p)));

    private static object MapSbMessage(ServiceBusReceivedMessage m) => new
    {
        body = m.Body.ToString(),
        messageId = m.MessageId?.ToString(),
        sequenceNumber = m.SequenceNumber,
        enqueuedAt = m.EnqueuedTime,
        deliveryCount = m.DeliveryCount,
    };

    private static async Task<IResult> SettleSbAsync(string? lockToken, bool complete)
    {
        if (string.IsNullOrWhiteSpace(lockToken))
            return Err(400, "lockToken is required.");
        if (!Held.TryRemove(lockToken, out var held))
            return Err(404, $"Unknown lockToken '{lockToken}' (receive first; locks are held server-side by this API process).", "unknown_lock_token");
        try
        {
            if (complete) await held.Receiver.CompleteMessageAsync(held.Message, CancellationToken.None);
            else await held.Receiver.AbandonMessageAsync(held.Message, null, CancellationToken.None);
            return Results.Json(complete
                ? new { completed = true, lockToken }
                : new { abandoned = true, lockToken });
        }
        catch (ServiceBusException ex)
        {
            return Err(502, ex.Message, "servicebus_error");
        }
        finally
        {
            try { await held.Receiver.DisposeAsync(); } catch { /* ignore */ }
        }
    }

    private sealed record SbNamespaceInfo(string Name, int AmqpHostPort, bool Mocked);

    private static async Task<List<SbNamespaceInfo>> SbListNamespacesAsync()
    {
        var result = new List<SbNamespaceInfo>();
        try
        {
            var r = await SendAsync("GET", $"{Base}/{Account}-servicebus/namespaces", null, 10);
            if (r.Status is < 200 or >= 300) return result;
            if (TryParseJson(r.Body) is not JsonObject root) return result;
            if (root.TryGetPropertyValue("namespaces", out var arr) && arr is JsonArray items)
            {
                foreach (var item in items)
                {
                    var name = JsonGet(item, "name") ?? "";
                    var hostPort = int.TryParse(JsonGet(item, "amqpHostPort"), out var hp) ? hp : 0;
                    var mocked = bool.TryParse(JsonGet(item, "mocked"), out var mk) && mk;
                    if (name.Length > 0) result.Add(new SbNamespaceInfo(name, hostPort, mocked));
                }
            }
        }
        catch { /* emulator down: caller falls back to TCP probe / 503 */ }
        return result;
    }

    /// <summary>Discovers the live SB AMQP port: namespaces endpoint first, then a TCP probe of the default 5673.</summary>
    private static async Task<int?> ResolveSbPortAsync()
    {
        var envPort = Environment.GetEnvironmentVariable("FLOCI_LAB_SERVICE_BUS_PORT");
        if (int.TryParse(envPort, out var ep) && ep > 0) return ep;

        var namespaces = await SbListNamespacesAsync();
        var pick = namespaces.FirstOrDefault(n => n.Name.Equals("default", StringComparison.OrdinalIgnoreCase) && n.AmqpHostPort > 0 && !n.Mocked)
            ?? namespaces.FirstOrDefault(n => n.AmqpHostPort > 0 && !n.Mocked);
        if (pick != null) return pick.AmqpHostPort;

        if (await TcpOpenAsync("localhost", 5673, 2)) return 5673;
        return null;
    }

    /* ------------------------------------------------------------- EH helpers */

    private sealed record EhNamespaceInfo(string Name, int AmqpPort, int AmqpHostPort, bool Mocked);
    private sealed record EhEndpoint(string Namespace, int Port, bool Created);

    private static async Task<List<EhNamespaceInfo>> EhListNamespacesAsync()
    {
        var result = new List<EhNamespaceInfo>();
        try
        {
            var r = await SendAsync("GET", $"{Base}/{Account}-eventhub/namespaces", null, 10);
            if (r.Status is < 200 or >= 300) return result;
            if (TryParseJson(r.Body) is not JsonObject root) return result;
            if (root.TryGetPropertyValue("namespaces", out var arr) && arr is JsonArray items)
            {
                foreach (var item in items)
                {
                    var name = JsonGet(item, "name") ?? "";
                    var port = int.TryParse(JsonGet(item, "amqpPort"), out var p) ? p : 0;
                    var hostPort = int.TryParse(JsonGet(item, "amqpHostPort"), out var hp) ? hp : 0;
                    var mocked = bool.TryParse(JsonGet(item, "mocked"), out var mk) && mk;
                    if (name.Length > 0) result.Add(new EhNamespaceInfo(name, port, hostPort, mocked));
                }
            }
        }
        catch { /* emulator down: caller 503s */ }
        return result;
    }

    /// <summary>
    /// Resolves a live Event Hubs namespace. Prefers the lab namespace
    /// "flocilab-eh"; when <paramref name="createForHub"/> is set and none is usable,
    /// creates it (PUT starts its Artemis broker; first pull can take ~30-60s).
    /// Otherwise falls back to the first non-mocked namespace with a host port.
    /// </summary>
    private static async Task<EhEndpoint?> ResolveEhAsync(bool createForHub, string? hubName, int partitions)
    {
        var envPort = Environment.GetEnvironmentVariable("FLOCI_LAB_EVENT_HUB_PORT");
        if (int.TryParse(envPort, out var ep) && ep > 0)
            return new EhEndpoint("env", ep, false);

        var namespaces = await EhListNamespacesAsync();
        var named = namespaces.FirstOrDefault(n => n.Name.Equals("flocilab-eh", StringComparison.OrdinalIgnoreCase) && n.AmqpHostPort > 0 && !n.Mocked);
        if (named != null) return new EhEndpoint(named.Name, named.AmqpHostPort, false);

        if (createForHub)
        {
            var entities = hubName != null ? $"{hubName}:{partitions}" : "eh1:4";
            var body = new JsonObject
            {
                ["entities"] = entities,
                ["consumerGroups"] = "$Default",
            }.ToJsonString();
            var r = await SendAsync("PUT", $"{Base}/{Account}-eventhub/namespaces/flocilab-eh", body, 180);
            if (r.Status is >= 200 and < 300)
            {
                if (hubName != null)
                {
                    var hubs = EhHubs.GetOrAdd("flocilab-eh", _ => new ConcurrentDictionary<string, int>(StringComparer.OrdinalIgnoreCase));
                    hubs[hubName] = partitions;
                }
                var refreshed = await EhListNamespacesAsync();
                var created = refreshed.FirstOrDefault(n => n.Name.Equals("flocilab-eh", StringComparison.OrdinalIgnoreCase) && n.AmqpHostPort > 0 && !n.Mocked)
                    ?? refreshed.FirstOrDefault(n => n.AmqpHostPort > 0 && !n.Mocked);
                if (created != null)
                    return new EhEndpoint(created.Name, created.AmqpHostPort, created.Name.Equals("flocilab-eh", StringComparison.OrdinalIgnoreCase));
            }
            /* fall through to any usable pre-existing namespace */
        }

        var fallback = namespaces.FirstOrDefault(n => n.AmqpHostPort > 0 && !n.Mocked);
        return fallback != null ? new EhEndpoint(fallback.Name, fallback.AmqpHostPort, false) : null;
    }

    private static async Task<string> ResolveSqlCmdAsync(string container)
    {
        var (exit, stdout, _) = await RunProcessAsync("docker",
            ["exec", container, "sh", "-c", "ls /opt/mssql-tools18/bin/sqlcmd /opt/mssql-tools/bin/sqlcmd 2>/dev/null | head -1"], 15);
        if (exit == 0)
        {
            var path = stdout.Trim().Split('\n').FirstOrDefault()?.Trim();
            if (!string.IsNullOrEmpty(path)) return path;
        }
        return "sqlcmd";
    }
}

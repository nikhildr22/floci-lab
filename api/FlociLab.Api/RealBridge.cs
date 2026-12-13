using System.Diagnostics;
using System.Globalization;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;

namespace FlociLab.Api;

/* Real-mode bridge to the actual floci-az emulator (SPEC §10).
   Sim API behaviour is untouched; this file only adds /api/real/* endpoints.
   Probe outcomes baked in (verified live against :4577, floci-az 0.18.0):
   - Blob/Table: `az` CLI with AZURE_STORAGE_CONNECTION_STRING parsed from
     `floci az env -o text` (cached). `az storage blob download --file -`
     emits JSON metadata, NOT content, so downloads go to a temp file.
   - Key Vault data plane: GET /{account}-keyvault/vaults/{v}/secrets/{s}
     with no auth returns 401, with any Bearer token it routes but the
     vault-segment path 404s ("Resource not found: vaults/...") while the
     vault-less path /{account}-keyvault/secrets/{s} works (single emulated
     vault). Secrets therefore try vault-path first, fall back to the
     vault-less path on that 404, and finally to `az keyvault` (503 with a
     `floci az setup` hint if az is not logged in). Vault list/create use
     ARM (Microsoft.KeyVault/vaults).
   - Cosmos: BOTH no-auth and master-key HMAC signing work. We sign with
     the standard emulator master key and retry unsigned on 401/403.
     Queries need x-ms-documentdb-isquery:true + application/query+json. */

public sealed record RealProcResult(int ExitCode, string Stdout, string Stderr, bool TimedOut);

public static class RealBridge
{
    public const string AccountValue = "devstoreaccount1";
    public const string SubscriptionIdValue = "00000000-0000-0000-0000-000000000001";
    public const string CosmosMasterKey =
        "C2y6yDjf5/R+ob0N8eb656Yj2ahTtrBhd9q5TTHVEd3f3WscITbycFyAr5unhMKJj6egh7FkLeMXcZ0VrXsulA==";
    /* Fallback only; `floci az env` emits a different key (…GMh0==) and the
       parsed env always wins over this constructed fallback. */
    public const string FallbackStorageKey =
        "Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw==";

    private static readonly HttpClient Http = new() { Timeout = Timeout.InfiniteTimeSpan };
    private static readonly SemaphoreSlim EnvGate = new(1, 1);
    private static Dictionary<string, string>? _flociEnv;
    private static string? _azureConfigDir;

    public static string Account => EnvOr("FLOCI_ACCOUNT", AccountValue);
    public static string EmulatorUrl {
        get {
            var v = EnvOr("FLOCI_AZ_URL", "http://localhost:4577");
            return v.EndsWith('/') ? v[..^1] : v;
        }
    }
    public static string UiUrl => EnvOr("FLOCI_AZ_UI_URL", "http://localhost:4500");
    public static string ResourceGroup => EnvOr("FLOCI_RG", "rg-floci-lab");
    public static string Region => EnvOr("FLOCI_REGION", "westus");

    private static string EnvOr(string name, string fallback)
    {
        var v = Environment.GetEnvironmentVariable(name);
        return string.IsNullOrWhiteSpace(v) ? fallback : v.Trim();
    }

    private static IResult Error(int status, string message) =>
        Results.Json(new { error = message }, statusCode: status);

    private static string Excerpt(string? text, int max = 800)
    {
        var t = (text ?? "").Trim();
        if (t.Length <= max) return t;
        return t[..max];
    }

    private static string Tail(string? text, int max = 1200)
    {
        var t = (text ?? "").Trim();
        return t.Length <= max ? t : t[^max..];
    }

    /* ------------------------------------------------------------ pure helpers */

    public static string? FindOnPath(string exe)
    {
        if (string.IsNullOrWhiteSpace(exe)) return null;
        if (Path.IsPathFullyQualified(exe) || exe.Contains('/'))
            return File.Exists(exe) ? exe : null;
        var pathVar = Environment.GetEnvironmentVariable("PATH") ?? "";
        foreach (var dir in pathVar.Split(Path.PathSeparator))
        {
            if (string.IsNullOrWhiteSpace(dir)) continue;
            var candidate = Path.Combine(dir.Trim(), exe);
            if (File.Exists(candidate)) return candidate;
        }
        if (exe == "dotnet")
        {
            const string fallback = "/usr/local/share/dotnet/dotnet";
            if (File.Exists(fallback)) return fallback;
        }
        return null;
    }

    public static bool IsOnPath(string exe) => FindOnPath(exe) is not null;

    /* Parses `export KEY='value'` / `KEY="value"` / `KEY=value` lines
       (the shape emitted by `floci az env -o text`). */
    public static Dictionary<string, string> ParseEnvExports(string text)
    {
        var result = new Dictionary<string, string>(StringComparer.Ordinal);
        if (string.IsNullOrWhiteSpace(text)) return result;
        foreach (var rawLine in text.Split('\n'))
        {
            var line = rawLine.Trim();
            if (line.Length == 0 || line.StartsWith('#')) continue;
            if (line.StartsWith("export ", StringComparison.Ordinal))
                line = line["export ".Length..].TrimStart();
            var eq = line.IndexOf('=');
            if (eq <= 0) continue;
            var key = line[..eq].Trim();
            var value = line[(eq + 1)..].Trim();
            if (value.Length >= 2 && value[0] == '\'' && value[^1] == '\'')
                value = value[1..^1];
            else if (value.Length >= 2 && value[0] == '"' && value[^1] == '"')
                value = value[1..^1];
            if (key.Length > 0 && key.All(c => char.IsLetterOrDigit(c) || c == '_'))
                result[key] = value;
        }
        return result;
    }

    /* Splits an Azure storage connection string on ';', first '=' per
       segment (keys may themselves end in '=' padding). */
    public static Dictionary<string, string> ParseConnectionString(string connectionString)
    {
        var result = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        if (string.IsNullOrWhiteSpace(connectionString)) return result;
        foreach (var segment in connectionString.Split(';'))
        {
            var eq = segment.IndexOf('=');
            if (eq <= 0) continue;
            var key = segment[..eq].Trim();
            var value = segment[(eq + 1)..].Trim();
            if (key.Length > 0) result[key] = value;
        }
        return result;
    }

    public static string DefaultStorageConnectionString(string account) =>
        $"DefaultEndpointsProtocol=http;AccountName={account};AccountKey={FallbackStorageKey};" +
        $"BlobEndpoint=http://localhost.floci.io:4577/{account};" +
        $"QueueEndpoint=http://localhost.floci.io:4577/{account}-queue;" +
        $"TableEndpoint=http://localhost.floci.io:4577/{account}-table;";

    /* Cosmos DB master-key authorization header (known-vector tested). */
    public static string CosmosAuthorizationHeader(
        string verb, string resourceType, string resourceLink, string xMsDate, string masterKeyBase64)
    {
        var payload = $"{verb.ToLowerInvariant()}\n{resourceType.ToLowerInvariant()}\n" +
                      $"{resourceLink.ToLowerInvariant()}\n{xMsDate.ToLowerInvariant()}\n\n";
        var key = Convert.FromBase64String(masterKeyBase64);
        using var hmac = new HMACSHA256(key);
        var sig = Convert.ToBase64String(hmac.ComputeHash(Encoding.UTF8.GetBytes(payload)));
        return $"type=master&ver=1.0&sig={sig}";
    }

    public static string? ParseJsonVersionField(string text)
    {
        try
        {
            using var doc = JsonDocument.Parse(text);
            if (doc.RootElement.ValueKind == JsonValueKind.Object &&
                doc.RootElement.TryGetProperty("version", out var v) &&
                v.ValueKind == JsonValueKind.String)
                return v.GetString();
        }
        catch (JsonException) { /* not JSON */ }
        return null;
    }

    /* Default MyFunctionApp location: walk up to the `floci-lab` folder and
       take ../MyFunctionApp (test-lab/MyFunctionApp); fall back to 6 levels
       up from bin/Debug/net11.0 (↑3 project dir, ↑4 api, ↑5 floci-lab,
       ↑6 test-lab). */
    public static string ResolveDefaultFunctionProjectDir(string baseDirectory)
    {
        var dir = new DirectoryInfo(baseDirectory);
        for (var cur = dir; cur is not null; cur = cur.Parent)
        {
            if (string.Equals(cur.Name, "floci-lab", StringComparison.Ordinal) && cur.Parent is not null)
                return Path.Combine(cur.Parent.FullName, "MyFunctionApp");
        }
        var up = dir;
        for (var i = 0; i < 6 && up.Parent is not null; i++) up = up.Parent;
        return Path.Combine(up.FullName, "MyFunctionApp");
    }

    public static string EscapeODataStringLiteral(string value) => value.Replace("'", "''");

    /* ---------------------------------------------------------- process helper */

    public static async Task<RealProcResult> RunProcessAsync(
        string fileName, IReadOnlyList<string> arguments,
        IReadOnlyDictionary<string, string>? environment,
        int timeoutMs, CancellationToken cancellationToken = default)
    {
        var psi = new ProcessStartInfo
        {
            FileName = fileName,
            UseShellExecute = false,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            CreateNoWindow = true,
        };
        foreach (var arg in arguments) psi.ArgumentList.Add(arg);
        if (environment is not null)
            foreach (var (k, v) in environment) psi.Environment[k] = v;

        Process proc;
        try { proc = Process.Start(psi)!; }
        catch (Exception ex) { return new RealProcResult(-1, "", ex.Message, false); }

        using (proc)
        {
            var stdoutTask = proc.StandardOutput.ReadToEndAsync();
            var stderrTask = proc.StandardError.ReadToEndAsync();
            using var cts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            cts.CancelAfter(timeoutMs);
            var timedOut = false;
            try { await proc.WaitForExitAsync(cts.Token); }
            catch (OperationCanceledException)
            {
                timedOut = true;
                try { proc.Kill(entireProcessTree: true); } catch (Exception) { /* already gone */ }
            }
            var all = Task.WhenAll(stdoutTask, stderrTask);
            var done = await Task.WhenAny(all, Task.Delay(5000));
            string stdout = "", stderr = "";
            if (done == all)
            {
                try { stdout = await stdoutTask; } catch (Exception) { /* ignore */ }
                try { stderr = await stderrTask; } catch (Exception) { /* ignore */ }
            }
            return new RealProcResult(timedOut ? -1 : proc.ExitCode, stdout, stderr, timedOut);
        }
    }

    /* ------------------------------------------------------------ floci env */

    private static async Task<Dictionary<string, string>> GetFlociEnvAsync(CancellationToken ct)
    {
        if (_flociEnv is not null) return _flociEnv;
        await EnvGate.WaitAsync(ct);
        try
        {
            if (_flociEnv is not null) return _flociEnv;
            var env = new Dictionary<string, string>(StringComparer.Ordinal);
            var floci = FindOnPath("floci");
            if (floci is not null)
            {
                var r = await RunProcessAsync("/bin/bash", ["-c", $"\"{floci}\" az env -o text"], null, 15000, ct);
                if (r.ExitCode == 0)
                    env = ParseEnvExports(r.Stdout);
            }
            if (env.TryGetValue("AZURE_CONFIG_DIR", out var cfg) && !string.IsNullOrWhiteSpace(cfg))
                _azureConfigDir = cfg;
            /* Only cache a useful parse; otherwise let the next call retry. */
            if (env.ContainsKey("AZURE_STORAGE_CONNECTION_STRING"))
                _flociEnv = env;
            return env;
        }
        finally { EnvGate.Release(); }
    }

    private static async Task<string> GetStorageConnectionStringAsync(CancellationToken ct)
    {
        var env = await GetFlociEnvAsync(ct);
        if (env.TryGetValue("AZURE_STORAGE_CONNECTION_STRING", out var cs) && !string.IsNullOrWhiteSpace(cs))
            return cs;
        var processEnv = Environment.GetEnvironmentVariable("AZURE_STORAGE_CONNECTION_STRING");
        if (!string.IsNullOrWhiteSpace(processEnv)) return processEnv;
        return DefaultStorageConnectionString(Account);
    }

    private static async Task<RealProcResult> RunAzAsync(
        IReadOnlyList<string> args, CancellationToken ct, int timeoutMs = 30000)
    {
        var az = FindOnPath("az");
        if (az is null) return new RealProcResult(-1, "", "az CLI not found on PATH", false);
        var conn = await GetStorageConnectionStringAsync(ct);
        var env = new Dictionary<string, string> { ["AZURE_STORAGE_CONNECTION_STRING"] = conn };
        if (_azureConfigDir is not null) env["AZURE_CONFIG_DIR"] = _azureConfigDir;
        return await RunProcessAsync(az, args, env, timeoutMs, ct);
    }

    private static IResult AzFailure(RealProcResult r, string action)
    {
        var text = $"{r.Stdout}\n{r.Stderr}".Trim();
        if (r.TimedOut)
            return Error(502, $"{action} timed out: {Excerpt(text)}");
        var lower = text.ToLowerInvariant();
        if (lower.Contains("please run 'az login'") || lower.Contains("az login") && lower.Contains("setup"))
            return Error(503, $"{action} failed: az is not logged in to the emulator. Run `floci az setup` once, then retry. {Excerpt(text)}");
        if (lower.Contains("blobnotfound") || lower.Contains("containernotfound") ||
            lower.Contains("tablenotfound") || lower.Contains("does not exist") ||
            lower.Contains("not found"))
            return Error(404, $"{action} failed: {Excerpt(text)}");
        if (lower.Contains("alreadyexists") || lower.Contains("already exists"))
            return Error(409, $"{action} failed: {Excerpt(text)}");
        if (lower.Contains("unauthorized") || lower.Contains("authenticationfailed") || lower.Contains("forbidden"))
            return Error(503, $"{action} failed (auth): run `floci az setup` to point az at the emulator, then retry. {Excerpt(text)}");
        return Error(502, $"{action} failed (exit {r.ExitCode}): {Excerpt(text)}");
    }

    /* ------------------------------------------------------------- http helper */

    private static async Task<(int Status, string Body)> SendHttpAsync(
        HttpMethod method, string url, string? jsonBody,
        IReadOnlyDictionary<string, string>? headers, int timeoutMs,
        CancellationToken ct = default)
    {
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        cts.CancelAfter(timeoutMs);
        using var req = new HttpRequestMessage(method, url);
        if (jsonBody is not null)
        {
            var content = new StringContent(jsonBody, Encoding.UTF8, "application/json");
            req.Content = content;
        }
        if (headers is not null)
        {
            foreach (var (k, v) in headers)
            {
                if (string.Equals(k, "Content-Type", StringComparison.OrdinalIgnoreCase) && req.Content is not null)
                    req.Content.Headers.ContentType = new System.Net.Http.Headers.MediaTypeHeaderValue(v);
                else
                    req.Headers.TryAddWithoutValidation(k, v);
            }
        }
        using var resp = await Http.SendAsync(req, cts.Token);
        var body = await resp.Content.ReadAsStringAsync(cts.Token);
        return ((int)resp.StatusCode, body);
    }

    private static IResult UpstreamError(int status, string body, string action)
    {
        var code = status >= 400 && status < 500 ? status : 502;
        return Error(code, $"{action} failed (HTTP {status}): {Excerpt(body)}");
    }

    private static JsonElement? TryParseJson(string text)
    {
        try
        {
            using var doc = JsonDocument.Parse(text);
            return doc.RootElement.Clone();
        }
        catch (JsonException) { return null; }
    }

    private static string? JsonString(JsonElement el, string prop)
    {
        return el.ValueKind == JsonValueKind.Object && el.TryGetProperty(prop, out var v) &&
               v.ValueKind == JsonValueKind.String ? v.GetString() : null;
    }

    private static string? JsonStringAnyCase(JsonElement el, string prop)
    {
        if (el.ValueKind != JsonValueKind.Object) return null;
        foreach (var p in el.EnumerateObject())
            if (string.Equals(p.Name, prop, StringComparison.OrdinalIgnoreCase) &&
                p.Value.ValueKind == JsonValueKind.String)
                return p.Value.GetString();
        return null;
    }

    /* ================================================================== endpoints */

    public static void MapRealCore(WebApplication app)
    {
        /* ---- status ---- */
        app.MapGet("/api/real/status", (CancellationToken ct) => StatusAsync(ct));

        /* ---- blob ---- */
        app.MapGet("/api/real/blob/containers", (CancellationToken ct) => BlobListContainersAsync(ct));
        app.MapPost("/api/real/blob/containers", (RealNameRequest? req, CancellationToken ct) => BlobCreateContainerAsync(req, ct));
        app.MapPost("/api/real/blob/containers/{c}/upload", (string c, RealUploadRequest? req, CancellationToken ct) => BlobUploadAsync(c, req, ct));
        app.MapGet("/api/real/blob/containers/{c}/blobs", (string c, CancellationToken ct) => BlobListBlobsAsync(c, ct));
        app.MapGet("/api/real/blob/containers/{c}/blobs/{b}", (string c, string b, CancellationToken ct) => BlobDownloadAsync(c, b, ct));
        app.MapDelete("/api/real/blob/containers/{c}", (string c, CancellationToken ct) => BlobDeleteContainerAsync(c, ct));
        app.MapDelete("/api/real/blob/containers/{c}/blobs/{b}", (string c, string b, CancellationToken ct) => BlobDeleteBlobAsync(c, b, ct));

        /* ---- table ---- */
        app.MapGet("/api/real/table/tables", (CancellationToken ct) => TableListAsync(ct));
        app.MapPost("/api/real/table/tables", (RealNameRequest? req, CancellationToken ct) => TableCreateAsync(req, ct));
        app.MapPost("/api/real/table/tables/{t}/entities", (string t, RealTableEntityRequest? req, CancellationToken ct) => TableUpsertEntityAsync(t, req, ct));
        app.MapGet("/api/real/table/tables/{t}/entities", (string t, HttpRequest request, CancellationToken ct) => TableQueryAsync(t, request, ct));
        app.MapDelete("/api/real/table/tables/{t}/entities/{rk}", (string t, string rk, HttpRequest request, CancellationToken ct) => TableDeleteEntityAsync(t, rk, request, ct));

        /* ---- key vault ---- */
        app.MapGet("/api/real/kv/vaults", (CancellationToken ct) => KvListVaultsAsync(ct));
        app.MapPost("/api/real/kv/vaults", (RealNameRequest? req, CancellationToken ct) => KvCreateVaultAsync(req, ct));
        app.MapPut("/api/real/kv/vaults/{v}/secrets/{s}", (string v, string s, RealSecretRequest? req, CancellationToken ct) => KvSetSecretAsync(v, s, req, ct));
        app.MapGet("/api/real/kv/vaults/{v}/secrets/{s}", (string v, string s, CancellationToken ct) => KvGetSecretAsync(v, s, ct));
        app.MapGet("/api/real/kv/vaults/{v}/secrets", (string v, CancellationToken ct) => KvListSecretsAsync(v, ct));

        /* ---- cosmos ---- */
        app.MapGet("/api/real/cosmos/dbs", (CancellationToken ct) => CosmosListDbsAsync(ct));
        app.MapPost("/api/real/cosmos/dbs", (RealCosmosDbRequest? req, CancellationToken ct) => CosmosCreateDbAsync(req, ct));
        app.MapGet("/api/real/cosmos/dbs/{db}/containers", (string db, CancellationToken ct) => CosmosListContainersAsync(db, ct));
        app.MapPost("/api/real/cosmos/dbs/{db}/containers", (string db, RealCosmosContainerRequest? req, CancellationToken ct) => CosmosCreateContainerAsync(db, req, ct));
        app.MapPost("/api/real/cosmos/dbs/{db}/containers/{c}/items", (string db, string c, RealCosmosItemRequest? req, CancellationToken ct) => CosmosCreateItemAsync(db, c, req, ct));
        app.MapGet("/api/real/cosmos/dbs/{db}/containers/{c}/items/{id}", (string db, string c, string id, HttpRequest request, CancellationToken ct) => CosmosGetItemAsync(db, c, id, request, ct));
        app.MapDelete("/api/real/cosmos/dbs/{db}/containers/{c}/items/{id}", (string db, string c, string id, HttpRequest request, CancellationToken ct) => CosmosDeleteItemAsync(db, c, id, request, ct));
        app.MapPost("/api/real/cosmos/dbs/{db}/containers/{c}/items/query", (string db, string c, RealCosmosQueryRequest? req, CancellationToken ct) => CosmosQueryAsync(db, c, req, ct));

        /* ---- functions ---- */
        app.MapPost("/api/real/functions/deploy", (RealDeployRequest? req, CancellationToken ct) => FunctionsDeployAsync(req, ct));
        app.MapGet("/api/real/functions/invoke/{appName}/{fn}", (string appName, string fn, HttpRequest request, CancellationToken ct) => FunctionsInvokeAsync(appName, fn, request, ct));
    }

    /* ---------------------------------------------------------------- status */

    private static async Task<IResult> StatusAsync(CancellationToken ct)
    {
        var reachable = false;
        string? version = null;
        try
        {
            var (status, body) = await SendHttpAsync(HttpMethod.Get, $"{EmulatorUrl}/health", null, null, 5000, ct);
            reachable = status == 200;
            version = ParseJsonVersionField(body);
        }
        catch (Exception) { reachable = false; }

        var floci = FindOnPath("floci");
        if (floci is not null)
        {
            var r = await RunProcessAsync(floci, ["az", "status", "-o", "json"], null, 10000, ct);
            var v = r.ExitCode == 0 ? ParseJsonVersionField(r.Stdout) : null;
            if (v is not null) version = v;
        }

        return Results.Json(new
        {
            reachable,
            account = Account,
            endpoint = EmulatorUrl,
            uiUrl = UiUrl,
            azCli = IsOnPath("az"),
            version,
        });
    }

    /* ------------------------------------------------------------------ blob */

    private static async Task<IResult> BlobListContainersAsync(CancellationToken ct)
    {
        var r = await RunAzAsync(["storage", "container", "list", "-o", "json"], ct);
        if (r.ExitCode != 0) return AzFailure(r, "az storage container list");
        var arr = TryParseJson(r.Stdout);
        if (arr is null || arr.Value.ValueKind != JsonValueKind.Array)
            return Error(502, $"az storage container list: unparseable output: {Excerpt(r.Stdout)}");
        var containers = new List<object>();
        foreach (var el in arr.Value.EnumerateArray())
        {
            var name = JsonString(el, "name") ?? "";
            string? pub = null, modified = null, etag = null;
            if (el.TryGetProperty("properties", out var props) && props.ValueKind == JsonValueKind.Object)
            {
                pub = JsonString(props, "publicAccess");
                modified = JsonString(props, "lastModified");
                etag = JsonString(props, "etag");
            }
            containers.Add(new { name, publicAccess = pub, lastModified = modified, etag });
        }
        return Results.Json(new { containers });
    }

    private static async Task<IResult> BlobCreateContainerAsync(RealNameRequest? req, CancellationToken ct)
    {
        var name = req?.Name?.Trim() ?? "";
        if (name.Length == 0) return Error(400, "container name is required");
        var r = await RunAzAsync(["storage", "container", "create", "--name", name, "-o", "json"], ct);
        if (r.ExitCode != 0)
        {
            var text = $"{r.Stdout}\n{r.Stderr}";
            if (text.Contains("AlreadyExists", StringComparison.OrdinalIgnoreCase) ||
                text.Contains("already exists", StringComparison.OrdinalIgnoreCase))
                return Results.Json(new { name, created = false }, statusCode: 200);
            return AzFailure(r, $"az storage container create {name}");
        }
        var created = true;
        var parsed = TryParseJson(r.Stdout);
        if (parsed is not null && parsed.Value.ValueKind == JsonValueKind.Object &&
            parsed.Value.TryGetProperty("created", out var c) && c.ValueKind == JsonValueKind.False)
            created = false;
        return Results.Json(new { name, created }, statusCode: created ? 201 : 200);
    }

    private static async Task<IResult> BlobUploadAsync(string container, RealUploadRequest? req, CancellationToken ct)
    {
        var blobName = req?.Name ?? "";
        if (blobName.Length == 0) return Error(400, "blob name is required");
        var content = req?.Content ?? "";
        var tmpDir = Path.Combine(Path.GetTempPath(), "floci-lab-real");
        Directory.CreateDirectory(tmpDir);
        var tmpFile = Path.Combine(tmpDir, Guid.NewGuid().ToString("N") + ".tmp");
        try
        {
            await File.WriteAllTextAsync(tmpFile, content, Encoding.UTF8, ct);
            var r = await RunAzAsync(
                ["storage", "blob", "upload", "--container-name", container, "--name", blobName,
                 "--file", tmpFile, "--no-progress", "--overwrite", "-o", "json"], ct);
            if (r.ExitCode != 0) return AzFailure(r, $"az storage blob upload {container}/{blobName}");
            string? etag = null;
            var parsed = TryParseJson(r.Stdout);
            if (parsed is not null) etag = JsonString(parsed.Value, "etag");
            return Results.Json(new { container, name = blobName, size = Encoding.UTF8.GetByteCount(content), etag });
        }
        finally
        {
            try { File.Delete(tmpFile); } catch (Exception) { /* best effort */ }
        }
    }

    private static async Task<IResult> BlobListBlobsAsync(string container, CancellationToken ct)
    {
        var r = await RunAzAsync(["storage", "blob", "list", "--container-name", container, "-o", "json"], ct);
        if (r.ExitCode != 0) return AzFailure(r, $"az storage blob list {container}");
        var arr = TryParseJson(r.Stdout);
        if (arr is null || arr.Value.ValueKind != JsonValueKind.Array)
            return Error(502, $"az storage blob list: unparseable output: {Excerpt(r.Stdout)}");
        var blobs = new List<object>();
        foreach (var el in arr.Value.EnumerateArray())
        {
            var name = JsonString(el, "name") ?? "";
            long? size = null;
            string? contentType = null, modified = null, etag = null;
            if (el.TryGetProperty("properties", out var props) && props.ValueKind == JsonValueKind.Object)
            {
                if (props.TryGetProperty("contentLength", out var cl) && cl.ValueKind == JsonValueKind.Number)
                    size = cl.GetInt64();
                if (props.TryGetProperty("contentSettings", out var cs) && cs.ValueKind == JsonValueKind.Object)
                    contentType = JsonString(cs, "contentType");
                modified = JsonString(props, "lastModified");
                etag = JsonString(props, "etag");
            }
            blobs.Add(new { name, size, contentType, lastModified = modified, etag });
        }
        return Results.Json(new { container, blobs });
    }

    private static async Task<IResult> BlobDownloadAsync(string container, string blob, CancellationToken ct)
    {
        var tmpDir = Path.Combine(Path.GetTempPath(), "floci-lab-real");
        Directory.CreateDirectory(tmpDir);
        var tmpFile = Path.Combine(tmpDir, Guid.NewGuid().ToString("N") + ".dl");
        try
        {
            /* `--file -` makes az print JSON metadata on stdout instead of the
               content, so download to a temp file and read that (binary-safe). */
            var r = await RunAzAsync(
                ["storage", "blob", "download", "--container-name", container, "--name", blob,
                 "--no-progress", "--file", tmpFile, "-o", "json"], ct);
            if (r.ExitCode != 0) return AzFailure(r, $"az storage blob download {container}/{blob}");
            var content = await File.ReadAllTextAsync(tmpFile, Encoding.UTF8, ct);
            return Results.Json(new { container, name = blob, content, size = Encoding.UTF8.GetByteCount(content) });
        }
        finally
        {
            try { File.Delete(tmpFile); } catch (Exception) { /* best effort */ }
        }
    }

    private static async Task<IResult> BlobDeleteContainerAsync(string container, CancellationToken ct)
    {
        var r = await RunAzAsync(["storage", "container", "delete", "--name", container, "-o", "json"], ct);
        if (r.ExitCode != 0) return AzFailure(r, $"az storage container delete {container}");
        return Results.Json(new { container, deleted = true });
    }

    private static async Task<IResult> BlobDeleteBlobAsync(string container, string blob, CancellationToken ct)
    {
        var r = await RunAzAsync(
            ["storage", "blob", "delete", "--container-name", container, "--name", blob, "-o", "json"], ct);
        if (r.ExitCode != 0) return AzFailure(r, $"az storage blob delete {container}/{blob}");
        return Results.Json(new { container, name = blob, deleted = true });
    }

    /* ----------------------------------------------------------------- table */

    private static async Task<IResult> TableListAsync(CancellationToken ct)
    {
        var r = await RunAzAsync(["storage", "table", "list", "-o", "json"], ct);
        if (r.ExitCode != 0) return AzFailure(r, "az storage table list");
        var arr = TryParseJson(r.Stdout);
        if (arr is not null && arr.Value.ValueKind == JsonValueKind.Array)
        {
            var tables = arr.Value.EnumerateArray()
                .Select(el => new { name = JsonString(el, "name") ?? JsonString(el, "TableName") ?? "" })
                .ToList();
            return Results.Json(new { tables });
        }
        if (arr is not null && arr.Value.ValueKind == JsonValueKind.Object &&
            arr.Value.TryGetProperty("value", out var val) && val.ValueKind == JsonValueKind.Array)
        {
            var tables = val.EnumerateArray().Select(el => new { name = JsonString(el, "name") ?? "" }).ToList();
            return Results.Json(new { tables });
        }
        return Error(502, $"az storage table list: unparseable output: {Excerpt(r.Stdout)}");
    }

    private static async Task<IResult> TableCreateAsync(RealNameRequest? req, CancellationToken ct)
    {
        var name = req?.Name?.Trim() ?? "";
        if (name.Length == 0) return Error(400, "table name is required");
        var r = await RunAzAsync(["storage", "table", "create", "--name", name, "-o", "json"], ct);
        if (r.ExitCode != 0)
        {
            var text = $"{r.Stdout}\n{r.Stderr}";
            if (text.Contains("AlreadyExists", StringComparison.OrdinalIgnoreCase) ||
                text.Contains("already exists", StringComparison.OrdinalIgnoreCase))
                return Results.Json(new { name, created = false }, statusCode: 200);
            return AzFailure(r, $"az storage table create {name}");
        }
        var created = true;
        var parsed = TryParseJson(r.Stdout);
        if (parsed is not null && parsed.Value.ValueKind == JsonValueKind.Object &&
            parsed.Value.TryGetProperty("created", out var c) && c.ValueKind == JsonValueKind.False)
            created = false;
        return Results.Json(new { name, created }, statusCode: created ? 201 : 200);
    }

    private static string PropertyValueToString(JsonElement v) => v.ValueKind switch
    {
        JsonValueKind.String => v.GetString() ?? "",
        JsonValueKind.Number => v.GetRawText(),
        JsonValueKind.True => "true",
        JsonValueKind.False => "false",
        _ => v.GetRawText(),
    };

    private static async Task<IResult> TableUpsertEntityAsync(string table, RealTableEntityRequest? req, CancellationToken ct)
    {
        var pk = req?.PartitionKey ?? "";
        var rk = req?.RowKey ?? "";
        if (pk.Length == 0) return Error(400, "partitionKey is required");
        if (rk.Length == 0) return Error(400, "rowKey is required");

        var pairs = new List<string> { $"PartitionKey={pk}", $"RowKey={rk}" };
        var props = req?.Properties;
        if (props is not null)
        {
            var p = props.Value;
            if (p.ValueKind == JsonValueKind.Object)
            {
                foreach (var prop in p.EnumerateObject())
                {
                    if (string.Equals(prop.Name, "PartitionKey", StringComparison.OrdinalIgnoreCase) ||
                        string.Equals(prop.Name, "RowKey", StringComparison.OrdinalIgnoreCase))
                        continue;
                    if (prop.Value.ValueKind == JsonValueKind.Null) continue;
                    pairs.Add($"{prop.Name}={PropertyValueToString(prop.Value)}");
                }
            }
            else if (p.ValueKind == JsonValueKind.String)
            {
                foreach (var pair in (p.GetString() ?? "").Split(',', StringSplitOptions.RemoveEmptyEntries))
                {
                    var t = pair.Trim();
                    if (t.Length > 0) pairs.Add(t);
                }
            }
        }

        var args = new List<string> { "storage", "entity", "insert", "--table-name", table, "--entity" };
        args.AddRange(pairs);
        /* insert --if-exists merge == upsert semantics. */
        args.AddRange(["--if-exists", "merge", "-o", "json"]);
        var r = await RunAzAsync(args, ct);
        if (r.ExitCode != 0) return AzFailure(r, $"az storage entity insert {table}");
        string? etag = null;
        var parsed = TryParseJson(r.Stdout);
        if (parsed is not null) etag = JsonString(parsed.Value, "etag");
        return Results.Json(new { table, partitionKey = pk, rowKey = rk, etag });
    }

    private static string? QueryParam(HttpRequest request, params string[] names)
    {
        foreach (var n in names)
            if (request.Query.TryGetValue(n, out var v) && !string.IsNullOrWhiteSpace(v.ToString()))
                return v.ToString();
        return null;
    }

    private static async Task<IResult> TableQueryAsync(string table, HttpRequest request, CancellationToken ct)
    {
        var pk = QueryParam(request, "pk", "partitionKey");
        var args = new List<string> { "storage", "entity", "query", "--table-name", table };
        if (pk is not null)
            args.AddRange(["--filter", $"PartitionKey eq '{EscapeODataStringLiteral(pk)}'"]);
        args.AddRange(["-o", "json"]);
        var r = await RunAzAsync(args, ct);
        if (r.ExitCode != 0) return AzFailure(r, $"az storage entity query {table}");
        var parsed = TryParseJson(r.Stdout);
        if (parsed is null || parsed.Value.ValueKind != JsonValueKind.Object ||
            !parsed.Value.TryGetProperty("items", out var items) || items.ValueKind != JsonValueKind.Array)
            return Error(502, $"az storage entity query: unparseable output: {Excerpt(r.Stdout)}");
        var entities = items.EnumerateArray().Select(el => el.Clone()).ToList();
        return Results.Json(new { table, partitionKey = pk, entities, count = entities.Count });
    }

    private static async Task<IResult> TableDeleteEntityAsync(string table, string rk, HttpRequest request, CancellationToken ct)
    {
        var pk = QueryParam(request, "pk", "partitionKey");
        if (pk is null) return Error(400, "pk (partition key) query parameter is required");
        var r = await RunAzAsync(
            ["storage", "entity", "delete", "--table-name", table, "--partition-key", pk, "--row-key", rk, "-o", "json"], ct);
        if (r.ExitCode != 0) return AzFailure(r, $"az storage entity delete {table}");
        return Results.Json(new { table, partitionKey = pk, rowKey = rk, deleted = true });
    }

    /* ------------------------------------------------------------- key vault
       Vaults via ARM; secrets via REST (Bearer dummy token — the emulator
       rejects only header-less requests) with the vault-less path fallback,
       then `az keyvault` as the last resort (503 + setup hint). */

    private static string ArmVaultsUrl() =>
        $"{EmulatorUrl}/subscriptions/{SubscriptionIdValue}/resourceGroups/{ResourceGroup}" +
        "/providers/Microsoft.KeyVault/vaults?api-version=2023-07-01";

    private static object NormalizeVault(JsonElement el) => new
    {
        name = JsonString(el, "name") ?? "",
        location = JsonString(el, "location"),
        vaultUri = el.TryGetProperty("properties", out var p) ? JsonString(p, "vaultUri") : null,
        provisioningState = el.TryGetProperty("properties", out var p2) ? JsonString(p2, "provisioningState") : null,
    };

    private static async Task<IResult> KvListVaultsAsync(CancellationToken ct)
    {
        try
        {
            var (status, body) = await SendHttpAsync(HttpMethod.Get, ArmVaultsUrl(), null, null, 30000, ct);
            if (status < 200 || status >= 300) return UpstreamError(status, body, "ARM vault list");
            var parsed = TryParseJson(body);
            if (parsed is null || parsed.Value.ValueKind != JsonValueKind.Object ||
                !parsed.Value.TryGetProperty("value", out var val) || val.ValueKind != JsonValueKind.Array)
                return Error(502, $"ARM vault list: unparseable output: {Excerpt(body)}");
            var vaults = val.EnumerateArray().Select(NormalizeVault).ToList();
            return Results.Json(new { vaults });
        }
        catch (Exception ex) { return Error(503, $"emulator unreachable at {EmulatorUrl}: {Excerpt(ex.Message)}"); }
    }

    private static async Task<IResult> KvCreateVaultAsync(RealNameRequest? req, CancellationToken ct)
    {
        var name = req?.Name?.Trim() ?? "";
        if (name.Length == 0) return Error(400, "vault name is required");
        var url = $"{EmulatorUrl}/subscriptions/{SubscriptionIdValue}/resourceGroups/{ResourceGroup}" +
                  $"/providers/Microsoft.KeyVault/vaults/{Uri.EscapeDataString(name)}?api-version=2023-07-01";
        var payload = JsonSerializer.Serialize(new
        {
            location = Region,
            properties = new
            {
                sku = new { family = "A", name = "standard" },
                tenantId = SubscriptionIdValue,
                accessPolicies = Array.Empty<object>(),
            },
        });
        try
        {
            var (status, body) = await SendHttpAsync(HttpMethod.Put, url, payload, null, 30000, ct);
            if (status < 200 || status >= 300) return UpstreamError(status, body, $"ARM vault create {name}");
            var parsed = TryParseJson(body);
            if (parsed is not null && parsed.Value.ValueKind == JsonValueKind.Object)
                return Results.Json(NormalizeVault(parsed.Value), statusCode: status == 200 ? 200 : 201);
            return Results.Json(new { name, vaultUri = (string?)null, location = Region }, statusCode: 201);
        }
        catch (Exception ex) { return Error(503, $"emulator unreachable at {EmulatorUrl}: {Excerpt(ex.Message)}"); }
    }

    private sealed record KvRestResult(int Status, string Body, bool Unauthorized);

    private static async Task<KvRestResult> KvRestAsync(
        HttpMethod method, string vault, string? secret, string? jsonBody, CancellationToken ct)
    {
        var headers = new Dictionary<string, string> { ["Authorization"] = "Bearer devstoreaccount1" };
        async Task<(int, string)> Try(string url) =>
            await SendHttpAsync(method, url, jsonBody, headers, 30000, ct);

        var vSeg = Uri.EscapeDataString(vault);
        var sSeg = secret is null ? "" : "/" + Uri.EscapeDataString(secret);
        var primary = $"{EmulatorUrl}/{Account}-keyvault/vaults/{vSeg}/secrets{sSeg}?api-version=7.4";
        var (status, body) = await Try(primary);
        if (status == 401 || status == 403) return new KvRestResult(status, body, true);
        /* Emulator quirk (probed): vault-segment path 404s with
           "Resource not found: vaults/..." while the vault-less path works. */
        if (status == 404 && body.Contains("Resource not found: vaults/", StringComparison.Ordinal))
        {
            var fallback = $"{EmulatorUrl}/{Account}-keyvault/secrets{sSeg}?api-version=7.4";
            (status, body) = await Try(fallback);
            if (status == 401 || status == 403) return new KvRestResult(status, body, true);
        }
        return new KvRestResult(status, body, false);
    }

    private static IResult KvSetupHint(string action) => Error(503,
        $"{action}: Key Vault data plane requires auth and `az keyvault` is not signed in to the emulator. " +
        "Run `floci az setup` once (points az at the emulator), then retry.");

    private static async Task<RealProcResult> RunAzKvAsync(IReadOnlyList<string> args, CancellationToken ct)
    {
        var az = FindOnPath("az");
        if (az is null) return new RealProcResult(-1, "", "az CLI not found on PATH", false);
        var env = new Dictionary<string, string>();
        var cfg = _azureConfigDir ?? Environment.GetEnvironmentVariable("AZURE_CONFIG_DIR");
        if (!string.IsNullOrWhiteSpace(cfg)) env["AZURE_CONFIG_DIR"] = cfg;
        var conn = await GetStorageConnectionStringAsync(ct);
        env["AZURE_STORAGE_CONNECTION_STRING"] = conn;
        return await RunProcessAsync(az, args, env, 30000, ct);
    }

    private static bool AzKvUnauthorized(RealProcResult r)
    {
        var t = $"{r.Stdout}\n{r.Stderr}".ToLowerInvariant();
        return r.ExitCode != 0 && (t.Contains("az login") || t.Contains("unauthorized") ||
                                   t.Contains("please run") || t.Contains("not logged") || t.Contains("credentials"));
    }

    private static string? SecretNameFromId(string? id)
    {
        if (string.IsNullOrEmpty(id)) return null;
        var parts = id.TrimEnd('/').Split('/');
        /* https://{vault}.vault.azure.net/secrets/{name}/{version} */
        var idx = Array.IndexOf(parts, "secrets");
        return idx >= 0 && idx + 1 < parts.Length ? parts[idx + 1] : parts[^1];
    }

    private static string? SecretVersionFromId(string? id)
    {
        if (string.IsNullOrEmpty(id)) return null;
        var parts = id.TrimEnd('/').Split('/');
        var idx = Array.IndexOf(parts, "secrets");
        return idx >= 0 && idx + 2 < parts.Length ? parts[idx + 2] : null;
    }

    private static object NormalizeSecret(JsonElement el, string vault)
    {
        var id = JsonString(el, "id");
        var enabled = true;
        if (el.TryGetProperty("attributes", out var attrs) && attrs.ValueKind == JsonValueKind.Object &&
            attrs.TryGetProperty("enabled", out var en) && en.ValueKind == JsonValueKind.False)
            enabled = false;
        return new
        {
            vault,
            name = SecretNameFromId(id) ?? "",
            id,
            value = JsonString(el, "value"),
            version = SecretVersionFromId(id),
            enabled,
            contentType = JsonString(el, "contentType"),
        };
    }

    private static async Task<IResult> KvSetSecretAsync(string vault, string secret, RealSecretRequest? req, CancellationToken ct)
    {
        var value = req?.Value ?? "";
        try
        {
            var payload = JsonSerializer.Serialize(new { value });
            var r = await KvRestAsync(HttpMethod.Put, vault, secret, payload, ct);
            if (!r.Unauthorized)
            {
                if (r.Status >= 200 && r.Status < 300)
                {
                    var parsed = TryParseJson(r.Body);
                    if (parsed is not null && parsed.Value.ValueKind == JsonValueKind.Object)
                        return Results.Json(NormalizeSecret(parsed.Value, vault));
                    return Results.Json(new { vault, name = secret, value });
                }
                return UpstreamError(r.Status, r.Body, $"KV secret set {vault}/{secret}");
            }
        }
        catch (Exception ex) { return Error(503, $"emulator unreachable at {EmulatorUrl}: {Excerpt(ex.Message)}"); }

        var azr = await RunAzKvAsync(
            ["keyvault", "secret", "set", "--vault-name", vault, "--name", secret, "--value", value, "-o", "json"], ct);
        if (AzKvUnauthorized(azr)) return KvSetupHint($"KV secret set {vault}/{secret}");
        if (azr.ExitCode != 0) return AzFailure(azr, $"az keyvault secret set {vault}/{secret}");
        var parsedAz = TryParseJson(azr.Stdout);
        if (parsedAz is not null && parsedAz.Value.ValueKind == JsonValueKind.Object)
            return Results.Json(NormalizeSecret(parsedAz.Value, vault));
        return Results.Json(new { vault, name = secret, value });
    }

    private static async Task<IResult> KvGetSecretAsync(string vault, string secret, CancellationToken ct)
    {
        try
        {
            var r = await KvRestAsync(HttpMethod.Get, vault, secret, null, ct);
            if (!r.Unauthorized)
            {
                if (r.Status >= 200 && r.Status < 300)
                {
                    var parsed = TryParseJson(r.Body);
                    if (parsed is not null && parsed.Value.ValueKind == JsonValueKind.Object)
                        return Results.Json(NormalizeSecret(parsed.Value, vault));
                    return Error(502, $"KV secret get: unparseable output: {Excerpt(r.Body)}");
                }
                return UpstreamError(r.Status, r.Body, $"KV secret get {vault}/{secret}");
            }
        }
        catch (Exception ex) { return Error(503, $"emulator unreachable at {EmulatorUrl}: {Excerpt(ex.Message)}"); }

        var azr = await RunAzKvAsync(
            ["keyvault", "secret", "show", "--vault-name", vault, "--name", secret, "-o", "json"], ct);
        if (AzKvUnauthorized(azr)) return KvSetupHint($"KV secret get {vault}/{secret}");
        if (azr.ExitCode != 0) return AzFailure(azr, $"az keyvault secret show {vault}/{secret}");
        var parsedAz = TryParseJson(azr.Stdout);
        if (parsedAz is not null && parsedAz.Value.ValueKind == JsonValueKind.Object)
            return Results.Json(NormalizeSecret(parsedAz.Value, vault));
        return Error(502, $"az keyvault secret show: unparseable output: {Excerpt(azr.Stdout)}");
    }

    private static async Task<IResult> KvListSecretsAsync(string vault, CancellationToken ct)
    {
        try
        {
            var r = await KvRestAsync(HttpMethod.Get, vault, null, null, ct);
            if (!r.Unauthorized)
            {
                if (r.Status >= 200 && r.Status < 300)
                {
                    var parsed = TryParseJson(r.Body);
                    if (parsed is not null && parsed.Value.ValueKind == JsonValueKind.Object &&
                        parsed.Value.TryGetProperty("value", out var val) && val.ValueKind == JsonValueKind.Array)
                    {
                        var secrets = val.EnumerateArray().Select(el => NormalizeSecret(el, vault)).ToList();
                        return Results.Json(new { vault, secrets });
                    }
                    return Error(502, $"KV secret list: unparseable output: {Excerpt(r.Body)}");
                }
                return UpstreamError(r.Status, r.Body, $"KV secret list {vault}");
            }
        }
        catch (Exception ex) { return Error(503, $"emulator unreachable at {EmulatorUrl}: {Excerpt(ex.Message)}"); }

        var azr = await RunAzKvAsync(
            ["keyvault", "secret", "list", "--vault-name", vault, "-o", "json"], ct);
        if (AzKvUnauthorized(azr)) return KvSetupHint($"KV secret list {vault}");
        if (azr.ExitCode != 0) return AzFailure(azr, $"az keyvault secret list {vault}");
        var parsedAz = TryParseJson(azr.Stdout);
        if (parsedAz is not null && parsedAz.Value.ValueKind == JsonValueKind.Array)
        {
            var secrets = parsedAz.Value.EnumerateArray().Select(el => NormalizeSecret(el, vault)).ToList();
            return Results.Json(new { vault, secrets });
        }
        return Error(502, $"az keyvault secret list: unparseable output: {Excerpt(azr.Stdout)}");
    }

    /* ---------------------------------------------------------------- cosmos
       Signed (master key) first; unsigned retry on 401/403 (both probed OK). */

    private static string CosmosBase() => $"{EmulatorUrl}/{Account}-cosmos";

    private static async Task<(int Status, string Body)> CosmosSendAsync(
        HttpMethod method, string path, string resourceType, string resourceLink,
        string? jsonBody, IReadOnlyDictionary<string, string>? extraHeaders,
        int timeoutMs, CancellationToken ct)
    {
        var url = CosmosBase() + path;
        var date = DateTime.UtcNow.ToString("r", CultureInfo.InvariantCulture);
        var headers = new Dictionary<string, string>
        {
            ["x-ms-version"] = "2020-04-01",
            ["x-ms-date"] = date,
            ["Authorization"] = CosmosAuthorizationHeader(method.Method, resourceType, resourceLink, date, CosmosMasterKey),
        };
        if (extraHeaders is not null)
            foreach (var (k, v) in extraHeaders) headers[k] = v;

        var (status, body) = await SendHttpAsync(method, url, jsonBody, headers, timeoutMs, ct);
        if (status == 401 || status == 403)
        {
            var unsigned = new Dictionary<string, string>(headers);
            unsigned.Remove("Authorization");
            (status, body) = await SendHttpAsync(method, url, jsonBody, unsigned, timeoutMs, ct);
        }
        return (status, body);
    }

    private static IResult CosmosUpstream(int status, string body, string action)
    {
        if (status == 401 || status == 403)
            return Error(502, $"{action} failed: Cosmos auth rejected by emulator (HTTP {status}): {Excerpt(body)}");
        return UpstreamError(status, body, action);
    }

    private static string LinkSeg(string s) => Uri.EscapeDataString(s);

    private static async Task<IResult> CosmosListDbsAsync(CancellationToken ct)
    {
        try
        {
            var (status, body) = await CosmosSendAsync(HttpMethod.Get, "/dbs", "dbs", "dbs", null, null, 30000, ct);
            if (status < 200 || status >= 300) return CosmosUpstream(status, body, "Cosmos list dbs");
            var parsed = TryParseJson(body);
            if (parsed is null || parsed.Value.ValueKind != JsonValueKind.Object ||
                !parsed.Value.TryGetProperty("Databases", out var dbs) || dbs.ValueKind != JsonValueKind.Array)
                return Error(502, $"Cosmos list dbs: unparseable output: {Excerpt(body)}");
            var list = dbs.EnumerateArray()
                .Select(el => new { id = JsonString(el, "id") ?? "", name = JsonString(el, "id") ?? "", rid = JsonString(el, "_rid") })
                .ToList();
            return Results.Json(new { dbs = list });
        }
        catch (Exception ex) { return Error(503, $"emulator unreachable at {EmulatorUrl}: {Excerpt(ex.Message)}"); }
    }

    private static async Task<IResult> CosmosCreateDbAsync(RealCosmosDbRequest? req, CancellationToken ct)
    {
        var id = (req?.Id ?? req?.Name ?? "").Trim();
        if (id.Length == 0) return Error(400, "id is required");
        try
        {
            var payload = JsonSerializer.Serialize(new { id });
            var (status, body) = await CosmosSendAsync(HttpMethod.Post, "/dbs", "dbs", "dbs", payload, null, 30000, ct);
            if (status < 200 || status >= 300) return CosmosUpstream(status, body, $"Cosmos create db {id}");
            return Results.Json(new { id, name = id }, statusCode: 201);
        }
        catch (Exception ex) { return Error(503, $"emulator unreachable at {EmulatorUrl}: {Excerpt(ex.Message)}"); }
    }

    private static async Task<IResult> CosmosListContainersAsync(string db, CancellationToken ct)
    {
        try
        {
            var (status, body) = await CosmosSendAsync(
                HttpMethod.Get, $"/dbs/{LinkSeg(db)}/colls", "colls", $"dbs/{db}", null, null, 30000, ct);
            if (status < 200 || status >= 300) return CosmosUpstream(status, body, $"Cosmos list containers {db}");
            var parsed = TryParseJson(body);
            if (parsed is null || parsed.Value.ValueKind != JsonValueKind.Object ||
                !parsed.Value.TryGetProperty("DocumentCollections", out var colls) || colls.ValueKind != JsonValueKind.Array)
                return Error(502, $"Cosmos list containers: unparseable output: {Excerpt(body)}");
            var containers = colls.EnumerateArray().Select(el =>
            {
                string? pkPath = null;
                if (el.TryGetProperty("partitionKey", out var pk) && pk.ValueKind == JsonValueKind.Object &&
                    pk.TryGetProperty("paths", out var paths) && paths.ValueKind == JsonValueKind.Array &&
                    paths.GetArrayLength() > 0)
                    pkPath = paths[0].GetString();
                var cid = JsonString(el, "id") ?? "";
                return new { id = cid, name = cid, partitionKeyPath = pkPath };
            }).ToList();
            return Results.Json(new { db, containers });
        }
        catch (Exception ex) { return Error(503, $"emulator unreachable at {EmulatorUrl}: {Excerpt(ex.Message)}"); }
    }

    private static async Task<IResult> CosmosCreateContainerAsync(string db, RealCosmosContainerRequest? req, CancellationToken ct)
    {
        var id = (req?.Id ?? req?.Name ?? "").Trim();
        if (id.Length == 0) return Error(400, "container id is required");
        var pkPath = req?.PartitionKeyPath ?? req?.PartitionKey ?? "/category";
        if (!pkPath.StartsWith('/')) pkPath = "/" + pkPath;
        try
        {
            var payload = JsonSerializer.Serialize(new
            {
                id,
                partitionKey = new { paths = new[] { pkPath }, kind = "Hash" },
            });
            var (status, body) = await CosmosSendAsync(
                HttpMethod.Post, $"/dbs/{LinkSeg(db)}/colls", "colls", $"dbs/{db}", payload, null, 30000, ct);
            if (status < 200 || status >= 300) return CosmosUpstream(status, body, $"Cosmos create container {db}/{id}");
            return Results.Json(new { id, name = id, partitionKeyPath = pkPath }, statusCode: 201);
        }
        catch (Exception ex) { return Error(503, $"emulator unreachable at {EmulatorUrl}: {Excerpt(ex.Message)}"); }
    }

    private static async Task<string?> CosmosPartitionKeyFieldAsync(string db, string container, CancellationToken ct)
    {
        try
        {
            var (status, body) = await CosmosSendAsync(HttpMethod.Get,
                $"/dbs/{LinkSeg(db)}/colls/{LinkSeg(container)}", "colls", $"dbs/{db}/colls/{container}",
                null, null, 10000, ct);
            if (status < 200 || status >= 300) return null;
            var parsed = TryParseJson(body);
            if (parsed is not null && parsed.Value.ValueKind == JsonValueKind.Object &&
                parsed.Value.TryGetProperty("partitionKey", out var pk) && pk.ValueKind == JsonValueKind.Object &&
                pk.TryGetProperty("paths", out var paths) && paths.ValueKind == JsonValueKind.Array &&
                paths.GetArrayLength() > 0)
            {
                var p = paths[0].GetString();
                return string.IsNullOrEmpty(p) ? null : p.TrimStart('/');
            }
        }
        catch (Exception) { /* fall through: proceed without pk field injection */ }
        return null;
    }

    private static JsonObject CosmosItemObject(JsonElement? bodyEl, string id, string? pkField, string? partitionKey)
    {
        JsonObject obj;
        if (bodyEl is null) obj = new JsonObject();
        else if (bodyEl.Value.ValueKind == JsonValueKind.String)
        {
            var raw = bodyEl.Value.GetString();
            obj = string.IsNullOrWhiteSpace(raw)
                ? new JsonObject()
                : (JsonNode.Parse(raw) as JsonObject) ?? new JsonObject();
        }
        else if (bodyEl.Value.ValueKind == JsonValueKind.Object)
        {
            obj = (JsonNode.Parse(bodyEl.Value.GetRawText()) as JsonObject) ?? new JsonObject();
        }
        else obj = new JsonObject();

        obj["id"] = id;
        if (!string.IsNullOrEmpty(pkField) && !string.IsNullOrEmpty(partitionKey) && obj[pkField!] is null)
            obj[pkField!] = partitionKey;
        return obj;
    }

    private static Dictionary<string, string> PartitionKeyHeader(string? pk)
    {
        var h = new Dictionary<string, string>();
        if (!string.IsNullOrEmpty(pk))
            h["x-ms-documentdb-partitionkey"] = JsonSerializer.Serialize(new[] { pk });
        return h;
    }

    private static async Task<IResult> CosmosCreateItemAsync(string db, string container, RealCosmosItemRequest? req, CancellationToken ct)
    {
        var id = req?.Id ?? "";
        if (string.IsNullOrWhiteSpace(id)) return Error(400, "item id is required");
        try
        {
            var pkField = await CosmosPartitionKeyFieldAsync(db, container, ct);
            var obj = CosmosItemObject(req?.Body, id, pkField, req?.PartitionKey);
            var extra = new Dictionary<string, string>();
            if (req?.Upsert == true) extra["x-ms-documentdb-isupsert"] = "true";
            var (status, body) = await CosmosSendAsync(HttpMethod.Post,
                $"/dbs/{LinkSeg(db)}/colls/{LinkSeg(container)}/docs", "docs",
                $"dbs/{db}/colls/{container}/docs", obj.ToJsonString(), extra, 30000, ct);
            /* Emulator quirk (probed): x-ms-documentdb-isupsert 409s when the
               (id, pk) already exists in the same partition, while a PUT
               replace succeeds. Fall back: upsert 409 -> PUT replace ->
               (PUT 404 means truly absent) plain POST create. */
            if (req?.Upsert == true && status == 409)
            {
                var pkValue = req.PartitionKey ??
                    (pkField is not null && obj[pkField] is not null ? obj[pkField]!.GetValue<string>() : null);
                var (putStatus, putBody) = await CosmosSendAsync(HttpMethod.Put,
                    $"/dbs/{LinkSeg(db)}/colls/{LinkSeg(container)}/docs/{LinkSeg(id)}", "docs",
                    $"dbs/{db}/colls/{container}/docs/{id}", obj.ToJsonString(),
                    PartitionKeyHeader(pkValue), 30000, ct);
                if (putStatus >= 200 && putStatus < 300) { status = putStatus; body = putBody; }
                else if (putStatus == 404)
                {
                    (status, body) = await CosmosSendAsync(HttpMethod.Post,
                        $"/dbs/{LinkSeg(db)}/colls/{LinkSeg(container)}/docs", "docs",
                        $"dbs/{db}/colls/{container}/docs", obj.ToJsonString(),
                        new Dictionary<string, string>(), 30000, ct);
                }
            }
            if (status < 200 || status >= 300) return CosmosUpstream(status, body, $"Cosmos create item {db}/{container}/{id}");
            var parsed = TryParseJson(body);
            if (parsed is not null && parsed.Value.ValueKind == JsonValueKind.Object)
                return Results.Json(new { item = parsed.Value }, statusCode: status);
            return Results.Json(new { item = obj }, statusCode: status);
        }
        catch (Exception ex) { return Error(503, $"emulator unreachable at {EmulatorUrl}: {Excerpt(ex.Message)}"); }
    }

    private static async Task<IResult> CosmosGetItemAsync(string db, string container, string id, HttpRequest request, CancellationToken ct)
    {
        var pk = QueryParam(request, "pk", "partitionKey");
        try
        {
            var (status, body) = await CosmosSendAsync(HttpMethod.Get,
                $"/dbs/{LinkSeg(db)}/colls/{LinkSeg(container)}/docs/{LinkSeg(id)}", "docs",
                $"dbs/{db}/colls/{container}/docs/{id}", null, PartitionKeyHeader(pk), 30000, ct);
            if (status < 200 || status >= 300) return CosmosUpstream(status, body, $"Cosmos get item {db}/{container}/{id}");
            var parsed = TryParseJson(body);
            if (parsed is not null && parsed.Value.ValueKind == JsonValueKind.Object)
                return Results.Json(new { item = parsed.Value });
            return Error(502, $"Cosmos get item: unparseable output: {Excerpt(body)}");
        }
        catch (Exception ex) { return Error(503, $"emulator unreachable at {EmulatorUrl}: {Excerpt(ex.Message)}"); }
    }

    private static async Task<IResult> CosmosDeleteItemAsync(string db, string container, string id, HttpRequest request, CancellationToken ct)
    {
        var pk = QueryParam(request, "pk", "partitionKey");
        try
        {
            var (status, body) = await CosmosSendAsync(HttpMethod.Delete,
                $"/dbs/{LinkSeg(db)}/colls/{LinkSeg(container)}/docs/{LinkSeg(id)}", "docs",
                $"dbs/{db}/colls/{container}/docs/{id}", null, PartitionKeyHeader(pk), 30000, ct);
            if (status < 200 || status >= 300) return CosmosUpstream(status, body, $"Cosmos delete item {db}/{container}/{id}");
            return Results.Json(new { db, container, id, partitionKey = pk, deleted = true });
        }
        catch (Exception ex) { return Error(503, $"emulator unreachable at {EmulatorUrl}: {Excerpt(ex.Message)}"); }
    }

    private static async Task<IResult> CosmosQueryAsync(string db, string container, RealCosmosQueryRequest? req, CancellationToken ct)
    {
        var sql = req?.Sql ?? req?.Query ?? "SELECT * FROM c";
        if (string.IsNullOrWhiteSpace(sql)) sql = "SELECT * FROM c";
        try
        {
            var extra = new Dictionary<string, string>
            {
                ["x-ms-documentdb-isquery"] = "true",
                ["Content-Type"] = "application/query+json",
            };
            var payload = JsonSerializer.Serialize(new { query = sql, parameters = Array.Empty<object>() });
            var (status, body) = await CosmosSendAsync(HttpMethod.Post,
                $"/dbs/{LinkSeg(db)}/colls/{LinkSeg(container)}/docs", "docs",
                $"dbs/{db}/colls/{container}/docs", payload, extra, 30000, ct);
            if (status < 200 || status >= 300) return CosmosUpstream(status, body, $"Cosmos query {db}/{container}");
            var parsed = TryParseJson(body);
            if (parsed is not null && parsed.Value.ValueKind == JsonValueKind.Object &&
                parsed.Value.TryGetProperty("Documents", out var docs) && docs.ValueKind == JsonValueKind.Array)
            {
                var items = docs.EnumerateArray().Select(el => el.Clone()).ToList();
                return Results.Json(new { items, count = items.Count });
            }
            return Error(502, $"Cosmos query: unparseable output: {Excerpt(body)}");
        }
        catch (Exception ex) { return Error(503, $"emulator unreachable at {EmulatorUrl}: {Excerpt(ex.Message)}"); }
    }

    /* -------------------------------------------------------------- functions
       Mirrors deploy.sh: ensure runtime image, dotnet publish, zip from the
       publish root, PUT admin app, PUT function (zipBase64), invoke check. */

    private static string FunctionsBase() => $"{EmulatorUrl}/{Account}-functions";

    private static async Task<IResult> FunctionsDeployAsync(RealDeployRequest? req, CancellationToken ct)
    {
        var steps = new List<string>();
        var appName = req?.AppName?.Trim() ?? "";
        if (appName.Length == 0) return Error(400, "appName is required");
        var functionName = string.IsNullOrWhiteSpace(req?.FunctionName) ? "HelloHttp" : req!.FunctionName!.Trim();

        string projectDir;
        var requested = req?.ProjectDir;
        if (!string.IsNullOrWhiteSpace(requested))
            projectDir = Path.GetFullPath(requested!);
        else if (!string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("FLOCI_LAB_FUNCTION_PROJECT")))
            projectDir = Path.GetFullPath(Environment.GetEnvironmentVariable("FLOCI_LAB_FUNCTION_PROJECT")!);
        else
            projectDir = ResolveDefaultFunctionProjectDir(AppContext.BaseDirectory);

        steps.Add($"Resolving function project: {projectDir}");
        if (!Directory.Exists(projectDir))
            return Results.Json(new { error = $"function project directory not found: {projectDir}", steps }, statusCode: 400);

        const string image = "mcr.microsoft.com/azure-functions/dotnet-isolated:4-dotnet-isolated10.0";
        var docker = FindOnPath("docker");
        if (docker is not null)
        {
            steps.Add($"Ensuring runtime image {image}");
            var inspect = await RunProcessAsync(docker, ["image", "inspect", image], null, 30000, ct);
            if (inspect.ExitCode != 0)
            {
                steps.Add("Pulling runtime image (linux/amd64) — this can take a while…");
                var pull = await RunProcessAsync(docker, ["pull", "--platform", "linux/amd64", image], null, 600000, ct);
                if (pull.ExitCode != 0)
                    steps.Add($"WARNING: docker pull failed: {Excerpt(Tail(pull.Stderr + pull.Stdout), 400)}");
                else
                    steps.Add("Runtime image present.");
            }
            else steps.Add("Runtime image present.");
        }
        else steps.Add("docker not found on PATH; skipping runtime image ensure.");

        var tmpRoot = Path.Combine(Path.GetTempPath(), "floci-lab-real", Guid.NewGuid().ToString("N"));
        var publishDir = Path.Combine(tmpRoot, "publish");
        var zipPath = Path.Combine(tmpRoot, "fn.zip");
        try
        {
            Directory.CreateDirectory(tmpRoot);
            var dotnet = FindOnPath("dotnet") ?? "/usr/local/share/dotnet/dotnet";
            steps.Add($"Publishing {projectDir} (dotnet publish -c Release)…");
            var pub = await RunProcessAsync(dotnet,
                ["publish", projectDir, "-c", "Release", "-o", publishDir, "--nologo", "-v", "q"],
                null, 180000, ct);
            if (pub.ExitCode != 0)
                return Results.Json(new
                {
                    error = $"dotnet publish failed (exit {pub.ExitCode}): {Excerpt(Tail(pub.Stderr + "\n" + pub.Stdout))}",
                    steps,
                }, statusCode: 502);
            steps.Add("Publish succeeded.");
            if (!Directory.Exists(Path.Combine(publishDir, ".azurefunctions")))
                return Results.Json(new
                {
                    error = "publish output is missing .azurefunctions/ at its root — refusing to deploy a nested zip.",
                    steps,
                }, statusCode: 502);

            steps.Add("Packaging publish output (zip from publish root)…");
            ZipFile.CreateFromDirectory(publishDir, zipPath);
            var zipBytes = await File.ReadAllBytesAsync(zipPath, ct);
            steps.Add($"Packaged {zipBytes.Length} bytes.");

            var scriptRoot = $"/home/site/wwwroot/{functionName}";
            steps.Add($"Creating/updating function app '{appName}' (DOTNET-ISOLATED|10.0, script root {scriptRoot})…");
            var appPayload = JsonSerializer.Serialize(new
            {
                runtime = "dotnet-isolated",
                linuxFxVersion = "DOTNET-ISOLATED|10.0",
                environment = new Dictionary<string, string> { ["AzureWebJobsScriptRoot"] = scriptRoot },
            });
            var (appStatus, appBody) = await SendHttpAsync(HttpMethod.Put,
                $"{FunctionsBase()}/admin/apps/{Uri.EscapeDataString(appName)}", appPayload, null, 60000, ct);
            if (appStatus < 200 || appStatus >= 300)
                return Results.Json(new { error = $"create app failed (HTTP {appStatus}): {Excerpt(appBody)}", steps }, statusCode: 502);
            steps.Add($"App '{appName}' ready (HTTP {appStatus}).");

            steps.Add($"Deploying function '{functionName}'…");
            var fnPayload = JsonSerializer.Serialize(new
            {
                handler = "MyFunctionApp",
                timeoutSeconds = 60,
                zipBase64 = Convert.ToBase64String(zipBytes),
            });
            var (fnStatus, fnBody) = await SendHttpAsync(HttpMethod.Put,
                $"{FunctionsBase()}/admin/apps/{Uri.EscapeDataString(appName)}/functions/{Uri.EscapeDataString(functionName)}",
                fnPayload, null, 120000, ct);
            if (fnStatus < 200 || fnStatus >= 300)
                return Results.Json(new { error = $"deploy function failed (HTTP {fnStatus}): {Excerpt(fnBody)}", steps }, statusCode: 502);
            steps.Add($"Function '{functionName}' deployed (HTTP {fnStatus}).");

            steps.Add("Invoking deployed function (name=Deploy)…");
            int invokedStatus;
            string invokedBody;
            try
            {
                (invokedStatus, invokedBody) = await SendHttpAsync(HttpMethod.Get,
                    $"{FunctionsBase()}/api/{Uri.EscapeDataString(appName)}/{Uri.EscapeDataString(functionName)}?name=Deploy",
                    null, null, 300000, ct);
            }
            catch (Exception ex)
            {
                return Results.Json(new
                {
                    error = $"invoke after deploy failed: {Excerpt(ex.Message)}",
                    steps, appName, functionName,
                    invoked = new { status = 0, body = "" },
                }, statusCode: 502);
            }
            steps.Add($"Invoke returned HTTP {invokedStatus}: {Excerpt(invokedBody, 200)}");
            return Results.Json(new
            {
                steps,
                appName,
                functionName,
                invoked = new { status = invokedStatus, body = invokedBody },
            });
        }
        finally
        {
            try { Directory.Delete(tmpRoot, recursive: true); } catch (Exception) { /* best effort */ }
        }
    }

    private static async Task<IResult> FunctionsInvokeAsync(string appName, string fn, HttpRequest request, CancellationToken ct)
    {
        var name = QueryParam(request, "name");
        var url = $"{FunctionsBase()}/api/{Uri.EscapeDataString(appName)}/{Uri.EscapeDataString(fn)}" +
                  (name is null ? "" : $"?name={Uri.EscapeDataString(name)}");
        try
        {
            var (status, body) = await SendHttpAsync(HttpMethod.Get, url, null, null, 300000, ct);
            return Results.Json(new { status, body });
        }
        catch (Exception ex)
        {
            return Error(502, $"function invoke unreachable at {EmulatorUrl}: {Excerpt(ex.Message)}");
        }
    }
}

/* ------------------------------------------------------------------ requests */

public sealed class RealNameRequest
{
    public string? Name { get; set; }
}

public sealed class RealUploadRequest
{
    public string? Name { get; set; }
    public string? Content { get; set; }
}

public sealed class RealTableEntityRequest
{
    public string? PartitionKey { get; set; }
    public string? RowKey { get; set; }
    public JsonElement? Properties { get; set; }
}

public sealed class RealSecretRequest
{
    public string? Value { get; set; }
}

public sealed class RealCosmosDbRequest
{
    public string? Id { get; set; }
    public string? Name { get; set; }
}

public sealed class RealCosmosContainerRequest
{
    public string? Id { get; set; }
    public string? Name { get; set; }
    public string? PartitionKeyPath { get; set; }
    public string? PartitionKey { get; set; }
}

public sealed class RealCosmosItemRequest
{
    public string? Id { get; set; }
    public string? PartitionKey { get; set; }
    public JsonElement? Body { get; set; }
    public bool? Upsert { get; set; }
}

public sealed class RealCosmosQueryRequest
{
    public string? Sql { get; set; }
    public string? Query { get; set; }
}

public sealed class RealDeployRequest
{
    public string? AppName { get; set; }
    public string? ProjectDir { get; set; }
    public string? FunctionName { get; set; }
}

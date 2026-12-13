using System.Text.Json;
using System.Text.Json.Serialization;
using FlociLab.Api;

var builder = WebApplication.CreateBuilder(args);

// The Angular dev server proxies /api here (proxy.conf.json). Port 5080 is
// the lab contract; keep it independent of launch profiles.
builder.WebHost.UseUrls("http://localhost:5080");

builder.Services.AddCors(options =>
{
    options.AddPolicy("lab", policy => policy
        .WithOrigins("http://localhost:4200", "http://127.0.0.1:4200")
        .AllowAnyHeader()
        .AllowAnyMethod());
});

builder.Services.ConfigureHttpJsonOptions(options =>
{
    options.SerializerOptions.PropertyNamingPolicy = JsonNamingPolicy.CamelCase;
    options.SerializerOptions.DefaultIgnoreCondition = JsonIgnoreCondition.Never;
    options.SerializerOptions.Converters.Add(new StatusValueConverter());
});

builder.Services.AddSingleton<LabEngine>();
builder.Services.AddSingleton<PipelineRunner>();

var app = builder.Build();
app.UseCors("lab");

var engine = app.Services.GetRequiredService<LabEngine>();
var runner = app.Services.GetRequiredService<PipelineRunner>();

IResult Error(int status, string message) => Results.Json(new { error = message }, statusCode: status);

LabState Dto() => engine.Snapshot();

/* Uniform error mapping: Key Vault denied → 403, missing resource → 404,
   Cosmos/Table conflicts → 409, stale etag → 412, other lab errors → 400. */
IResult Run(Func<IResult> body)
{
    try { return body(); }
    catch (ForbiddenException ex) { return Error(403, ex.Message); }
    catch (NotFoundException ex) { return Error(404, ex.Message); }
    catch (ConflictException ex) { return Error(409, ex.Message); }
    catch (PreconditionException ex) { return Error(412, ex.Message); }
    catch (LabException ex) { return Error(400, ex.Message); }
}

/* Copies handed to the serializer so live state is never serialized outside the gate. */
SbMessage CloneMsg(SbMessage m) => new()
{
    Id = m.Id, Body = m.Body, EnqueuedAt = m.EnqueuedAt,
    DeliveryCount = m.DeliveryCount, LockedBy = m.LockedBy, LockToken = m.LockToken, LockedUntilUtc = m.LockedUntilUtc, DeadLetterReason = m.DeadLetterReason,
};

EhEvent CloneEvt(EhEvent e) => new()
{
    Offset = e.Offset, Partition = e.Partition, Body = e.Body,
    EnqueuedAt = e.EnqueuedAt, PartitionKey = e.PartitionKey,
};

/* ------------------------------------------------------------------ health */
app.MapGet("/api/health", () => Results.Json(new { ok = true }));

/* ------------------------------------------------------------------- state */
app.MapGet("/api/state", () => Results.Json(Dto()));

app.MapPost("/api/lab/reset", () =>
{
    engine.Reset();
    return Results.Json(Dto());
});

app.MapPost("/api/lab/setup", (SetupRequest? request) =>
{
    var ops = request?.Ops ?? [];
    try
    {
        engine.Reset();
        engine.Locked(s =>
        {
            LabEngine.ApplySetup(s, ops);
            LabEngine.Log(s, "info", $"Lab setup applied ({ops.Count} ops).");
            return true;
        });
        return Results.Json(Dto());
    }
    catch (LabException ex)
    {
        return Error(400, ex.Message);
    }
});

/* -------------------------------------------------------------------- apps */
app.MapPost("/api/apps", (CreateAppRequest? request) =>
{
    try
    {
        engine.Locked(s =>
        {
            LabEngine.CreateApp(s, request?.Name ?? "", request?.Stack ?? "", request?.Runtime,
                request?.ScriptRoot, request?.Settings, request?.Status, request?.Plan);
            return true;
        });
        return Results.Json(Dto());
    }
    catch (LabException ex)
    {
        return Error(400, ex.Message);
    }
});

app.MapPatch("/api/apps/{name}", (string name, PatchAppRequest? request) =>
{
    try
    {
        engine.Locked(s =>
        {
            LabEngine.UpdateApp(s, name, request?.Stack, request?.ScriptRoot, request?.Status, request?.Plan);
            return true;
        });
        return Results.Json(Dto());
    }
    catch (LabException ex)
    {
        return Error(400, ex.Message);
    }
});

app.MapPut("/api/apps/{name}/settings/{key}", (string name, string key, SettingRequest? request) =>
{
    try
    {
        engine.Locked(s =>
        {
            LabEngine.SetSetting(s, name, key, request?.Value ?? "");
            return true;
        });
        return Results.Json(Dto());
    }
    catch (LabException ex)
    {
        return Error(400, ex.Message);
    }
});

app.MapDelete("/api/apps/{name}/settings/{key}", (string name, string key) =>
{
    try
    {
        engine.Locked(s =>
        {
            LabEngine.RemoveSetting(s, name, key);
            return true;
        });
        return Results.Json(Dto());
    }
    catch (LabException ex)
    {
        return Error(400, ex.Message);
    }
});

app.MapPost("/api/apps/{name}/deploy", (string name, DeployRequest? request) =>
{
    try
    {
        engine.Locked(s =>
        {
            LabEngine.Deploy(s, name, request?.Slot ?? "production", "manual");
            return true;
        });
        return Results.Json(Dto());
    }
    catch (LabException ex)
    {
        return Error(400, ex.Message);
    }
});

app.MapPost("/api/apps/{name}/swap", (string name, SwapRequest? request) =>
{
    try
    {
        var source = request?.Source ?? "staging";
        var target = request?.Target ?? "production";
        engine.Locked(s =>
        {
            LabEngine.Swap(s, name, source, target);
            return true;
        });
        return Results.Json(Dto());
    }
    catch (LabException ex)
    {
        return Error(400, ex.Message);
    }
});

app.MapGet("/api/apps/{name}/invoke/{function}", (string name, string function, HttpRequest request) =>
{
    // `name` is already a route value, so read the ?name= query explicitly.
    var queryName = request.Query.TryGetValue("name", out var n) ? n.ToString() : null;
    var slot = request.Query.TryGetValue("slot", out var s) ? s.ToString() : null;
    var result = engine.Locked(s => LabEngine.Invoke(s, name, function, queryName, slot));
    return Results.Json(new { result, state = Dto() });
});

/* ------------------------------------------------------- data-plane: functions */
app.MapPost("/api/apps/{name}/functions", (string name, AddFunctionRequest? request) =>
    Run(() =>
    {
        engine.Locked(s =>
        {
            LabEngine.AddFunction(s, name, request?.Name ?? "", request?.Methods, request?.Trigger);
            return true;
        });
        return Results.Json(Dto());
    }));

app.MapPost("/api/apps/{name}/identity/assign", (string name) =>
    Run(() =>
    {
        engine.Locked(s =>
        {
            LabEngine.AssignIdentity(s, name);
            return true;
        });
        return Results.Json(Dto());
    }));

app.MapPost("/api/apps/{name}/triggers/{fn}/fire", (string name, string fn) =>
    Run(() =>
    {
        var result = engine.Locked(s => LabEngine.FireTrigger(s, name, fn));
        return Results.Json(
            new { status = result.Status, body = result.Body, invocations = result.Invocations },
            statusCode: result.Status == 200 ? 200 : result.Status);
    }));

/* ------------------------------------------------------------ data-plane: blob */
app.MapPost("/api/storage/containers", (CreateContainerRequest? request) =>
    Run(() =>
    {
        engine.Locked(s =>
        {
            DataServices.CreateContainer(s, request?.Name ?? "", request?.PublicAccess);
            return true;
        });
        return Results.Json(Dto());
    }));

app.MapPost("/api/storage/containers/{container}/blobs", (string container, UploadBlobRequest? request) =>
    Run(() =>
    {
        engine.Locked(s =>
        {
            DataServices.UploadBlob(s, container, request?.Name ?? "", request?.Content, request?.ContentType);
            return true;
        });
        return Results.Json(Dto());
    }));

app.MapGet("/api/storage/containers/{container}/blobs/{blob}", (string container, string blob) =>
    Run(() =>
    {
        var item = engine.Locked(s =>
        {
            var b = DataServices.GetBlob(s, container, blob);
            return new BlobItem { Name = b.Name, Content = b.Content, Size = b.Size, ContentType = b.ContentType, LastModified = b.LastModified };
        });
        return Results.Json(new { blob = item });
    }));

app.MapDelete("/api/storage/containers/{container}/blobs/{blob}", (string container, string blob) =>
    Run(() =>
    {
        engine.Locked(s =>
        {
            DataServices.DeleteBlob(s, container, blob);
            return true;
        });
        return Results.Json(Dto());
    }));

/* ------------------------------------------------------ data-plane: service bus */
app.MapPost("/api/sb/queues", (SbQueueRequest? request) =>
    Run(() =>
    {
        engine.Locked(s =>
        {
            DataServices.CreateQueue(s, request?.Name ?? "");
            return true;
        });
        return Results.Json(Dto());
    }));

app.MapPost("/api/sb/topics", (SbTopicRequest? request) =>
    Run(() =>
    {
        engine.Locked(s =>
        {
            DataServices.CreateTopic(s, request?.Name ?? "", request?.Subscriptions);
            return true;
        });
        return Results.Json(Dto());
    }));

app.MapPost("/api/sb/queues/{name}/messages", (string name, SbMessageRequest? request) =>
    Run(() =>
    {
        engine.Locked(s =>
        {
            DataServices.SendToQueue(s, name, request?.Body ?? "");
            return true;
        });
        return Results.Json(Dto());
    }));

app.MapPost("/api/sb/queues/{name}/receive", (string name, SbReceiveRequest? request) =>
    Run(() =>
    {
        var messages = engine.Locked(s =>
            DataServices.ReceiveFromQueue(s, name, request?.Max ?? 1).Select(CloneMsg).ToList());
        return Results.Json(new { messages });
    }));

app.MapPost("/api/sb/queues/{name}/complete", (string name, LockTokenRequest? request) =>
    Run(() =>
    {
        engine.Locked(s =>
        {
            DataServices.CompleteInQueue(s, name, request?.LockToken);
            return true;
        });
        return Results.Json(Dto());
    }));

app.MapPost("/api/sb/queues/{name}/abandon", (string name, LockTokenRequest? request) =>
    Run(() =>
    {
        engine.Locked(s =>
        {
            DataServices.AbandonInQueue(s, name, request?.LockToken);
            return true;
        });
        return Results.Json(Dto());
    }));

app.MapPost("/api/sb/topics/{name}/messages", (string name, SbMessageRequest? request) =>
    Run(() =>
    {
        engine.Locked(s =>
        {
            DataServices.SendToTopic(s, name, request?.Body ?? "");
            return true;
        });
        return Results.Json(Dto());
    }));

app.MapPost("/api/sb/topics/{name}/subscriptions/{sub}/receive", (string name, string sub, SbReceiveRequest? request) =>
    Run(() =>
    {
        var messages = engine.Locked(s =>
            DataServices.ReceiveFromSubscription(s, name, sub, request?.Max ?? 1).Select(CloneMsg).ToList());
        return Results.Json(new { messages });
    }));

app.MapPost("/api/sb/topics/{name}/subscriptions/{sub}/complete", (string name, string sub, LockTokenRequest? request) =>
    Run(() =>
    {
        engine.Locked(s =>
        {
            DataServices.CompleteInSubscription(s, name, sub, request?.LockToken);
            return true;
        });
        return Results.Json(Dto());
    }));

app.MapPost("/api/sb/topics/{name}/subscriptions/{sub}/abandon", (string name, string sub, LockTokenRequest? request) =>
    Run(() =>
    {
        engine.Locked(s =>
        {
            DataServices.AbandonInSubscription(s, name, sub, request?.LockToken);
            return true;
        });
        return Results.Json(Dto());
    }));

/* ------------------------------------------- data-plane: service bus explorer */
app.MapPost("/api/sb/queues/{name}/purge", (string name) =>
    Run(() =>
    {
        var purged = engine.Locked(s => DataServices.PurgeQueue(s, name));
        return Results.Json(new { purged, state = Dto() });
    }));

app.MapPost("/api/sb/topics/{name}/subscriptions/{sub}/purge", (string name, string sub) =>
    Run(() =>
    {
        var purged = engine.Locked(s => DataServices.PurgeSubscription(s, name, sub));
        return Results.Json(new { purged, state = Dto() });
    }));

app.MapPost("/api/sb/queues/{name}/deadletters/{messageId}/resend", (string name, string messageId) =>
    Run(() =>
    {
        engine.Locked(s =>
        {
            DataServices.ResendDeadLetterFromQueue(s, name, messageId);
            return true;
        });
        return Results.Json(Dto());
    }));

app.MapPost("/api/sb/topics/{name}/subscriptions/{sub}/deadletters/{messageId}/resend", (string name, string sub, string messageId) =>
    Run(() =>
    {
        engine.Locked(s =>
        {
            DataServices.ResendDeadLetterFromSubscription(s, name, sub, messageId);
            return true;
        });
        return Results.Json(Dto());
    }));

app.MapPost("/api/sb/topics/{name}/subscriptions", (string name, SbSubscriptionRequest? request) =>
    Run(() =>
    {
        engine.Locked(s =>
        {
            DataServices.CreateSubscription(s, name, request?.Name);
            return true;
        });
        return Results.Json(Dto());
    }));

app.MapDelete("/api/sb/queues/{name}", (string name) =>
    Run(() =>
    {
        engine.Locked(s =>
        {
            DataServices.DeleteQueue(s, name);
            return true;
        });
        return Results.Json(Dto());
    }));

app.MapDelete("/api/sb/topics/{name}", (string name) =>
    Run(() =>
    {
        engine.Locked(s =>
        {
            DataServices.DeleteTopic(s, name);
            return true;
        });
        return Results.Json(Dto());
    }));

app.MapDelete("/api/sb/topics/{name}/subscriptions/{sub}", (string name, string sub) =>
    Run(() =>
    {
        engine.Locked(s =>
        {
            DataServices.DeleteSubscription(s, name, sub);
            return true;
        });
        return Results.Json(Dto());
    }));

/* ----------------------------------------------------- data-plane: event hubs */
app.MapPost("/api/eh/hubs", (CreateEventHubRequest? request) =>
    Run(() =>
    {
        engine.Locked(s =>
        {
            DataServices.CreateHub(s, request?.Name ?? "", request?.Partitions);
            return true;
        });
        return Results.Json(Dto());
    }));

app.MapPost("/api/eh/hubs/{name}/events", (string name, SendEventRequest? request) =>
    Run(() =>
    {
        engine.Locked(s =>
        {
            DataServices.SendEvent(s, name, request?.Body ?? "", request?.PartitionKey);
            return true;
        });
        return Results.Json(Dto());
    }));

app.MapGet("/api/eh/hubs/{name}/events", (string name, HttpRequest request) =>
    Run(() =>
    {
        var group = request.Query.TryGetValue("group", out var g) ? g.ToString() : null;
        var count = request.Query.TryGetValue("count", out var c) && int.TryParse(c.ToString(), out var parsed) ? parsed : 10;
        var (events, nextOffset) = engine.Locked(s =>
        {
            var (taken, next) = DataServices.ReadEvents(s, name, group, count);
            return (taken.Select(CloneEvt).ToList(), next);
        });
        return Results.Json(new { events, nextOffset });
    }));

/* ------------------------------------------------------- data-plane: key vault */
app.MapPost("/api/keyvaults", (CreateKeyVaultRequest? request) =>
    Run(() =>
    {
        engine.Locked(s =>
        {
            DataServices.CreateVault(s, request?.Name ?? "", request?.Policies);
            return true;
        });
        return Results.Json(Dto());
    }));

app.MapPut("/api/keyvaults/{vault}/secrets/{secret}", (string vault, string secret, SetVaultSecretRequest? request) =>
    Run(() =>
    {
        engine.Locked(s =>
        {
            DataServices.SetSecret(s, vault, secret, request?.Value ?? "");
            return true;
        });
        return Results.Json(Dto());
    }));

app.MapGet("/api/keyvaults/{vault}/secrets/{secret}", (string vault, string secret, HttpRequest request) =>
    Run(() =>
    {
        var principal = request.Query.TryGetValue("principal", out var p) ? p.ToString() : "you";
        var found = engine.Locked(s =>
        {
            var item = DataServices.ShowSecret(s, vault, secret, principal);
            return new { item.Name, item.Value, item.Version, item.Enabled };
        });
        return Results.Json(found);
    }));

app.MapGet("/api/keyvaults/{vault}/secrets", (string vault, HttpRequest request) =>
    Run(() =>
    {
        var principal = request.Query.TryGetValue("principal", out var p) ? p.ToString() : "you";
        var secrets = engine.Locked(s => DataServices.ListSecretNames(s, vault, principal));
        return Results.Json(new { secrets });
    }));

app.MapPost("/api/keyvaults/{vault}/policies", (string vault, GrantVaultRequest? request) =>
    Run(() =>
    {
        engine.Locked(s =>
        {
            DataServices.GrantAccess(s, vault, request?.Principal ?? "", request?.Permissions);
            return true;
        });
        return Results.Json(Dto());
    }));

/* ------------------------------------------------------- data-plane: cosmos (§8) */
app.MapPost("/api/cosmos/dbs", (CreateCosmosDbRequest? request) =>
    Run(() =>
    {
        engine.Locked(s =>
        {
            CosmosTables.CreateCosmosDb(s, request?.Name ?? "");
            return true;
        });
        return Results.Json(Dto());
    }));

app.MapPost("/api/cosmos/dbs/{db}/containers", (string db, CreateCosmosContainerRequest? request) =>
    Run(() =>
    {
        engine.Locked(s =>
        {
            CosmosTables.CreateCosmosContainer(s, db, request?.Name ?? "", request?.PartitionKeyPath);
            return true;
        });
        return Results.Json(Dto());
    }));

app.MapPost("/api/cosmos/dbs/{db}/containers/{c}/items", (string db, string c, CosmosItemRequest? request) =>
    Run(() =>
    {
        engine.Locked(s =>
        {
            var useUpsert = request?.Upsert == true || !string.IsNullOrWhiteSpace(request?.IfMatch);
            if (useUpsert)
                CosmosTables.UpsertCosmosItem(s, db, c, request?.Id ?? "", request?.PartitionKey, request?.Body, request?.IfMatch);
            else
                CosmosTables.CreateCosmosItem(s, db, c, request?.Id ?? "", request?.PartitionKey, request?.Body);
            return true;
        });
        return Results.Json(Dto());
    }));

app.MapGet("/api/cosmos/dbs/{db}/containers/{c}/items/{id}", (string db, string c, string id, HttpRequest request) =>
    Run(() =>
    {
        var partitionKey = request.Query.TryGetValue("partitionKey", out var pk) ? pk.ToString() : null;
        var item = engine.Locked(s => CosmosTables.CloneCosmosItem(CosmosTables.GetCosmosItem(s, db, c, id, partitionKey)));
        return Results.Json(new { item });
    }));

app.MapPut("/api/cosmos/dbs/{db}/containers/{c}/items/{id}", (string db, string c, string id, CosmosReplaceRequest? request) =>
    Run(() =>
    {
        engine.Locked(s =>
        {
            /* PUT is replace/upsert at the HTTP layer (frontend contract):
               creates when absent, 412 only when a supplied If-Match is stale. */
            CosmosTables.UpsertCosmosItem(s, db, c, id, request?.PartitionKey, request?.Body, request?.IfMatch);
            return true;
        });
        return Results.Json(Dto());
    }));

app.MapDelete("/api/cosmos/dbs/{db}/containers/{c}/items/{id}", (string db, string c, string id, HttpRequest request) =>
    Run(() =>
    {
        var partitionKey = request.Query.TryGetValue("partitionKey", out var pk) ? pk.ToString() : null;
        engine.Locked(s =>
        {
            CosmosTables.DeleteCosmosItem(s, db, c, id, partitionKey);
            return true;
        });
        return Results.Json(Dto());
    }));

app.MapPost("/api/cosmos/dbs/{db}/containers/{c}/items/query", (string db, string c, CosmosQueryRequest? request) =>
    Run(() =>
    {
        var items = engine.Locked(s =>
            CosmosTables.QueryCosmosItems(s, db, c, request?.Where).Select(CosmosTables.CloneCosmosItem).ToList());
        return Results.Json(new { items, count = items.Count });
    }));

/* -------------------------------------------------------- data-plane: tables (§8) */
app.MapPost("/api/tables", (CreateTableRequest? request) =>
    Run(() =>
    {
        engine.Locked(s =>
        {
            CosmosTables.CreateTable(s, request?.Name ?? "");
            return true;
        });
        return Results.Json(Dto());
    }));

app.MapPost("/api/tables/{t}/entities", (string t, TableEntityRequest? request) =>
    Run(() =>
    {
        engine.Locked(s =>
        {
            if (!string.IsNullOrWhiteSpace(request?.IfMatch))
                /* Upsert with an etag guard: creates when absent (no etag to
                   match), 412 when a supplied If-Match is stale. */
                CosmosTables.UpsertTableEntity(s, t, request?.PartitionKey, request?.RowKey, request?.Properties, request?.IfMatch);
            else if (request?.Upsert == true)
                CosmosTables.UpsertTableEntity(s, t, request?.PartitionKey, request?.RowKey, request?.Properties);
            else
                CosmosTables.CreateTableEntity(s, t, request?.PartitionKey, request?.RowKey, request?.Properties);
            return true;
        });
        return Results.Json(Dto());
    }));

app.MapGet("/api/tables/{t}/entities/{rk}", (string t, string rk, HttpRequest request) =>
    Run(() =>
    {
        var partitionKey = request.Query.TryGetValue("partitionKey", out var pk) ? pk.ToString() : null;
        var entity = engine.Locked(s => CosmosTables.CloneTableEntity(CosmosTables.GetTableEntity(s, t, partitionKey, rk)));
        return Results.Json(new { entity });
    }));

app.MapDelete("/api/tables/{t}/entities/{rk}", (string t, string rk, HttpRequest request) =>
    Run(() =>
    {
        var partitionKey = request.Query.TryGetValue("partitionKey", out var pk) ? pk.ToString() : null;
        engine.Locked(s =>
        {
            CosmosTables.DeleteTableEntity(s, t, partitionKey, rk);
            return true;
        });
        return Results.Json(Dto());
    }));

app.MapGet("/api/tables/{t}/entities", (string t, HttpRequest request) =>
    Run(() =>
    {
        var partitionKey = request.Query.TryGetValue("partitionKey", out var pk) ? pk.ToString() : null;
        var entities = engine.Locked(s =>
            CosmosTables.ListTableEntities(s, t, partitionKey).Select(CosmosTables.CloneTableEntity).ToList());
        return Results.Json(new { entities });
    }));

/* ------------------------------------------------- data-plane: azure sql (§9) */
app.MapPost("/api/sql/dbs", (SqlDbRequest? request) =>
    Run(() =>
    {
        engine.Locked(s =>
        {
            SqlRedis.CreateSqlDb(s, request?.Name ?? "");
            return true;
        });
        return Results.Json(Dto());
    }));

app.MapPost("/api/sql/dbs/{db}/exec", (string db, SqlExecRequest? request) =>
    Run(() =>
    {
        var result = engine.Locked(s => SqlRedis.ExecuteSql(s, db, request?.Sql ?? ""));
        return Results.Json(new { result, state = Dto() });
    }));

/* ----------------------------------------------- data-plane: redis cache (§9) */
app.MapPost("/api/redis/caches", (RedisCacheRequest? request) =>
    Run(() =>
    {
        engine.Locked(s =>
        {
            SqlRedis.CreateRedisCache(s, request?.Name ?? "");
            return true;
        });
        return Results.Json(Dto());
    }));

app.MapPost("/api/redis/caches/{cache}/exec", (string cache, RedisExecRequest? request) =>
    Run(() =>
    {
        var result = engine.Locked(s => SqlRedis.ExecuteRedis(s, cache, request?.Command ?? ""));
        return Results.Json(new { result, state = Dto() });
    }));

/* ---------------------------------------------------------------- pipeline */
app.MapPost("/api/pipeline/run", (PipelineRequest? request) =>
{
    var yaml = request?.Yaml ?? "";
    try
    {
        // Parse errors must surface before any state mutation.
        _ = PipelineRunner.Parse(yaml);
    }
    catch (PipelineParseException ex)
    {
        return Results.Json(
            new { error = new { message = ex.Message, line = ex.Line } },
            statusCode: 400);
    }

    var run = runner.Run(yaml);
    return Results.Json(new { run, state = Dto() });
});

/* ------------------------------------------------------------------ checks */
app.MapPost("/api/check", (CheckRequest? request) =>
{
    var checks = request?.Checks ?? [];
    var yaml = request?.Yaml ?? "";
    var results = engine.Locked(s => CheckEvaluator.Evaluate(s, checks, yaml));
    var passed = results.All(r => r.Passed);
    return Results.Json(new { passed, results });
});

/* --------------------------------------------------------------------- cli */
app.MapPost("/api/cli", (CliRequest? request) =>
{
    var command = request?.Command ?? "";
    var (lines, exitCode) = engine.Locked(s => CliRunner.Run(s, command));
    return Results.Json(new { lines, exitCode, state = Dto() });
});

/* Real mode: bridge to the actual floci-az emulator on :4577 (SPEC §10). */
RealBridge.MapRealCore(app);
RealEngines.MapRealEngines(app);

app.Run();

using System.Text.Json;
using System.Text.Json.Serialization;

namespace FlociLab.Api;

/* The check DSL reuses one `status` field: a string for pipeline checks
   ("succeeded") and a number for invoke checks (200). This value type
   accepts both JSON shapes. */
public sealed class StatusValue
{
    public string? Text { get; set; }
    public int? Number { get; set; }
}

public sealed class StatusValueConverter : JsonConverter<StatusValue?>
{
    public override StatusValue? Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options)
    {
        if (reader.TokenType == JsonTokenType.String)
            return new StatusValue { Text = reader.GetString() };
        if (reader.TokenType == JsonTokenType.Number)
            return new StatusValue { Number = reader.GetInt32() };
        if (reader.TokenType == JsonTokenType.Null)
            return null;
        throw new JsonException("status must be a string or a number.");
    }

    public override void Write(Utf8JsonWriter writer, StatusValue? value, JsonSerializerOptions options)
    {
        if (value?.Number is int n) writer.WriteNumberValue(n);
        else if (value?.Text is string t) writer.WriteStringValue(t);
        else writer.WriteNullValue();
    }
}

/* ---------------------------------------------------------------- models */

public sealed class ResourceGroup
{
    public string Name { get; set; } = "";
    public string Location { get; set; } = "";
}

public sealed class StorageAccount
{
    public string Name { get; set; } = "";
    public string Kind { get; set; } = "";
    public List<string> Services { get; set; } = [];
}

public sealed class FunctionRef
{
    public string Name { get; set; } = "";
    public List<string> Methods { get; set; } = [];
    public string Endpoint { get; set; } = "";
    /* Trigger kind: "http" (default) | "timer" | "queue" | "blob". */
    public string Trigger { get; set; } = "http";
    /* Simulated invocation count (http invokes + trigger fires). */
    public int Invocations { get; set; }
}

public sealed class Deployment
{
    public int Version { get; set; }
    public string ArtifactId { get; set; } = "";
    public bool Compatible { get; set; } = true;
    public bool HasMetadata { get; set; } = true;
    public string Source { get; set; } = "";
    public string DeployedAt { get; set; } = "";
    public string Slot { get; set; } = "";
}

public sealed class Slot
{
    public string Name { get; set; } = "";
    public Deployment? Deployment { get; set; }
}

public sealed class AppResource
{
    public string Name { get; set; } = "";
    public string Stack { get; set; } = "";
    public string Runtime { get; set; } = "";
    public string Plan { get; set; } = "Consumption";
    public string? IdentityPrincipalId { get; set; }
    public string? ScriptRoot { get; set; }
    public string Status { get; set; } = "running";
    public Dictionary<string, string> Settings { get; set; } = new(StringComparer.OrdinalIgnoreCase);
    public List<Slot> Slots { get; set; } = [];
    public List<FunctionRef> Functions { get; set; } = [];

    public Slot? FindSlot(string name) =>
        Slots.FirstOrDefault(s => string.Equals(s.Name, name, StringComparison.OrdinalIgnoreCase));

    [JsonIgnore]
    public string? EffectiveScriptRoot =>
        !string.IsNullOrWhiteSpace(ScriptRoot) ? ScriptRoot
        : Settings.TryGetValue("AzureWebJobsScriptRoot", out var v) && !string.IsNullOrWhiteSpace(v) ? v
        : null;
}

public sealed class Artifact
{
    public string Id { get; set; } = "";
    public bool Published { get; set; }
    public bool Packaged { get; set; }
    public bool RootValid { get; set; }
    public List<string> Files { get; set; } = [];
}

public sealed class SecretInfo
{
    public string Name { get; set; } = "";
    public string Preview { get; set; } = "";
}

public sealed class RepoInfo
{
    public string ProjectDir { get; set; } = "MyFunctionApp";
    public string Framework { get; set; } = "net10.0";
    public string FunctionName { get; set; } = "HelloHttp";
    public bool HasRollForward { get; set; } = true;
}

public sealed class ActivityItem
{
    public string At { get; set; } = "";
    public string Level { get; set; } = "info";
    public string Text { get; set; } = "";
}

public sealed class SwapRecord
{
    public string App { get; set; } = "";
    public string Source { get; set; } = "";
    public string Target { get; set; } = "";
    public int? FromVersion { get; set; }
    public int? ToVersion { get; set; }
    public string At { get; set; } = "";
}

public sealed class RunStep
{
    public string Id { get; set; } = "";
    public string Name { get; set; } = "";
    public string Status { get; set; } = "skipped";
    public List<string> Logs { get; set; } = [];
    public long DurationMs { get; set; }
    public string? Error { get; set; }
}

public sealed class RunStage
{
    public string Name { get; set; } = "";
    public string DisplayName { get; set; } = "";
    public string Status { get; set; } = "skipped";
    public List<RunStep> Steps { get; set; } = [];
}

public sealed class PipelineRun
{
    public string Id { get; set; } = "";
    public string Status { get; set; } = "failed";
    public string StartedAt { get; set; } = "";
    public string FinishedAt { get; set; } = "";
    public long DurationMs { get; set; }
    public string Summary { get; set; } = "";
    public string? Error { get; set; }
    public List<RunStage> Stages { get; set; } = [];
}

/* --------------------------------------------------- data-plane (§7) */

public sealed class BlobItem
{
    public string Name { get; set; } = "";
    public string Content { get; set; } = "";
    public int Size { get; set; }
    public string ContentType { get; set; } = "text/plain";
    public string LastModified { get; set; } = "";
}

public sealed class BlobContainer
{
    public string Name { get; set; } = "";
    public string PublicAccess { get; set; } = "off";
    public List<BlobItem> Blobs { get; set; } = [];
}

public sealed class SbMessage
{
    public string Id { get; set; } = "";
    public string Body { get; set; } = "";
    public string EnqueuedAt { get; set; } = "";
    public int DeliveryCount { get; set; }
    public string? LockedBy { get; set; }
    public string? LockToken { get; set; }
    /// <summary>ISO-8601 UTC moment the peek-lock expires (set on receive, cleared on unlock).</summary>
    public string? LockedUntilUtc { get; set; }
    public string? DeadLetterReason { get; set; }
}

public sealed class SbQueue
{
    public string Name { get; set; } = "";
    public List<SbMessage> Messages { get; set; } = [];
    public List<SbMessage> DeadLetters { get; set; } = [];
}

public sealed class SbSubscription
{
    public string Name { get; set; } = "";
    public List<SbMessage> Messages { get; set; } = [];
    public List<SbMessage> DeadLetters { get; set; } = [];
}

public sealed class SbTopic
{
    public string Name { get; set; } = "";
    public List<SbSubscription> Subscriptions { get; set; } = [];
}

public sealed class ServiceBusInfo
{
    public string Namespace { get; set; } = "sb-floci-lab";
    public List<SbQueue> Queues { get; set; } = [];
    public List<SbTopic> Topics { get; set; } = [];
}

public sealed class EhEvent
{
    public int Offset { get; set; }
    public int Partition { get; set; }
    public string Body { get; set; } = "";
    public string EnqueuedAt { get; set; } = "";
    public string? PartitionKey { get; set; }
}

public sealed class EventHub
{
    public string Name { get; set; } = "";
    public int Partitions { get; set; } = 2;
    public List<EhEvent> Events { get; set; } = [];
    public Dictionary<string, int> ConsumerOffsets { get; set; } = new(StringComparer.OrdinalIgnoreCase);
}

public sealed class EventHubsInfo
{
    public string Namespace { get; set; } = "eh-floci-lab";
    public List<EventHub> Hubs { get; set; } = [];
}

public sealed class VaultPolicy
{
    public string Principal { get; set; } = "";
    public List<string> Permissions { get; set; } = [];
}

public sealed class VaultSecret
{
    public string Name { get; set; } = "";
    /* Real value lives only in server state; DTOs redact it to "***". */
    public string Value { get; set; } = "";
    public string Preview { get; set; } = "";
    public bool Enabled { get; set; } = true;
    public int Version { get; set; }
    public string UpdatedAt { get; set; } = "";
}

public sealed class KeyVault
{
    public string Name { get; set; } = "";
    public string VaultUri { get; set; } = "";
    public List<VaultPolicy> AccessPolicies { get; set; } = [];
    public List<VaultSecret> Secrets { get; set; } = [];
}

/* --------------------------------------------------- cosmos + tables (§8) */

public sealed class CosmosItem
{
    public string Id { get; set; } = "";
    public string PartitionKey { get; set; } = "";
    /* JSON document stored verbatim (raw text), as in the real SQL API. */
    public string Body { get; set; } = "";
    public string Etag { get; set; } = "";
    public string LastModified { get; set; } = "";
}

public sealed class CosmosContainer
{
    public string Name { get; set; } = "";
    public string PartitionKeyPath { get; set; } = "/category";
    public List<CosmosItem> Items { get; set; } = [];
}

public sealed class CosmosDb
{
    public string Name { get; set; } = "";
    public List<CosmosContainer> Containers { get; set; } = [];
}

public sealed class CosmosInfo
{
    public string Account { get; set; } = "cosmos-floci-lab";
    public List<CosmosDb> Databases { get; set; } = [];
}

public sealed class TableEntity
{
    public string PartitionKey { get; set; } = "";
    public string RowKey { get; set; } = "";
    public Dictionary<string, string> Properties { get; set; } = new(StringComparer.OrdinalIgnoreCase);
    public string Etag { get; set; } = "";
    public string Timestamp { get; set; } = "";
}

public sealed class StorageTable
{
    public string Name { get; set; } = "";
    public List<TableEntity> Entities { get; set; } = [];
}

/* ------------------------------------------------- azure sql + redis (§9) */

public sealed class SqlColumn
{
    public string Name { get; set; } = "";
    /* Type stored normalized (upper-cased, no spaces), e.g. INT or VARCHAR(100). */
    public string Type { get; set; } = "";
}

public sealed class SqlRow
{
    /* Column values stored as normalized strings ("numbers/strings as written, NULL as ''"). */
    public Dictionary<string, string> Values { get; set; } = new(StringComparer.OrdinalIgnoreCase);
}

public sealed class SqlTable
{
    public string Name { get; set; } = "";
    public List<SqlColumn> Columns { get; set; } = [];
    public List<SqlRow> Rows { get; set; } = [];
}

public sealed class SqlDb
{
    public string Name { get; set; } = "";
    public List<SqlTable> Tables { get; set; } = [];
}

public sealed class SqlInfo
{
    public string Server { get; set; } = "sql-floci-lab";
    public List<SqlDb> Databases { get; set; } = [];
}

public sealed class RedisKey
{
    public string Key { get; set; } = "";
    public string Type { get; set; } = "string";
    public string? StringValue { get; set; }
    public Dictionary<string, string>? HashValue { get; set; }
    public List<string>? ListValue { get; set; }
    public List<string>? SetValue { get; set; }
    /* ISO-8601 UTC expiry instant. Null = persists. Expired keys are swept lazily. */
    public string? ExpiresAtUtc { get; set; }
}

public sealed class RedisCache
{
    public string Name { get; set; } = "";
    public List<RedisKey> Keys { get; set; } = [];
}

/* Result of one SQL exec statement: SELECT fills Columns/Rows (Affected = row count),
   DML fills Affected, DDL reports Affected = 0 with null Columns/Rows. */
public sealed class SqlExecResult
{
    public List<string>? Columns { get; set; }
    public List<Dictionary<string, string>>? Rows { get; set; }
    public int Affected { get; set; }
}

public sealed class LabState
{
    public string Account { get; set; } = "devstoreaccount1";
    public string Endpoint { get; set; } = "http://localhost:4577";
    public string Region { get; set; } = "westus";
    public List<ResourceGroup> Groups { get; set; } = [];
    public List<AppResource> Apps { get; set; } = [];
    public List<StorageAccount> Storage { get; set; } = [];
    public List<SecretInfo> Secrets { get; set; } = [];
    public RepoInfo Repo { get; set; } = new();
    public Artifact? Artifact { get; set; }
    public PipelineRun? LastRun { get; set; }
    public SwapRecord? LastSwap { get; set; }
    public List<ActivityItem> Activity { get; set; } = [];
    public int Version { get; set; } = 1;
    /* Simulated data-plane services (SPEC §7). */
    public List<BlobContainer> Containers { get; set; } = [];
    public ServiceBusInfo ServiceBus { get; set; } = new();
    public EventHubsInfo EventHubs { get; set; } = new();
    public List<KeyVault> KeyVaults { get; set; } = [];
    /* Simulated Cosmos DB (SQL API) + Table Storage (SPEC §8). */
    public CosmosInfo Cosmos { get; set; } = new();
    public List<StorageTable> Tables { get; set; } = [];
    /* Simulated Azure SQL + Azure Cache for Redis (SPEC §9). */
    public SqlInfo Sql { get; set; } = new();
    public List<RedisCache> Caches { get; set; } = [];

    [JsonIgnore]
    public Dictionary<string, string> SecretStore { get; set; } = new(StringComparer.OrdinalIgnoreCase);

    [JsonIgnore]
    public int NextDeploymentVersion { get; set; } = 1;

    [JsonIgnore]
    public int NextArtifactId { get; set; } = 1;

    [JsonIgnore]
    public int NextRunId { get; set; } = 1;

    /* Global etag counter for Cosmos items and Table entities ("etag-N"). */
    [JsonIgnore]
    public int NextEtag { get; set; } = 1;

    /* Global counters for Service Bus message ids ("msg-N") and lock tokens ("lock-N"). */
    [JsonIgnore]
    public int NextMessageId { get; set; } = 1;

    [JsonIgnore]
    public int NextLockId { get; set; } = 1;
}

/* ------------------------------------------------------------ request DTOs */

public sealed class SetupRequest { public List<SetupOp> Ops { get; set; } = []; }

public sealed class SetupOp
{
    public string Op { get; set; } = "";
    public string? Name { get; set; }
    public string? App { get; set; }
    public string? Stack { get; set; }
    public string? Runtime { get; set; }
    public string? ScriptRoot { get; set; }
    public string? Status { get; set; }
    public Dictionary<string, string>? Settings { get; set; }
    public string? Key { get; set; }
    public string? Value { get; set; }
    public string? ProjectDir { get; set; }
    public string? Framework { get; set; }
    public string? FunctionName { get; set; }
    public bool? HasRollForward { get; set; }
    public bool? Published { get; set; }
    public bool? Packaged { get; set; }
    public bool? RootValid { get; set; }
    public List<string>? Files { get; set; }
    public string? Slot { get; set; }
    public int? Version { get; set; }
    public bool? Compatible { get; set; }
    public bool? HasMetadata { get; set; }
    public string? Source { get; set; }
    /* §7 setup-op fields. */
    public string? Plan { get; set; }
    public List<string>? Methods { get; set; }
    public string? Trigger { get; set; }
    public string? PublicAccess { get; set; }
    public string? Container { get; set; }
    public string? Content { get; set; }
    public string? ContentType { get; set; }
    public string? Queue { get; set; }
    public string? Topic { get; set; }
    public string? Subscription { get; set; }
    public List<string>? Subscriptions { get; set; }
    public string? Body { get; set; }
    public string? Hub { get; set; }
    public int? Partitions { get; set; }
    public string? PartitionKey { get; set; }
    public string? Vault { get; set; }
    public List<VaultPolicy>? Policies { get; set; }
    public string? Principal { get; set; }
    public List<string>? Permissions { get; set; }
    /* §8 setup-op fields. `Name` doubles as the table name for createTable;
       `Table` carries the seedTableEntity table reference. */
    public string? Db { get; set; }
    public string? Id { get; set; }
    public string? PartitionKeyPath { get; set; }
    public string? RowKey { get; set; }
    public string? Table { get; set; }
    public Dictionary<string, string>? Properties { get; set; }
    /* §9 setup-op fields. `Db`/`Table`/`Name` above carry the database and table
       references for createSqlTable / seedSqlRow. */
    public List<SqlColumn>? Columns { get; set; }
    public Dictionary<string, string>? Row { get; set; }
}

public sealed class CreateAppRequest
{
    public string? Name { get; set; }
    public string? Stack { get; set; }
    public string? Runtime { get; set; }
    public string? ScriptRoot { get; set; }
    public Dictionary<string, string>? Settings { get; set; }
    public string? Status { get; set; }
    public string? Plan { get; set; }
}

public sealed class PatchAppRequest
{
    public string? Stack { get; set; }
    public string? ScriptRoot { get; set; }
    public string? Status { get; set; }
    public string? Plan { get; set; }
}

public sealed class SettingRequest { public string? Value { get; set; } }

public sealed class DeployRequest { public string? Slot { get; set; } }

public sealed class SwapRequest { public string? Source { get; set; } public string? Target { get; set; } }

public sealed class PipelineRequest { public string? Yaml { get; set; } }

public sealed class CheckRequest
{
    public List<CheckItem> Checks { get; set; } = [];
    public string? Yaml { get; set; }
}

public sealed class CheckItem
{
    public string Type { get; set; } = "";
    public string? Label { get; set; }
    public string? Name { get; set; }
    public string? Stack { get; set; }
    public string? Runtime { get; set; }
    public string? ScriptRoot { get; set; }
    [JsonConverter(typeof(StatusValueConverter))]
    public StatusValue? Status { get; set; }
    public string? App { get; set; }
    public string? Key { get; set; }
    public string? Value { get; set; }
    public string? SecretName { get; set; }
    public bool? Exists { get; set; }
    public string? Slot { get; set; }
    public int? Version { get; set; }
    public bool? Published { get; set; }
    public bool? Packaged { get; set; }
    public bool? RootValid { get; set; }
    public List<string>? Includes { get; set; }
    public List<string>? Stages { get; set; }
    public string? Function { get; set; }
    public string? QueryName { get; set; }
    public string? BodyIncludes { get; set; }
    public string? Source { get; set; }
    public string? Target { get; set; }
    public int? FromVersion { get; set; }
    public int? ToVersion { get; set; }
    public List<string>? Patterns { get; set; }
    public List<string>? Forbidden { get; set; }
    public List<string>? MustContain { get; set; }
    /* §7 check fields. `Name` is reused as container/queue/topic/hub/vault name. */
    public string? Plan { get; set; }
    public bool? IdentityAssigned { get; set; }
    public string? Container { get; set; }
    public string? ContentIncludes { get; set; }
    public int? MinCount { get; set; }
    public int? MessageCount { get; set; }
    public int? MinMessageCount { get; set; }
    public int? DeadLetterCount { get; set; }
    public int? MinEvents { get; set; }
    public string? Subscription { get; set; }
    public string? Secret { get; set; }
    public string? ValueEquals { get; set; }
    public bool? Enabled { get; set; }
    public int? Count { get; set; }
    public string? Vault { get; set; }
    /* §8 check fields. `Name` is reused as the table name for `table`
       checks; `Table` is the tableEntity check's table reference (with
       `Name` as fallback). `Container`, `BodyIncludes` and `MinCount`
       above already serve the cosmosItem check. */
    public string? Db { get; set; }
    public string? Id { get; set; }
    public string? PartitionKey { get; set; }
    public string? RowKey { get; set; }
    public string? Table { get; set; }
    /* §9 check fields. `Db`/`Table` (with `Name` fallback for sqlTable) and
       `Exists`/`MinCount`/`ValueEquals` above already serve the SQL/Redis checks.
       The redisKey value-type assertion is `KeyType` (JSON keyType): the `Type`
       property is the check discriminator itself (e.g. "redisKey"). */
    public string? Cache { get; set; }
    public string? KeyType { get; set; }
}

public sealed class CliRequest { public string? Command { get; set; } }

/* ------------------------------------------------- data-plane request DTOs */

public sealed class CreateContainerRequest
{
    public string? Name { get; set; }
    public string? PublicAccess { get; set; }
}

public sealed class UploadBlobRequest
{
    public string? Name { get; set; }
    public string? Content { get; set; }
    public string? ContentType { get; set; }
}

public sealed class SbQueueRequest { public string? Name { get; set; } }

public sealed class SbSubscriptionRequest { public string? Name { get; set; } }

public sealed class SbTopicRequest
{
    public string? Name { get; set; }
    public List<string>? Subscriptions { get; set; }
}

public sealed class SbMessageRequest { public string? Body { get; set; } }

public sealed class SbReceiveRequest { public int? Max { get; set; } }

public sealed class LockTokenRequest { public string? LockToken { get; set; } }

public sealed class CreateEventHubRequest
{
    public string? Name { get; set; }
    public int? Partitions { get; set; }
}

public sealed class SendEventRequest
{
    public string? Body { get; set; }
    public string? PartitionKey { get; set; }
}

public sealed class CreateKeyVaultRequest
{
    public string? Name { get; set; }
    public List<VaultPolicy>? Policies { get; set; }
}

public sealed class SetVaultSecretRequest { public string? Value { get; set; } }

public sealed class GrantVaultRequest
{
    public string? Principal { get; set; }
    public List<string>? Permissions { get; set; }
}

public sealed class AddFunctionRequest
{
    public string? Name { get; set; }
    public List<string>? Methods { get; set; }
    public string? Trigger { get; set; }
}

/* ---------------------------------------------- cosmos + table DTOs (§8) */

public sealed class CreateCosmosDbRequest { public string? Name { get; set; } }

public sealed class CreateCosmosContainerRequest
{
    public string? Name { get; set; }
    public string? PartitionKeyPath { get; set; }
}

public sealed class CosmosItemRequest
{
    public string? Id { get; set; }
    public string? PartitionKey { get; set; }
    public string? Body { get; set; }
    public bool? Upsert { get; set; }
    public string? IfMatch { get; set; }
}

public sealed class CosmosReplaceRequest
{
    public string? PartitionKey { get; set; }
    public string? Body { get; set; }
    public string? IfMatch { get; set; }
}

public sealed class CosmosQueryRequest { public string? Where { get; set; } }

public sealed class CreateTableRequest { public string? Name { get; set; } }

public sealed class TableEntityRequest
{
    public string? PartitionKey { get; set; }
    public string? RowKey { get; set; }
    public Dictionary<string, string>? Properties { get; set; }
    public bool? Upsert { get; set; }
    public string? IfMatch { get; set; }
}

/* --------------------------------------------- azure sql + redis DTOs (§9) */

public sealed class SqlDbRequest { public string? Name { get; set; } }

public sealed class SqlExecRequest { public string? Sql { get; set; } }

public sealed class RedisCacheRequest { public string? Name { get; set; } }

public sealed class RedisExecRequest { public string? Command { get; set; } }

public sealed class InvokeResult
{
    public int Status { get; set; }
    public string Body { get; set; } = "";
    public Dictionary<string, string> Headers { get; set; } = new();
    public string? Error { get; set; }
}

using System.Globalization;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace FlociLab.Api;

/// <summary>
/// Simulated Cosmos DB (SQL API) + Azure Table Storage (SPEC §8). Static
/// methods take the live <see cref="LabState"/> like <see cref="DataServices"/>;
/// callers must hold the engine gate. Db/container/table names are matched
/// case-insensitively for teaching friendliness, but item identity
/// (id, partitionKey) and entity identity (partitionKey, rowKey) are
/// case-sensitive values: the same id under a different partition key is a
/// different item. Duplicate creates throw <see cref="ConflictException"/>
/// (409), a stale If-Match etag throws <see cref="PreconditionException"/>
/// (412), and missing resources throw <see cref="NotFoundException"/> (404).
/// Every write stamps a fresh etag of the form "etag-{state.NextEtag++}".
/// </summary>
public static class CosmosTables
{
    public const string DefaultPartitionKeyPath = "/category";

    private static string NewEtag(LabState state) => $"etag-{state.NextEtag++}";

    public static CosmosItem CloneCosmosItem(CosmosItem item) => new()
    {
        Id = item.Id,
        PartitionKey = item.PartitionKey,
        Body = item.Body,
        Etag = item.Etag,
        LastModified = item.LastModified,
    };

    public static TableEntity CloneTableEntity(TableEntity entity) => new()
    {
        PartitionKey = entity.PartitionKey,
        RowKey = entity.RowKey,
        Properties = new Dictionary<string, string>(entity.Properties, StringComparer.OrdinalIgnoreCase),
        Etag = entity.Etag,
        Timestamp = entity.Timestamp,
    };

    /* ------------------------------------------------------------------ cosmos */

    public static CosmosDb? FindCosmosDb(LabState state, string? name) =>
        string.IsNullOrWhiteSpace(name)
            ? null
            : state.Cosmos.Databases.FirstOrDefault(d => string.Equals(d.Name, name.Trim(), StringComparison.OrdinalIgnoreCase));

    public static CosmosDb FindCosmosDbOrThrow(LabState state, string? name)
    {
        var dbName = (name ?? "").Trim();
        return FindCosmosDb(state, dbName)
            ?? throw new NotFoundException($"Cosmos database '{dbName}' was not found in account '{state.Cosmos.Account}'. Create it: floci cosmos db create {dbName}.");
    }

    public static CosmosDb CreateCosmosDb(LabState state, string? name)
    {
        name = (name ?? "").Trim();
        if (string.IsNullOrWhiteSpace(name))
            throw new LabException("Cosmos database name is required (e.g. floci cosmos db create shop).");
        if (FindCosmosDb(state, name) is not null)
            throw new ConflictException($"409 Conflict: Cosmos database '{name}' already exists in account '{state.Cosmos.Account}'. Pick a new name or reset the lab.");
        var db = new CosmosDb { Name = name, Containers = [] };
        state.Cosmos.Databases.Add(db);
        state.Version++;
        LabEngine.Log(state, "success", $"Created Cosmos database '{name}' in account '{state.Cosmos.Account}'.");
        return db;
    }

    public static CosmosContainer? FindCosmosContainer(LabState state, string? dbName, string? name)
    {
        var db = FindCosmosDb(state, dbName);
        return db is null || string.IsNullOrWhiteSpace(name)
            ? null
            : db.Containers.FirstOrDefault(c => string.Equals(c.Name, name.Trim(), StringComparison.OrdinalIgnoreCase));
    }

    public static CosmosContainer FindCosmosContainerOrThrow(LabState state, string? dbName, string? name)
    {
        var db = FindCosmosDbOrThrow(state, dbName);
        var containerName = (name ?? "").Trim();
        return db.Containers.FirstOrDefault(c => string.Equals(c.Name, containerName, StringComparison.OrdinalIgnoreCase))
            ?? throw new NotFoundException($"Cosmos container '{containerName}' was not found in database '{db.Name}'. Create it: floci cosmos container create {db.Name} {containerName}.");
    }

    /// <summary>Creates a container in an existing database. The partition key path defaults to "/category".</summary>
    public static CosmosContainer CreateCosmosContainer(LabState state, string? dbName, string? name, string? partitionKeyPath = null)
    {
        var db = FindCosmosDbOrThrow(state, dbName);
        name = (name ?? "").Trim();
        if (string.IsNullOrWhiteSpace(name))
            throw new LabException("Cosmos container name is required (e.g. floci cosmos container create shop products --pk /category).");
        if (db.Containers.Any(c => string.Equals(c.Name, name, StringComparison.OrdinalIgnoreCase)))
            throw new ConflictException($"409 Conflict: Cosmos container '{name}' already exists in database '{db.Name}'. Pick a new name or reset the lab.");
        var path = string.IsNullOrWhiteSpace(partitionKeyPath) ? DefaultPartitionKeyPath : partitionKeyPath.Trim();
        var container = new CosmosContainer { Name = name, PartitionKeyPath = path, Items = [] };
        db.Containers.Add(container);
        state.Version++;
        LabEngine.Log(state, "success", $"Created Cosmos container '{name}' in database '{db.Name}' (partitionKeyPath={path}).");
        return container;
    }

    private static CosmosItem? FindItem(CosmosContainer container, string? id, string? partitionKey)
    {
        var wantedId = (id ?? "").Trim();
        var wantedPk = (partitionKey ?? "").Trim();
        return container.Items.FirstOrDefault(i =>
            string.Equals(i.Id, wantedId, StringComparison.Ordinal) &&
            string.Equals(i.PartitionKey, wantedPk, StringComparison.Ordinal));
    }

    public static CosmosItem? FindCosmosItem(LabState state, string? dbName, string? containerName, string? id, string? partitionKey)
    {
        var container = FindCosmosContainer(state, dbName, containerName);
        return container is null ? null : FindItem(container, id, partitionKey);
    }

    private static CosmosItem FindItemOrThrow(CosmosContainer container, CosmosDb db, string? id, string? partitionKey)
    {
        var wantedId = (id ?? "").Trim();
        var wantedPk = (partitionKey ?? "").Trim();
        var found = FindItem(container, wantedId, wantedPk);
        if (found is not null) return found;
        var sameIdOtherPk = container.Items.FirstOrDefault(i => string.Equals(i.Id, wantedId, StringComparison.Ordinal));
        var hint = sameIdOtherPk is not null
            ? $" The same id may exist under a different partition key (found id '{sameIdOtherPk.Id}' with partitionKey='{sameIdOtherPk.PartitionKey}' — Cosmos identity is (id, partitionKey))."
            : "";
        throw new NotFoundException($"404 Not Found: Cosmos item '{wantedId}' with partitionKey='{wantedPk}' was not found in container '{container.Name}' (database '{db.Name}').{hint} Create it: floci cosmos item create {db.Name} {container.Name} --id {wantedId} --pk {wantedPk} --body '{{...}}'.");
    }

    private static void RequirePk(string? partitionKey, string teachingHint)
    {
        if (string.IsNullOrWhiteSpace(partitionKey))
            throw new LabException($"partitionKey is required. {teachingHint} In Cosmos, identity is (id, partitionKey) — the same id can exist once per partition.");
    }

    private static string RequireBody(string? body)
    {
        if (string.IsNullOrWhiteSpace(body))
            throw new LabException("body is required: pass a JSON document, e.g. --body '{\"id\":\"1\",\"category\":\"books\"}'. The sim stores it verbatim.");
        return body;
    }

    private static void CheckIfMatch(string? ifMatch, string? currentEtag, string what)
    {
        if (string.IsNullOrWhiteSpace(ifMatch)) return;
        if (!string.Equals(ifMatch.Trim(), currentEtag, StringComparison.Ordinal))
            throw new PreconditionException($"412 Precondition Failed: If-Match etag '{ifMatch.Trim()}' does not match the current etag '{currentEtag ?? "(no item)"}' for {what}. Re-read the item to get its current etag, then retry — this is optimistic concurrency.");
    }

    /// <summary>Creates an item. (id, partitionKey) must be new — a duplicate is a 409.</summary>
    public static CosmosItem CreateCosmosItem(LabState state, string? dbName, string? containerName, string? id, string? partitionKey, string? body)
    {
        var db = FindCosmosDbOrThrow(state, dbName);
        var container = FindCosmosContainerOrThrow(state, dbName, containerName);
        var itemId = (id ?? "").Trim();
        if (string.IsNullOrWhiteSpace(itemId))
            throw new LabException("id is required (e.g. --id item-1).");
        RequirePk(partitionKey, "Pass --pk with every item operation.");
        var pk = partitionKey!.Trim();
        var text = RequireBody(body);
        if (FindItem(container, itemId, pk) is not null)
            throw new ConflictException($"409 Conflict: Cosmos item '{itemId}' already exists in container '{container.Name}' with partitionKey='{pk}'. Create conflicts on (id, partitionKey) — use upsert to overwrite, or a different id/partition key.");
        var item = new CosmosItem
        {
            Id = itemId,
            PartitionKey = pk,
            Body = text,
            Etag = NewEtag(state),
            LastModified = LabEngine.Now(),
        };
        container.Items.Add(item);
        state.Version++;
        LabEngine.Log(state, "success", $"Created Cosmos item '{item.Id}' in '{db.Name}/{container.Name}' (partitionKey='{pk}', etag={item.Etag}).");
        return item;
    }

    /// <summary>Reads one item by (id, partitionKey) identity; a missing item is a 404.</summary>
    public static CosmosItem GetCosmosItem(LabState state, string? dbName, string? containerName, string? id, string? partitionKey)
    {
        var db = FindCosmosDbOrThrow(state, dbName);
        var container = FindCosmosContainerOrThrow(state, dbName, containerName);
        RequirePk(partitionKey, "Pass --pk with every item operation.");
        return FindItemOrThrow(container, db, id, partitionKey);
    }

    /// <summary>Alias for <see cref="GetCosmosItem"/> matching the CLI "read" verb.</summary>
    public static CosmosItem ReadCosmosItem(LabState state, string? dbName, string? containerName, string? id, string? partitionKey) =>
        GetCosmosItem(state, dbName, containerName, id, partitionKey);

    /// <summary>Creates or overwrites an item. An optional If-Match etag guards the overwrite (412 on mismatch).</summary>
    public static CosmosItem UpsertCosmosItem(LabState state, string? dbName, string? containerName, string? id, string? partitionKey, string? body, string? ifMatch = null)
    {
        var db = FindCosmosDbOrThrow(state, dbName);
        var container = FindCosmosContainerOrThrow(state, dbName, containerName);
        var itemId = (id ?? "").Trim();
        if (string.IsNullOrWhiteSpace(itemId))
            throw new LabException("id is required (e.g. --id item-1).");
        RequirePk(partitionKey, "Pass --pk with every item operation.");
        var pk = partitionKey!.Trim();
        var text = RequireBody(body);
        var existing = FindItem(container, itemId, pk);
        if (existing is not null)
        {
            CheckIfMatch(ifMatch, existing.Etag, $"item '{itemId}' (partitionKey='{pk}') in '{db.Name}/{container.Name}'");
            existing.Body = text;
            existing.Etag = NewEtag(state);
            existing.LastModified = LabEngine.Now();
            state.Version++;
            LabEngine.Log(state, "success", $"Upserted Cosmos item '{itemId}' in '{db.Name}/{container.Name}' (partitionKey='{pk}', etag={existing.Etag}).");
            return existing;
        }
        if (!string.IsNullOrWhiteSpace(ifMatch))
            CheckIfMatch(ifMatch, null, $"item '{itemId}' (partitionKey='{pk}') in '{db.Name}/{container.Name}'");
        var item = new CosmosItem
        {
            Id = itemId,
            PartitionKey = pk,
            Body = text,
            Etag = NewEtag(state),
            LastModified = LabEngine.Now(),
        };
        container.Items.Add(item);
        state.Version++;
        LabEngine.Log(state, "success", $"Upserted Cosmos item '{itemId}' in '{db.Name}/{container.Name}' (partitionKey='{pk}', etag={item.Etag}).");
        return item;
    }

    /// <summary>Replaces an existing item (404 if missing). A stale If-Match etag fails 412.</summary>
    public static CosmosItem ReplaceCosmosItem(LabState state, string? dbName, string? containerName, string? id, string? partitionKey, string? body, string? ifMatch = null)
    {
        var db = FindCosmosDbOrThrow(state, dbName);
        var container = FindCosmosContainerOrThrow(state, dbName, containerName);
        RequirePk(partitionKey, "Pass --pk with every item operation.");
        var text = RequireBody(body);
        var item = FindItemOrThrow(container, db, id, partitionKey);
        CheckIfMatch(ifMatch, item.Etag, $"item '{item.Id}' (partitionKey='{item.PartitionKey}') in '{db.Name}/{container.Name}'");
        item.Body = text;
        item.Etag = NewEtag(state);
        item.LastModified = LabEngine.Now();
        state.Version++;
        LabEngine.Log(state, "success", $"Replaced Cosmos item '{item.Id}' in '{db.Name}/{container.Name}' (partitionKey='{item.PartitionKey}', etag={item.Etag}).");
        return item;
    }

    public static void DeleteCosmosItem(LabState state, string? dbName, string? containerName, string? id, string? partitionKey)
    {
        var db = FindCosmosDbOrThrow(state, dbName);
        var container = FindCosmosContainerOrThrow(state, dbName, containerName);
        RequirePk(partitionKey, "Pass --pk with every item operation.");
        var item = FindItemOrThrow(container, db, id, partitionKey);
        container.Items.Remove(item);
        state.Version++;
        LabEngine.Log(state, "info", $"Deleted Cosmos item '{item.Id}' from '{db.Name}/{container.Name}' (partitionKey='{item.PartitionKey}').");
    }

    /// <summary>
    /// Queries a container: all items, or a single equality predicate such as
    /// <c>c.category='books'</c> (also accepts a leading SELECT … WHERE). The
    /// field is compared against the JSON body; a missing field never matches.
    /// String, numeric, boolean and null literals are supported.
    /// </summary>
    public static List<CosmosItem> QueryCosmosItems(LabState state, string? dbName, string? containerName, string? where = null)
    {
        var container = FindCosmosContainerOrThrow(state, dbName, containerName);
        if (string.IsNullOrWhiteSpace(where)) return [.. container.Items];
        var (field, literal) = ParseWhere(where);
        return container.Items.Where(i => BodyMatches(i.Body, field, literal)).ToList();
    }

    private sealed record WhereLiteral(string? Text, decimal? Number, bool? Flag, bool IsNull, string Raw);

    private static (List<string> Path, WhereLiteral Literal) ParseWhere(string where)
    {
        var clause = where.Trim();
        var whereIdx = clause.IndexOf("WHERE", StringComparison.OrdinalIgnoreCase);
        if (whereIdx >= 0) clause = clause[(whereIdx + "WHERE".Length)..].Trim();
        var match = Regex.Match(clause,
            @"^(?:c\s*\.\s*)?([A-Za-z_][\w]*(?:\s*\.\s*[A-Za-z_][\w]*)*)\s*=\s*(?:'([^']*)'|""([^""]*)""|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|(true|false|null))\s*$",
            RegexOptions.IgnoreCase);
        if (!match.Success)
            throw new LabException($"Unsupported query '{where}'. The sim supports one equality predicate, e.g. --where \"c.category='books'\" (string, number, true/false or null literals).");
        var path = match.Groups[1].Value.Split('.', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries).ToList();
        if (match.Groups[2].Success || match.Groups[3].Success)
        {
            var text = match.Groups[2].Success ? match.Groups[2].Value : match.Groups[3].Value;
            return (path, new WhereLiteral(text, null, null, false, $"'{text}'"));
        }
        if (match.Groups[4].Success)
        {
            var raw = match.Groups[4].Value;
            return (path, new WhereLiteral(null, decimal.Parse(raw, NumberStyles.Float, CultureInfo.InvariantCulture), null, false, raw));
        }
        var token = match.Groups[5].Value;
        if (string.Equals(token, "true", StringComparison.OrdinalIgnoreCase))
            return (path, new WhereLiteral(null, null, true, false, token));
        if (string.Equals(token, "false", StringComparison.OrdinalIgnoreCase))
            return (path, new WhereLiteral(null, null, false, false, token));
        return (path, new WhereLiteral(null, null, null, true, token));
    }

    private static bool BodyMatches(string body, IReadOnlyList<string> path, WhereLiteral literal)
    {
        JsonElement current;
        try
        {
            using var doc = JsonDocument.Parse(body);
            current = doc.RootElement.Clone();
        }
        catch (JsonException)
        {
            return false; /* non-JSON bodies simply never match a field predicate */
        }
        foreach (var segment in path)
        {
            if (current.ValueKind != JsonValueKind.Object) return false;
            var next = FindJsonField(current, segment);
            if (next is null) return false;
            current = next.Value;
        }
        if (literal.IsNull) return current.ValueKind == JsonValueKind.Null;
        if (literal.Text is not null)
            return current.ValueKind == JsonValueKind.String &&
                   string.Equals(current.GetString(), literal.Text, StringComparison.Ordinal);
        if (literal.Flag is bool wantFlag)
            return (current.ValueKind == JsonValueKind.True && wantFlag) ||
                   (current.ValueKind == JsonValueKind.False && !wantFlag);
        if (literal.Number is decimal wantNumber)
        {
            if (current.ValueKind != JsonValueKind.Number) return false;
            if (current.TryGetDecimal(out var actual)) return actual == wantNumber;
            return current.TryGetDouble(out var d) && Math.Abs(d - (double)wantNumber) < 1e-9;
        }
        return false;
    }

    private static JsonElement? FindJsonField(JsonElement obj, string field)
    {
        foreach (var prop in obj.EnumerateObject())
            if (string.Equals(prop.Name, field, StringComparison.Ordinal)) return prop.Value;
        foreach (var prop in obj.EnumerateObject())
            if (string.Equals(prop.Name, field, StringComparison.OrdinalIgnoreCase)) return prop.Value;
        return null;
    }

    /* -------------------------------------------------------------------- tables */

    public static StorageTable? FindTable(LabState state, string? name) =>
        string.IsNullOrWhiteSpace(name)
            ? null
            : state.Tables.FirstOrDefault(t => string.Equals(t.Name, name.Trim(), StringComparison.OrdinalIgnoreCase));

    public static StorageTable FindTableOrThrow(LabState state, string? name)
    {
        var tableName = (name ?? "").Trim();
        return FindTable(state, tableName)
            ?? throw new NotFoundException($"Table '{tableName}' was not found. Create it: floci table create {tableName}.");
    }

    public static StorageTable CreateTable(LabState state, string? name)
    {
        name = (name ?? "").Trim();
        if (string.IsNullOrWhiteSpace(name))
            throw new LabException("Table name is required (e.g. floci table create people).");
        if (FindTable(state, name) is not null)
            throw new ConflictException($"409 Conflict: Table '{name}' already exists. Pick a new name or reset the lab.");
        var table = new StorageTable { Name = name, Entities = [] };
        state.Tables.Add(table);
        state.Version++;
        LabEngine.Log(state, "success", $"Created table '{name}'.");
        return table;
    }

    private static TableEntity? FindEntity(StorageTable table, string? partitionKey, string? rowKey)
    {
        var pk = (partitionKey ?? "").Trim();
        var rk = (rowKey ?? "").Trim();
        return table.Entities.FirstOrDefault(e =>
            string.Equals(e.PartitionKey, pk, StringComparison.Ordinal) &&
            string.Equals(e.RowKey, rk, StringComparison.Ordinal));
    }

    public static TableEntity? FindTableEntity(LabState state, string? tableName, string? partitionKey, string? rowKey)
    {
        var table = FindTable(state, tableName);
        return table is null ? null : FindEntity(table, partitionKey, rowKey);
    }

    private static TableEntity FindEntityOrThrow(StorageTable table, string? partitionKey, string? rowKey)
    {
        var pk = (partitionKey ?? "").Trim();
        var rk = (rowKey ?? "").Trim();
        return FindEntity(table, pk, rk)
            ?? throw new NotFoundException($"404 Not Found: Table entity (partitionKey='{pk}', rowKey='{rk}') was not found in table '{table.Name}'. Upsert it: floci table entity upsert {table.Name} --pk {pk} --rk {rk} --props \"...\".");
    }

    private static (string Pk, string Rk) RequireKeys(string? partitionKey, string? rowKey)
    {
        var pk = (partitionKey ?? "").Trim();
        var rk = (rowKey ?? "").Trim();
        if (string.IsNullOrWhiteSpace(pk) || string.IsNullOrWhiteSpace(rk))
            throw new LabException("partitionKey and rowKey are both required (e.g. --pk customers --rk cust-1). Table identity is (partitionKey, rowKey).");
        return (pk, rk);
    }

    private static Dictionary<string, string> NormalizeProperties(IReadOnlyDictionary<string, string>? properties)
    {
        var result = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        if (properties is not null)
            foreach (var (k, v) in properties)
                if (!string.IsNullOrWhiteSpace(k)) result[k.Trim()] = v ?? "";
        return result;
    }

    private static TableEntity StampEntity(StorageTable table, TableEntity entity, LabState state, Dictionary<string, string> props, string verb)
    {
        entity.Properties = props;
        entity.Etag = NewEtag(state);
        entity.Timestamp = LabEngine.Now();
        state.Version++;
        LabEngine.Log(state, "success", $"{verb} table entity (partitionKey='{entity.PartitionKey}', rowKey='{entity.RowKey}') in '{table.Name}' (etag={entity.Etag}).");
        return entity;
    }

    /// <summary>Creates an entity. (partitionKey, rowKey) must be new — a duplicate is a 409.</summary>
    public static TableEntity CreateTableEntity(LabState state, string? tableName, string? partitionKey, string? rowKey, IReadOnlyDictionary<string, string>? properties)
    {
        var table = FindTableOrThrow(state, tableName);
        var (pk, rk) = RequireKeys(partitionKey, rowKey);
        if (FindEntity(table, pk, rk) is not null)
            throw new ConflictException($"409 Conflict: Table entity (partitionKey='{pk}', rowKey='{rk}') already exists in '{table.Name}'. Create conflicts on (partitionKey, rowKey) — use upsert to overwrite.");
        var entity = new TableEntity { PartitionKey = pk, RowKey = rk };
        table.Entities.Add(entity);
        return StampEntity(table, entity, state, NormalizeProperties(properties), "Created");
    }

    /// <summary>Creates or overwrites an entity. An optional If-Match etag guards the overwrite (412 on mismatch).</summary>
    public static TableEntity UpsertTableEntity(LabState state, string? tableName, string? partitionKey, string? rowKey, IReadOnlyDictionary<string, string>? properties, string? ifMatch = null)
    {
        var table = FindTableOrThrow(state, tableName);
        var (pk, rk) = RequireKeys(partitionKey, rowKey);
        var props = NormalizeProperties(properties);
        var existing = FindEntity(table, pk, rk);
        if (existing is not null)
        {
            CheckIfMatch(ifMatch, existing.Etag, $"entity (partitionKey='{pk}', rowKey='{rk}') in table '{table.Name}'");
            return StampEntity(table, existing, state, props, "Upserted");
        }
        if (!string.IsNullOrWhiteSpace(ifMatch))
            CheckIfMatch(ifMatch, null, $"entity (partitionKey='{pk}', rowKey='{rk}') in table '{table.Name}'");
        var entity = new TableEntity { PartitionKey = pk, RowKey = rk };
        table.Entities.Add(entity);
        return StampEntity(table, entity, state, props, "Upserted");
    }

    /// <summary>Replaces an existing entity (404 if missing). A stale If-Match etag fails 412.</summary>
    public static TableEntity ReplaceTableEntity(LabState state, string? tableName, string? partitionKey, string? rowKey, IReadOnlyDictionary<string, string>? properties, string? ifMatch = null)
    {
        var table = FindTableOrThrow(state, tableName);
        var (pk, rk) = RequireKeys(partitionKey, rowKey);
        var entity = FindEntityOrThrow(table, pk, rk);
        CheckIfMatch(ifMatch, entity.Etag, $"entity (partitionKey='{pk}', rowKey='{rk}') in table '{table.Name}'");
        return StampEntity(table, entity, state, NormalizeProperties(properties), "Replaced");
    }

    public static TableEntity GetTableEntity(LabState state, string? tableName, string? partitionKey, string? rowKey)
    {
        var table = FindTableOrThrow(state, tableName);
        var (pk, rk) = RequireKeys(partitionKey, rowKey);
        return FindEntityOrThrow(table, pk, rk);
    }

    public static void DeleteTableEntity(LabState state, string? tableName, string? partitionKey, string? rowKey)
    {
        var table = FindTableOrThrow(state, tableName);
        var (pk, rk) = RequireKeys(partitionKey, rowKey);
        var entity = FindEntityOrThrow(table, pk, rk);
        table.Entities.Remove(entity);
        state.Version++;
        LabEngine.Log(state, "info", $"Deleted table entity (partitionKey='{pk}', rowKey='{rk}') from '{table.Name}'.");
    }

    /// <summary>Lists entities, optionally filtered to one partitionKey.</summary>
    public static List<TableEntity> ListTableEntities(LabState state, string? tableName, string? partitionKey = null)
    {
        var table = FindTableOrThrow(state, tableName);
        if (string.IsNullOrWhiteSpace(partitionKey)) return [.. table.Entities];
        var pk = partitionKey.Trim();
        return table.Entities.Where(e => string.Equals(e.PartitionKey, pk, StringComparison.Ordinal)).ToList();
    }
}

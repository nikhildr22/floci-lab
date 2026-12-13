using FlociLab.Api;
using Xunit;

namespace FlociLab.Api.Tests;

public class SqlRedisTests
{
    private static LabState FreshEmployees()
    {
        var state = LabEngine.FreshState();
        SqlRedis.ExecuteSql(state, "master", "CREATE DATABASE appdb");
        SqlRedis.ExecuteSql(state, "appdb",
            "CREATE TABLE employees (id INT, name NVARCHAR(100), city NVARCHAR(100))");
        return state;
    }

    private static string R(LabState state, params string[] tokens) =>
        SqlRedis.ExecuteRedis(state, "redis-floci-lab", tokens);

    private static CheckOutcome Eval(LabState state, CheckItem check) =>
        CheckEvaluator.Evaluate(state, [check], "")[0];

    private static void ExpireNow(LabState state, string key)
    {
        var entry = state.Caches[0].Keys.First(k => k.Key == key);
        entry.ExpiresAtUtc = DateTime.UtcNow.AddMinutes(-1).ToString("o");
    }

    /* ------------------------------------------------------------------ SQL */

    [Fact]
    public void Sql_CreateDbAndTable_TypesNormalized_AndDupErrors()
    {
        var state = LabEngine.FreshState();
        Assert.Equal("sql-floci-lab", state.Sql.Server);
        Assert.Empty(state.Sql.Databases);

        var created = SqlRedis.ExecuteSql(state, "master", "CREATE DATABASE appdb");
        Assert.Equal(0, created.Affected);
        Assert.Null(created.Columns);
        Assert.Single(state.Sql.Databases);

        var dupDb = Assert.Throws<LabException>(() => SqlRedis.CreateSqlDb(state, "appdb"));
        Assert.Contains("already exists", dupDb.Message);

        SqlRedis.ExecuteSql(state, "appdb",
            "CREATE TABLE employees (id INT, name NVARCHAR(100), city NVARCHAR(100), score DECIMAL(10, 2), note VARCHAR(max))");
        var table = SqlRedis.FindSqlTable(state.Sql.Databases[0], "employees")!;
        Assert.Equal(["INT", "NVARCHAR(100)", "NVARCHAR(100)", "DECIMAL(10,2)", "VARCHAR(MAX)"],
            table.Columns.Select(c => c.Type).ToList());

        var dupTable = Assert.Throws<LabException>(() =>
            SqlRedis.ExecuteSql(state, "appdb", "CREATE TABLE employees (id INT)"));
        Assert.Contains("already an object", dupTable.Message);
    }

    [Fact]
    public void Sql_InsertNamedAndPositional_MissingColsEmpty_NullAndEscapedString()
    {
        var state = FreshEmployees();

        var named = SqlRedis.ExecuteSql(state, "appdb",
            "INSERT INTO employees (id, name) VALUES (1, 'Ada')");
        Assert.Equal(1, named.Affected);

        SqlRedis.ExecuteSql(state, "appdb", "insert into employees values (2, 'Grace', 'Munich')");
        SqlRedis.ExecuteSql(state, "appdb",
            "INSERT INTO employees (id, name, city) VALUES (3, 'O''Brien', NULL)");
        SqlRedis.ExecuteSql(state, "appdb",
            "INSERT INTO employees (id, name, city) VALUES (+4, 'Lin', 'Paris')");

        var all = SqlRedis.ExecuteSql(state, "appdb", "SELECT * FROM employees ORDER BY id");
        Assert.Equal(["id", "name", "city"], all.Columns);
        Assert.Equal(4, all.Rows!.Count);
        Assert.Equal("", all.Rows[0]["city"]);          /* named insert: missing col = '' */
        Assert.Equal("Grace", all.Rows[1]["name"]);     /* positional insert */
        Assert.Equal("O'Brien", all.Rows[2]["name"]);   /* '' escape */
        Assert.Equal("", all.Rows[2]["city"]);          /* NULL → "" */
        Assert.Equal("4", all.Rows[3]["id"]);           /* leading '+' stripped */

        var mismatch = Assert.Throws<LabException>(() =>
            SqlRedis.ExecuteSql(state, "appdb", "INSERT INTO employees VALUES (5, 'TooFew')"));
        Assert.Contains("Msg 213", mismatch.Message);
    }

    [Fact]
    public void Sql_SelectWhereAndOrderBy_AndColumnSubset()
    {
        var state = FreshEmployees();
        SqlRedis.ExecuteSql(state, "appdb", "INSERT INTO employees VALUES (1, 'Ada', 'Berlin')");
        SqlRedis.ExecuteSql(state, "appdb", "INSERT INTO employees VALUES (2, 'Grace', 'Munich')");
        SqlRedis.ExecuteSql(state, "appdb", "INSERT INTO employees VALUES (3, 'Lin', 'Berlin')");

        var berlin = SqlRedis.ExecuteSql(state, "appdb",
            "select id, name from employees where city = 'Berlin' order by name");
        Assert.Equal(["id", "name"], berlin.Columns);
        Assert.Equal(2, berlin.Affected);
        Assert.Equal(["Ada", "Lin"], berlin.Rows!.Select(r => r["name"]).ToList());

        var one = SqlRedis.ExecuteSql(state, "appdb",
            "SELECT id, name FROM employees WHERE city = 'Berlin' AND id = 3");
        Assert.Single(one.Rows!);
        Assert.Equal("Lin", one.Rows![0]["name"]);

        var badColumn = Assert.Throws<LabException>(() =>
            SqlRedis.ExecuteSql(state, "appdb", "SELECT nope FROM employees"));
        Assert.Contains("Invalid column name 'nope'", badColumn.Message);
        var badWhere = Assert.Throws<LabException>(() =>
            SqlRedis.ExecuteSql(state, "appdb", "SELECT id FROM employees WHERE nope = 1"));
        Assert.Contains("Invalid column name 'nope'", badWhere.Message);
    }

    [Fact]
    public void Sql_UpdateAndDelete_AffectedCounts_AndUpdateRequiresWhere()
    {
        var state = FreshEmployees();
        SqlRedis.ExecuteSql(state, "appdb", "INSERT INTO employees VALUES (1, 'Ada', 'Berlin')");
        SqlRedis.ExecuteSql(state, "appdb", "INSERT INTO employees VALUES (2, 'Grace', 'Munich')");

        var updated = SqlRedis.ExecuteSql(state, "appdb",
            "UPDATE employees SET city = 'Bonn' WHERE id = 1");
        Assert.Equal(1, updated.Affected);
        var ada = SqlRedis.ExecuteSql(state, "appdb", "SELECT city FROM employees WHERE id = 1");
        Assert.Equal("Bonn", ada.Rows![0]["city"]);

        Assert.Equal(0, SqlRedis.ExecuteSql(state, "appdb",
            "UPDATE employees SET city = 'X' WHERE id = 99").Affected);
        Assert.Throws<LabException>(() =>
            SqlRedis.ExecuteSql(state, "appdb", "UPDATE employees SET city = 'Bonn'"));

        Assert.Equal(1, SqlRedis.ExecuteSql(state, "appdb",
            "DELETE FROM employees WHERE id = 2").Affected);
        Assert.Single(SqlRedis.ExecuteSql(state, "appdb", "SELECT * FROM employees").Rows!);

        /* DELETE without WHERE clears the table. */
        Assert.Equal(1, SqlRedis.ExecuteSql(state, "appdb", "DELETE FROM employees").Affected);
        Assert.Empty(SqlRedis.ExecuteSql(state, "appdb", "SELECT * FROM employees").Rows!);
    }

    [Fact]
    public void Sql_Errors_SyntaxUnknownTableMissingDb_CreateDbPseudoContext()
    {
        var state = FreshEmployees();

        var syntax = Assert.Throws<LabException>(() =>
            SqlRedis.ExecuteSql(state, "appdb", "SELEC * FROM employees"));
        Assert.Contains("Msg 102", syntax.Message);
        Assert.Contains("Incorrect syntax near 'SELEC'", syntax.Message);

        var badType = Assert.Throws<LabException>(() =>
            SqlRedis.ExecuteSql(state, "appdb", "CREATE TABLE t (id)"));
        Assert.Contains("Msg 102", badType.Message);

        var unknownTable = Assert.Throws<LabException>(() =>
            SqlRedis.ExecuteSql(state, "appdb", "SELECT * FROM nope"));
        Assert.Contains("Invalid object name 'nope'", unknownTable.Message);

        var missingDb = Assert.Throws<LabException>(() =>
            SqlRedis.ExecuteSql(state, "nope", "SELECT * FROM employees"));
        Assert.Contains("Databases: appdb", missingDb.Message);

        /* CREATE DATABASE works with a missing/pseudo db context. */
        SqlRedis.ExecuteSql(state, "no-such-db", "CREATE DATABASE other");
        Assert.NotNull(SqlRedis.FindSqlDb(state, "other"));

        Assert.Throws<LabException>(() => SqlRedis.ExecuteSql(state, "appdb", ""));
        Assert.Throws<LabException>(() =>
            SqlRedis.ExecuteSql(state, "appdb", "SELECT id, FROM employees"));
    }

    [Fact]
    public void Sql_DropTable_BracketIdentifiers_AndTrailingSemicolon()
    {
        var state = FreshEmployees();
        SqlRedis.ExecuteSql(state, "appdb", "INSERT INTO employees VALUES (1, 'Ada', 'Berlin');");

        var picked = SqlRedis.ExecuteSql(state, "appdb", "SELECT [NAME] FROM [EMPLOYEES];");
        Assert.Equal(["name"], picked.Columns); /* canonical column casing */
        Assert.Equal("Ada", picked.Rows![0]["name"]);

        var dropped = SqlRedis.ExecuteSql(state, "appdb", "DROP TABLE [employees]");
        Assert.Equal(0, dropped.Affected);
        Assert.Null(SqlRedis.FindSqlTable(state.Sql.Databases[0], "employees"));
        Assert.Throws<LabException>(() =>
            SqlRedis.ExecuteSql(state, "appdb", "SELECT * FROM employees"));
    }

    [Fact]
    public void Sql_SetupOps_SeedAutoCreatesParents_CreateTableRequiresDb()
    {
        var state = LabEngine.FreshState();
        LabEngine.ApplySetup(state,
        [
            new SetupOp { Op = "createSqlDb", Name = "appdb" },
            new SetupOp
            {
                Op = "createSqlTable", Db = "appdb", Name = "employees",
                Columns =
                [
                    new SqlColumn { Name = "id", Type = "INT" },
                    new SqlColumn { Name = "name", Type = "NVARCHAR(100)" },
                ],
            },
            new SetupOp
            {
                Op = "seedSqlRow", Db = "appdb", Table = "employees",
                Row = new Dictionary<string, string> { ["id"] = "1", ["name"] = "Ada" },
            },
            new SetupOp
            {
                Op = "seedSqlRow", Db = "newdb", Table = "widgets",
                Row = new Dictionary<string, string> { ["sku"] = "A1", ["qty"] = "3" },
            },
            new SetupOp { Op = "createRedisCache", Name = "extra-cache" },
        ]);

        Assert.Equal("Ada", SqlRedis.ExecuteSql(state, "appdb", "SELECT name FROM employees").Rows![0]["name"]);
        var widgets = SqlRedis.FindSqlTable(SqlRedis.FindSqlDb(state, "newdb")!, "widgets")!;
        Assert.Equal(["sku", "qty"], widgets.Columns.Select(c => c.Name).ToList());
        Assert.Equal(["NVARCHAR(100)", "INT"], widgets.Columns.Select(c => c.Type).ToList());
        Assert.NotNull(SqlRedis.FindRedisCache(state, "extra-cache"));

        Assert.Throws<LabException>(() => LabEngine.ApplySetup(LabEngine.FreshState(),
        [
            new SetupOp
            {
                Op = "createSqlTable", Db = "nope", Name = "t",
                Columns = [new SqlColumn { Name = "id", Type = "INT" }],
            },
        ]));
        Assert.Throws<LabException>(() => LabEngine.ApplySetup(state,
        [
            new SetupOp { Op = "createSqlDb", Name = "appdb" },
        ]));
    }

    /* ---------------------------------------------------------------- Redis */

    [Fact]
    public void Redis_SetGetDelExists_Append_AndNil()
    {
        var state = LabEngine.FreshState();
        Assert.Single(state.Caches);
        Assert.Equal("redis-floci-lab", state.Caches[0].Name);
        Assert.Empty(state.Caches[0].Keys);
        Assert.Empty(state.Caches[0].Keys);

        Assert.Equal("OK", R(state, "SET", "k1", "v1"));
        Assert.Equal("v1", R(state, "GET", "k1"));
        Assert.Equal("(nil)", R(state, "GET", "missing"));
        Assert.Equal("1", R(state, "EXISTS", "k1"));
        Assert.Equal("0", R(state, "EXISTS", "missing"));

        Assert.Equal("4", R(state, "APPEND", "k1", "xy"));        /* appends to existing */
        Assert.Equal("v1xy", R(state, "GET", "k1"));
        Assert.Equal("5", R(state, "APPEND", "fresh", "hello"));  /* creates when missing */
        Assert.Equal("hello", R(state, "GET", "fresh"));

        Assert.Equal("2", R(state, "DEL", "k1", "fresh", "missing"));
        Assert.Equal("(nil)", R(state, "GET", "k1"));
    }

    [Fact]
    public void Redis_ExpireTtl_AndLazyExpiry()
    {
        var state = LabEngine.FreshState();

        Assert.Equal("OK", R(state, "SET", "s", "v", "EX", "300"));
        var ttl = int.Parse(R(state, "TTL", "s"));
        Assert.InRange(ttl, 290, 300);

        Assert.Equal("OK", R(state, "SET", "persist", "v"));
        Assert.Equal("-1", R(state, "TTL", "persist"));
        Assert.Equal("-2", R(state, "TTL", "missing"));

        Assert.Equal("0", R(state, "EXPIRE", "missing", "10"));
        Assert.Equal("1", R(state, "EXPIRE", "s", "100"));
        Assert.InRange(int.Parse(R(state, "TTL", "s")), 90, 100);

        /* Deterministic: push expiresAtUtc into the past, next access sweeps it. */
        Assert.Equal("OK", R(state, "SET", "temp", "v", "EX", "100"));
        ExpireNow(state, "temp");
        Assert.Equal("(nil)", R(state, "GET", "temp"));
        Assert.Equal("0", R(state, "EXISTS", "temp"));
        Assert.Equal("-2", R(state, "TTL", "temp"));

        /* EXPIRE with a non-positive TTL deletes immediately. */
        Assert.Equal("1", R(state, "EXPIRE", "persist", "0"));
        Assert.Equal("0", R(state, "EXISTS", "persist"));

        /* Real clock: a 1-second key is gone after ~1.1s. */
        Assert.Equal("OK", R(state, "SET", "short", "v", "EX", "1"));
        Thread.Sleep(1100);
        Assert.Equal("(nil)", R(state, "GET", "short"));
    }

    [Fact]
    public void Redis_IncrDecr_AndNonIntegerError()
    {
        var state = LabEngine.FreshState();

        Assert.Equal("1", R(state, "INCR", "counter"));
        Assert.Equal("2", R(state, "INCR", "counter"));
        Assert.Equal("1", R(state, "DECR", "counter"));
        Assert.Equal("-1", R(state, "DECR", "fresh-counter"));

        Assert.Equal("OK", R(state, "SET", "n", "10"));
        Assert.Equal("11", R(state, "INCR", "n"));

        Assert.Equal("OK", R(state, "SET", "text", "hello"));
        var ex = Assert.Throws<LabException>(() => R(state, "INCR", "text"));
        Assert.Contains("ERR value is not an integer or out of range", ex.Message);
        Assert.Throws<LabException>(() => R(state, "DECR", "text"));
    }

    [Fact]
    public void Redis_HashOps()
    {
        var state = LabEngine.FreshState();

        Assert.Equal("2", R(state, "HSET", "user:1", "name", "Ada", "city", "Berlin"));
        Assert.Equal("1", R(state, "HSET", "user:1", "city", "Munich", "age", "36"));
        Assert.Equal("Munich", R(state, "HGET", "user:1", "city"));
        Assert.Equal("(nil)", R(state, "HGET", "user:1", "nope"));
        Assert.Equal("(nil)", R(state, "HGET", "missing", "f"));

        var all = R(state, "HGETALL", "user:1");
        Assert.Contains("name Ada", all);
        Assert.Contains("city Munich", all);
        Assert.Equal("", R(state, "HGETALL", "missing"));

        Assert.Equal("1", R(state, "HDEL", "user:1", "age", "nope"));
        Assert.Equal("2", R(state, "HDEL", "user:1", "name", "city"));
        Assert.Equal("0", R(state, "EXISTS", "user:1")); /* empty hash is deleted */
    }

    [Fact]
    public void Redis_ListPushRangeLlen_NegativeIndices()
    {
        var state = LabEngine.FreshState();

        /* Each LPUSH argument goes to the head in turn: a,b,c → c,b,a. */
        Assert.Equal("3", R(state, "LPUSH", "q", "a", "b", "c"));
        Assert.Equal("c\nb\na", R(state, "LRANGE", "q", "0", "-1"));
        Assert.Equal("4", R(state, "RPUSH", "q", "d"));
        Assert.Equal("c\nb\na\nd", R(state, "LRANGE", "q", "0", "-1"));
        Assert.Equal("a\nd", R(state, "LRANGE", "q", "-2", "-1"));
        Assert.Equal("c\nb", R(state, "LRANGE", "q", "0", "1"));
        Assert.Equal("", R(state, "LRANGE", "q", "10", "20"));
        Assert.Equal("4", R(state, "LLEN", "q"));
        Assert.Equal("0", R(state, "LLEN", "missing"));
        Assert.Equal("", R(state, "LRANGE", "missing", "0", "-1"));
    }

    [Fact]
    public void Redis_SetOps()
    {
        var state = LabEngine.FreshState();

        Assert.Equal("2", R(state, "SADD", "tags", "red", "blue", "red"));
        Assert.Equal("1", R(state, "SADD", "tags", "green"));
        Assert.Equal("3", R(state, "SCARD", "tags"));
        Assert.Equal("blue\ngreen\nred", R(state, "SMEMBERS", "tags"));

        Assert.Equal("1", R(state, "SREM", "tags", "red", "nope"));
        Assert.Equal("2", R(state, "SCARD", "tags"));
        Assert.Equal("2", R(state, "SREM", "tags", "blue", "green"));
        Assert.Equal("0", R(state, "EXISTS", "tags")); /* empty set is deleted */
        Assert.Equal("0", R(state, "SCARD", "tags"));
        Assert.Equal("", R(state, "SMEMBERS", "tags"));
    }

    [Fact]
    public void Redis_WrongType_SetClearsType_KeysGlob_FlushDb()
    {
        var state = LabEngine.FreshState();

        Assert.Equal("OK", R(state, "SET", "s", "v"));
        var wrong = Assert.Throws<LabException>(() => R(state, "HGET", "s", "f"));
        Assert.Contains("WRONGTYPE Operation against a key holding the wrong kind of value", wrong.Message);
        Assert.Throws<LabException>(() => R(state, "LPUSH", "s", "x"));

        Assert.Equal("1", R(state, "HSET", "h", "f", "v"));
        Assert.Throws<LabException>(() => R(state, "GET", "h"));

        /* SET overwrites any type with a plain string. */
        Assert.Equal("OK", R(state, "SET", "h", "now-a-string"));
        Assert.Equal("now-a-string", R(state, "GET", "h"));
        Assert.Throws<LabException>(() => R(state, "HGET", "h", "f"));

        Assert.Equal("OK", R(state, "SET", "session:1", "a"));
        Assert.Equal("OK", R(state, "SET", "session:2", "b"));
        Assert.Equal("OK", R(state, "SET", "user:1", "c"));
        Assert.Equal("session:1\nsession:2", R(state, "KEYS", "session:*"));
        Assert.Contains("user:1", R(state, "KEYS", "*:1"));
        Assert.Equal("user:1", R(state, "KEYS", "user:1"));
        Assert.Equal("", R(state, "KEYS", "nope*"));

        Assert.Equal("OK", R(state, "FLUSHDB"));
        Assert.Equal("", R(state, "KEYS", "*"));
        Assert.Equal("0", R(state, "EXISTS", "user:1"));
    }

    /* ---------------------------------------------------------------- checks */

    [Fact]
    public void Checks_SqlAndRedis()
    {
        var state = FreshEmployees();
        SqlRedis.ExecuteSql(state, "appdb", "INSERT INTO employees VALUES (1, 'Ada', 'Berlin')");
        SqlRedis.ExecuteSql(state, "appdb", "INSERT INTO employees VALUES (2, 'Grace', 'Munich')");
        R(state, "SET", "k1", "v1");
        R(state, "HSET", "hash1", "f", "v");
        R(state, "LPUSH", "list1", "x");
        R(state, "SET", "gone", "v", "EX", "100");
        ExpireNow(state, "gone");

        Assert.True(Eval(state, new CheckItem { Type = "sqlDb", Name = "appdb" }).Passed);
        Assert.False(Eval(state, new CheckItem { Type = "sqlDb", Name = "nope" }).Passed);
        Assert.True(Eval(state, new CheckItem { Type = "sqlTable", Db = "appdb", Name = "employees" }).Passed);
        Assert.True(Eval(state, new CheckItem { Type = "sqlTable", Db = "appdb", Table = "employees" }).Passed);
        Assert.False(Eval(state, new CheckItem { Type = "sqlTable", Db = "appdb", Name = "nope" }).Passed);
        Assert.True(Eval(state, new CheckItem { Type = "sqlRows", Db = "appdb", Table = "employees", MinCount = 2 }).Passed);
        Assert.False(Eval(state, new CheckItem { Type = "sqlRows", Db = "appdb", Table = "employees", MinCount = 3 }).Passed);
        Assert.True(Eval(state, new CheckItem { Type = "sqlRows", Db = "appdb", Table = "employees", Exists = true, MinCount = 1 }).Passed);
        Assert.False(Eval(state, new CheckItem { Type = "sqlRows", Db = "appdb", Table = "employees", Exists = false }).Passed);

        /* Default cache = first cache; KeyType asserts the value type. */
        Assert.True(Eval(state, new CheckItem { Type = "redisKey", Key = "k1", ValueEquals = "v1", KeyType = "string" }).Passed);
        Assert.False(Eval(state, new CheckItem { Type = "redisKey", Key = "k1", ValueEquals = "other" }).Passed);
        Assert.False(Eval(state, new CheckItem { Type = "redisKey", Key = "k1", KeyType = "hash" }).Passed);
        Assert.True(Eval(state, new CheckItem { Type = "redisKey", Cache = "redis-floci-lab", Key = "hash1", KeyType = "hash" }).Passed);
        Assert.True(Eval(state, new CheckItem { Type = "redisKey", Key = "list1", KeyType = "list", Exists = true }).Passed);
        Assert.True(Eval(state, new CheckItem { Type = "redisKey", Key = "missing", Exists = false }).Passed);
        Assert.False(Eval(state, new CheckItem { Type = "redisKey", Key = "gone" }).Passed); /* swept as expired */

        /* Live keys only: k1, hash1, list1 (gone was swept). */
        Assert.True(Eval(state, new CheckItem { Type = "redisKeys", MinCount = 3 }).Passed);
        Assert.False(Eval(state, new CheckItem { Type = "redisKeys", MinCount = 4 }).Passed);
        Assert.True(Eval(state, new CheckItem { Type = "redisKeys", Cache = "redis-floci-lab", MinCount = 3 }).Passed);
    }

    [Fact]
    public void CloneRedacted_SqlRedisDeepCopy_AndSweep()
    {
        var state = FreshEmployees();
        SqlRedis.ExecuteSql(state, "appdb", "INSERT INTO employees VALUES (1, 'Ada', 'Berlin')");
        R(state, "SET", "keep", "v");
        R(state, "SET", "gone", "v", "EX", "100");
        ExpireNow(state, "gone");

        var dto = LabEngine.CloneRedacted(state);
        Assert.Equal("Ada", dto.Sql.Databases[0].Tables[0].Rows[0].Values["name"]);
        Assert.DoesNotContain(dto.Caches[0].Keys, k => k.Key == "gone"); /* swept before cloning */
        Assert.DoesNotContain(state.Caches[0].Keys, k => k.Key == "gone");

        dto.Sql.Databases[0].Tables[0].Rows[0].Values["name"] = "Mutated";
        dto.Sql.Databases[0].Tables[0].Columns[0].Name = "mutated";
        dto.Caches[0].Keys.First(k => k.Key == "keep").StringValue = "mutated";
        Assert.Equal("Ada", SqlRedis.FindSqlTable(state.Sql.Databases[0], "employees")!.Rows[0].Values["name"]);
        Assert.Equal("v", R(state, "GET", "keep"));
    }

    /* ------------------------------------------------------------------ CLI */

    [Fact]
    public void Cli_SqlFlow_CreateInsertSelectUpdate_AndErrors()
    {
        var state = LabEngine.FreshState();

        var (dbLines, e1) = CliRunner.Run(state, "floci sql exec \"CREATE DATABASE appdb\"");
        Assert.Equal(0, e1);
        Assert.Contains(dbLines, l => l.Contains("(0 row(s) affected)"));

        var (mkLines, e2) = CliRunner.Run(state, "floci sql db create archive");
        Assert.Equal(0, e2);
        Assert.Contains(mkLines, l => l.Contains("Created SQL database 'archive'"));

        var (_, e3) = CliRunner.Run(state,
            "floci sql exec \"CREATE TABLE employees (id INT, name NVARCHAR(100), city NVARCHAR(100))\" --db appdb");
        Assert.Equal(0, e3);

        var (insLines, e4) = CliRunner.Run(state,
            "floci sql exec \"INSERT INTO employees (id, name, city) VALUES (1, 'Ada', 'Berlin')\" --db appdb");
        Assert.Equal(0, e4);
        Assert.Contains(insLines, l => l.Contains("(1 row(s) affected)"));

        var (_, e5) = CliRunner.Run(state,
            "floci sql exec \"INSERT INTO employees (id, name, city) VALUES (2, 'Grace', 'Munich')\" --db appdb");
        Assert.Equal(0, e5);

        var (selLines, e6) = CliRunner.Run(state,
            "floci sql exec \"SELECT id, name FROM employees WHERE city = 'Berlin'\" --db appdb");
        Assert.Equal(0, e6);
        Assert.Contains(selLines, l => l == "id | name");
        Assert.Contains(selLines, l => l == "1 | Ada");
        Assert.Contains(selLines, l => l.Contains("(1 row(s) affected)"));

        var (_, e7) = CliRunner.Run(state,
            "floci sql exec \"UPDATE employees SET city = 'Bonn' WHERE id = 1\" --db appdb");
        Assert.Equal(0, e7);
        var (verifyLines, e8) = CliRunner.Run(state,
            "floci sql exec \"SELECT * FROM employees ORDER BY id\" --db appdb");
        Assert.Equal(0, e8);
        Assert.Contains(verifyLines, l => l.Contains("Bonn"));

        var (errLines, e9) = CliRunner.Run(state, "floci sql exec \"SELEC * FROM employees\" --db appdb");
        Assert.Equal(1, e9);
        Assert.Contains(errLines, l => l.Contains("Msg 102"));

        var (helpLines, e10) = CliRunner.Run(state, "help");
        Assert.Equal(0, e10);
        Assert.Contains(helpLines, l => l.Contains("floci sql exec"));
        Assert.Contains(helpLines, l => l.Contains("floci sql db create"));
    }

    [Fact]
    public void Cli_RedisFlow_SetIncrHashListWrongTypeAndStatus()
    {
        var state = LabEngine.FreshState();

        var (setLines, e1) = CliRunner.Run(state, "floci redis redis-floci-lab SET session:42 \"abc123\" EX 300");
        Assert.Equal(0, e1);
        Assert.Contains(setLines, l => l == "OK");

        var (getLines, e2) = CliRunner.Run(state, "floci redis redis-floci-lab GET session:42");
        Assert.Equal(0, e2);
        Assert.Contains(getLines, l => l == "abc123");

        var (incLines, e3) = CliRunner.Run(state, "floci redis redis-floci-lab INCR counter:visits");
        Assert.Equal(0, e3);
        Assert.Contains(incLines, l => l == "1");
        var (inc2Lines, e4) = CliRunner.Run(state, "floci redis redis-floci-lab INCR counter:visits");
        Assert.Equal(0, e4);
        Assert.Contains(inc2Lines, l => l == "2");

        var (hashLines, e5) = CliRunner.Run(state, "floci redis redis-floci-lab HSET user:1 name \"Ada\" city \"Berlin\"");
        Assert.Equal(0, e5);
        Assert.Contains(hashLines, l => l == "2");

        var (_, e6) = CliRunner.Run(state, "floci redis redis-floci-lab LPUSH queue:jobs \"job-1\"");
        Assert.Equal(0, e6);
        var (rangeLines, e7) = CliRunner.Run(state, "floci redis redis-floci-lab LRANGE queue:jobs 0 -1");
        Assert.Equal(0, e7);
        Assert.Contains(rangeLines, l => l == "job-1");

        var (wrongLines, e8) = CliRunner.Run(state, "floci redis redis-floci-lab GET user:1");
        Assert.Equal(1, e8);
        Assert.Contains(wrongLines, l => l.Contains("WRONGTYPE"));

        var (createLines, e9) = CliRunner.Run(state, "floci redis cache create extra-cache");
        Assert.Equal(0, e9);
        Assert.Contains(createLines, l => l.Contains("Created Redis cache 'extra-cache'"));

        var (dupLines, eDup) = CliRunner.Run(state, "floci redis cache create extra-cache");
        Assert.Equal(1, eDup);

        var (statusLines, e10) = CliRunner.Run(state, "floci status");
        Assert.Equal(0, e10);
        Assert.Contains(statusLines, l => l.Contains("Azure SQL") && l.Contains("sql-floci-lab"));
        Assert.Contains(statusLines, l => l.Contains("Redis") && l.Contains("2 cache(s)"));

        var (helpLines, _) = CliRunner.Run(state, "help");
        Assert.Contains(helpLines, l => l.Contains("floci redis <cache>"));
        Assert.Contains(helpLines, l => l.Contains("floci redis cache create"));
    }
}

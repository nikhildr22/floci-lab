using System.Globalization;
using System.Text;

namespace FlociLab.Api;

/// <summary>
/// Simulated Azure SQL (embedded T-SQL subset, SPEC §9.1) and Azure Cache for
/// Redis (SPEC §9.2). Static methods take the live <see cref="LabState"/> like
/// <see cref="DataServices"/>; callers must hold the engine gate. Database,
/// table and column names are matched case-insensitively; stored values, Redis
/// keys and hash fields are case-sensitive. SQL errors are
/// <see cref="LabException"/>s with T-SQL-flavoured messages; Redis errors use
/// the real "WRONGTYPE …" / "ERR …" strings.
/// </summary>
public static class SqlRedis
{
    public const string WrongTypeMessage = "WRONGTYPE Operation against a key holding the wrong kind of value";

    /* ================================================================ SQL */

    public static SqlDb? FindSqlDb(LabState state, string? name) =>
        string.IsNullOrWhiteSpace(name)
            ? null
            : state.Sql.Databases.FirstOrDefault(d => string.Equals(d.Name, name.Trim(), StringComparison.OrdinalIgnoreCase));

    public static SqlDb CreateSqlDb(LabState state, string? name)
    {
        name = (name ?? "").Trim();
        if (string.IsNullOrWhiteSpace(name))
            throw new LabException("Database name is required (e.g. floci sql db create appdb).");
        if (FindSqlDb(state, name) is not null)
            throw new LabException($"Msg 1801, Level 16: Database '{name}' already exists on server '{state.Sql.Server}'. Choose a different name or reset the lab.");
        var db = new SqlDb { Name = name, Tables = [] };
        state.Sql.Databases.Add(db);
        state.Version++;
        LabEngine.Log(state, "success", $"Created SQL database '{name}' on server '{state.Sql.Server}'.");
        return db;
    }

    /// <summary>
    /// Resolves the database a statement runs against. A blank name means the
    /// first database. A missing database is a <see cref="LabException"/>
    /// listing the databases that do exist.
    /// </summary>
    private static SqlDb ResolveDb(LabState state, string? dbName)
    {
        var wanted = (dbName ?? "").Trim();
        if (string.IsNullOrWhiteSpace(wanted))
        {
            return state.Sql.Databases.FirstOrDefault()
                ?? throw new LabException($"No database selected on server '{state.Sql.Server}' (no databases exist yet). Create one: floci sql db create <name> — or run CREATE DATABASE <name>.");
        }
        return FindSqlDb(state, wanted)
            ?? throw new LabException($"Database '{wanted}' was not found on server '{state.Sql.Server}'. Databases: {(state.Sql.Databases.Count == 0 ? "(none)" : string.Join(", ", state.Sql.Databases.Select(d => d.Name)))}. Create it: floci sql db create {wanted}.");
    }

    public static SqlTable? FindSqlTable(SqlDb db, string? name) =>
        string.IsNullOrWhiteSpace(name)
            ? null
            : db.Tables.FirstOrDefault(t => string.Equals(t.Name, name.Trim(), StringComparison.OrdinalIgnoreCase));

    private static SqlTable FindTableOrThrow(SqlDb db, string? name)
    {
        var wanted = (name ?? "").Trim();
        return FindSqlTable(db, wanted)
            ?? throw new LabException($"Msg 208, Level 16: Invalid object name '{wanted}'.");
    }

    private static SqlColumn FindColumnOrThrow(SqlTable table, string? name)
    {
        var wanted = (name ?? "").Trim();
        return table.Columns.FirstOrDefault(c => string.Equals(c.Name, wanted, StringComparison.OrdinalIgnoreCase))
            ?? throw new LabException($"Msg 207, Level 16: Invalid column name '{wanted}'.");
    }

    /// <summary>Creates a table in an existing database (setup-op createSqlTable).</summary>
    public static SqlTable CreateSqlTable(LabState state, string? dbName, string? name, IReadOnlyList<SqlColumn>? columns)
    {
        var db = ResolveDb(state, dbName);
        name = (name ?? "").Trim();
        if (string.IsNullOrWhiteSpace(name))
            throw new LabException("Table name is required (e.g. CREATE TABLE employees (id INT)).");
        if (FindSqlTable(db, name) is not null)
            throw new LabException($"Msg 2714, Level 16: There is already an object named '{name}' in database '{db.Name}'.");
        var table = new SqlTable { Name = name, Columns = NormalizeColumns(columns), Rows = [] };
        db.Tables.Add(table);
        state.Version++;
        LabEngine.Log(state, "success", $"Created SQL table '{name}' in database '{db.Name}' ({table.Columns.Count} column(s)).");
        return table;
    }

    private static List<SqlColumn> NormalizeColumns(IReadOnlyList<SqlColumn>? columns)
    {
        if (columns is null || columns.Count == 0)
            throw new LabException("A table needs at least one column (e.g. CREATE TABLE employees (id INT, name NVARCHAR(100))).");
        var result = new List<SqlColumn>();
        foreach (var column in columns)
        {
            var colName = (column.Name ?? "").Trim();
            if (string.IsNullOrWhiteSpace(colName))
                throw new LabException("Column name is required for every column.");
            if (result.Any(c => string.Equals(c.Name, colName, StringComparison.OrdinalIgnoreCase)))
                throw new LabException($"Msg 2705, Level 16: Column names must be unique. Column '{colName}' is specified more than once.");
            var type = string.IsNullOrWhiteSpace(column.Type) ? "NVARCHAR(100)" : column.Type.Trim().ToUpperInvariant().Replace(" ", "");
            result.Add(new SqlColumn { Name = colName, Type = type });
        }
        return result;
    }

    /// <summary>
    /// Seeds one row (setup-op seedSqlRow): auto-creates the database and table
    /// when missing. A new table's columns are inferred from the row keys in
    /// order (numeric-looking values → INT, otherwise NVARCHAR(100)); an
    /// existing table gains any new row keys as columns.
    /// </summary>
    public static SqlRow SeedSqlRow(LabState state, string? dbName, string? tableName, IReadOnlyDictionary<string, string>? row)
    {
        var dbNameText = (dbName ?? "").Trim();
        if (string.IsNullOrWhiteSpace(dbNameText))
            throw new LabException("seedSqlRow needs a db name.");
        if (row is null || row.Count == 0)
            throw new LabException("seedSqlRow needs a non-empty row (e.g. {\"id\":\"1\",\"name\":\"Ada\"}).");
        var tableNameText = (tableName ?? "").Trim();
        if (string.IsNullOrWhiteSpace(tableNameText))
            throw new LabException("seedSqlRow needs a table name.");

        var db = FindSqlDb(state, dbNameText) ?? CreateSqlDb(state, dbNameText);
        var table = FindSqlTable(db, tableNameText);
        if (table is null)
        {
            table = new SqlTable
            {
                Name = tableNameText,
                Columns = row.Keys.Select(k => new SqlColumn { Name = k.Trim(), Type = InferColumnType(row[k]) }).Where(c => c.Name.Length > 0).ToList(),
                Rows = [],
            };
            db.Tables.Add(table);
        }
        foreach (var key in row.Keys)
        {
            var colName = key.Trim();
            if (colName.Length > 0 && table.Columns.All(c => !string.Equals(c.Name, colName, StringComparison.OrdinalIgnoreCase)))
                table.Columns.Add(new SqlColumn { Name = colName, Type = InferColumnType(row[key]) });
        }
        var values = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var column in table.Columns)
            values[column.Name] = row.TryGetValue(column.Name, out var v) ? v ?? "" : "";
        var sqlRow = new SqlRow { Values = values };
        table.Rows.Add(sqlRow);
        state.Version++;
        LabEngine.Log(state, "success", $"Seeded a row into SQL table '{table.Name}' in database '{db.Name}'.");
        return sqlRow;
    }

    private static string InferColumnType(string? value) =>
        value is not null && decimal.TryParse(value.Trim(), NumberStyles.Number, CultureInfo.InvariantCulture, out _)
            ? "INT"
            : "NVARCHAR(100)";

    /* ------------------------------------------------------------ tokenizer */

    private enum TokKind { Ident, String, Number, Symbol }

    private sealed class Tok
    {
        public required TokKind Kind { get; init; }
        /* Ident: name as written (brackets stripped). String: unescaped value.
           Number: raw digits (sign kept). Symbol: the single character. */
        public required string Text { get; init; }
        public string Display => Kind == TokKind.String ? $"'{Text}'" : Text;
    }

    private static LabException SyntaxNear(string near) =>
        new($"Msg 102, Level 15: Incorrect syntax near '{near}'.");

    private static List<Tok> TokenizeSql(string sql)
    {
        var tokens = new List<Tok>();
        var i = 0;
        while (i < sql.Length)
        {
            var c = sql[i];
            if (char.IsWhiteSpace(c)) { i++; continue; }

            if (c == '[')
            {
                var sb = new StringBuilder();
                i++;
                var closed = false;
                while (i < sql.Length)
                {
                    if (sql[i] == ']')
                    {
                        if (i + 1 < sql.Length && sql[i + 1] == ']') { sb.Append(']'); i += 2; continue; }
                        closed = true;
                        i++;
                        break;
                    }
                    sb.Append(sql[i]);
                    i++;
                }
                if (!closed) throw SyntaxNear("[" + sb);
                tokens.Add(new Tok { Kind = TokKind.Ident, Text = sb.ToString() });
                continue;
            }

            if (c == '\'')
            {
                var sb = new StringBuilder();
                i++;
                var closed = false;
                while (i < sql.Length)
                {
                    if (sql[i] == '\'')
                    {
                        if (i + 1 < sql.Length && sql[i + 1] == '\'') { sb.Append('\''); i += 2; continue; }
                        closed = true;
                        i++;
                        break;
                    }
                    sb.Append(sql[i]);
                    i++;
                }
                if (!closed) throw SyntaxNear("'" + sb);
                tokens.Add(new Tok { Kind = TokKind.String, Text = sb.ToString() });
                continue;
            }

            if (char.IsDigit(c) ||
                ((c is '+' or '-') && i + 1 < sql.Length && char.IsDigit(sql[i + 1])) ||
                (c == '.' && i + 1 < sql.Length && char.IsDigit(sql[i + 1])))
            {
                var start = i;
                if (sql[i] is '+' or '-') i++;
                while (i < sql.Length && char.IsDigit(sql[i])) i++;
                if (i < sql.Length && sql[i] == '.' && i + 1 < sql.Length && char.IsDigit(sql[i + 1]))
                {
                    i++;
                    while (i < sql.Length && char.IsDigit(sql[i])) i++;
                }
                tokens.Add(new Tok { Kind = TokKind.Number, Text = sql[start..i] });
                continue;
            }

            if (char.IsLetter(c) || c == '_')
            {
                var start = i;
                while (i < sql.Length && (char.IsLetterOrDigit(sql[i]) || sql[i] is '_' or '$')) i++;
                tokens.Add(new Tok { Kind = TokKind.Ident, Text = sql[start..i] });
                continue;
            }

            if (c is ',' or '(' or ')' or '=' or '*' or ';')
            {
                tokens.Add(new Tok { Kind = TokKind.Symbol, Text = c.ToString() });
                i++;
                continue;
            }

            throw SyntaxNear(c.ToString());
        }
        return tokens;
    }

    private sealed class SqlParser
    {
        private readonly List<Tok> _tokens;
        private int _pos;

        public SqlParser(List<Tok> tokens) => _tokens = tokens;

        public Tok? Cur => _pos < _tokens.Count ? _tokens[_pos] : null;
        public bool AtEnd => _pos >= _tokens.Count;

        public string Near => Cur?.Display ?? "";

        public void Consume() => _pos++;

        public LabException Syntax() => SyntaxNear(Near);

        public bool IsKeyword(string keyword) =>
            Cur is { Kind: TokKind.Ident } t && string.Equals(t.Text, keyword, StringComparison.OrdinalIgnoreCase);

        public bool AcceptKeyword(string keyword)
        {
            if (!IsKeyword(keyword)) return false;
            _pos++;
            return true;
        }

        public void ExpectKeyword(string keyword)
        {
            if (!AcceptKeyword(keyword)) throw Syntax();
        }

        public bool AcceptSymbol(string symbol)
        {
            if (Cur is not { Kind: TokKind.Symbol } t || t.Text != symbol) return false;
            _pos++;
            return true;
        }

        public void ExpectSymbol(string symbol)
        {
            if (!AcceptSymbol(symbol)) throw Syntax();
        }

        public string ExpectIdent()
        {
            if (Cur is not { Kind: TokKind.Ident } t) throw Syntax();
            _pos++;
            return t.Text;
        }

        /* Literal values normalize to strings: strings unescaped, numbers as
           written (leading '+' stripped), NULL → "". */
        public string ParseLiteral()
        {
            if (Cur is { Kind: TokKind.String } s) { _pos++; return s.Text; }
            if (Cur is { Kind: TokKind.Number } n) { _pos++; return n.Text.TrimStart('+'); }
            if (IsKeyword("NULL")) { _pos++; return ""; }
            throw Syntax();
        }

        public void EndOfStatement()
        {
            AcceptSymbol(";");
            if (!AtEnd) throw Syntax();
        }
    }

    /* ------------------------------------------------------------- exec */

    /// <summary>
    /// Executes ONE T-SQL statement against <paramref name="dbName"/> (null/blank
    /// = first database). CREATE DATABASE is special-cased: it runs with no
    /// database context (any or a missing/pseudo db name such as "master" is
    /// accepted), mirroring a fresh sqlcmd session.
    /// </summary>
    public static SqlExecResult ExecuteSql(LabState state, string? dbName, string? sql)
    {
        var text = sql ?? "";
        var tokens = TokenizeSql(text);
        if (tokens.Count == 0) throw SyntaxNear("");

        var isCreateDatabase = tokens.Count >= 2 &&
            tokens[0].Kind == TokKind.Ident && string.Equals(tokens[0].Text, "CREATE", StringComparison.OrdinalIgnoreCase) &&
            tokens[1].Kind == TokKind.Ident && string.Equals(tokens[1].Text, "DATABASE", StringComparison.OrdinalIgnoreCase);

        SqlDb? db = isCreateDatabase ? null : ResolveDb(state, dbName);
        var p = new SqlParser(tokens);

        if (p.IsKeyword("CREATE"))
        {
            p.ExpectKeyword("CREATE");
            if (p.AcceptKeyword("DATABASE"))
            {
                var name = p.ExpectIdent().Trim();
                p.EndOfStatement();
                if (string.IsNullOrWhiteSpace(name)) throw SyntaxNear(name);
                CreateSqlDb(state, name);
                return new SqlExecResult { Affected = 0 };
            }
            if (p.AcceptKeyword("TABLE"))
            {
                _ = ParseCreateTable(state, db!, p);
                return new SqlExecResult { Affected = 0 };
            }
            throw p.Syntax();
        }
        if (p.IsKeyword("DROP"))
        {
            p.ExpectKeyword("DROP");
            p.ExpectKeyword("TABLE");
            var tableName = p.ExpectIdent();
            p.EndOfStatement();
            var table = FindTableOrThrow(db!, tableName);
            db!.Tables.Remove(table);
            state.Version++;
            LabEngine.Log(state, "info", $"Dropped SQL table '{table.Name}' in database '{db.Name}'.");
            return new SqlExecResult { Affected = 0 };
        }
        if (p.IsKeyword("INSERT")) return ParseInsert(state, db!, p);
        if (p.IsKeyword("SELECT")) return ParseSelect(db!, p);
        if (p.IsKeyword("UPDATE")) return ParseUpdate(state, db!, p);
        if (p.IsKeyword("DELETE")) return ParseDelete(state, db!, p);
        throw p.Syntax();
    }

    /// <summary>Alias matching the endpoint/CLI "exec" verb.</summary>
    public static SqlExecResult Exec(LabState state, string? dbName, string? sql) => ExecuteSql(state, dbName, sql);

    private static SqlTable ParseCreateTable(LabState state, SqlDb db, SqlParser p)
    {
        var tableName = p.ExpectIdent().Trim();
        p.ExpectSymbol("(");
        var columns = new List<SqlColumn>();
        while (true)
        {
            var colName = p.ExpectIdent().Trim();
            if (columns.Any(c => string.Equals(c.Name, colName, StringComparison.OrdinalIgnoreCase)))
                throw new LabException($"Msg 2705, Level 16: Column names must be unique. Column '{colName}' is specified more than once.");
            var type = ParseColumnType(p);
            columns.Add(new SqlColumn { Name = colName, Type = type });
            if (p.AcceptSymbol(",")) continue;
            break;
        }
        p.ExpectSymbol(")");
        p.EndOfStatement();
        return CreateSqlTable(state, db.Name, tableName, columns);
    }

    /* Types are stored normalized: upper-cased with spaces stripped, length kept,
       e.g. VARCHAR(100), DECIMAL(10,2), NVARCHAR(MAX). */
    private static string ParseColumnType(SqlParser p)
    {
        var type = p.ExpectIdent().ToUpperInvariant();
        if (type == "DOUBLE" && p.IsKeyword("PRECISION")) { p.AcceptKeyword("PRECISION"); type = "DOUBLE PRECISION"; }
        if (!p.AcceptSymbol("(")) return type.Replace(" ", "");
        var args = new StringBuilder("(");
        while (true)
        {
            if (p.Cur is { Kind: TokKind.Number } n) { args.Append(n.Text); p.Consume(); }
            else if (p.Cur is { Kind: TokKind.Ident } id) { args.Append(id.Text.ToUpperInvariant()); p.Consume(); }
            else throw p.Syntax();
            if (p.AcceptSymbol(",")) { args.Append(','); continue; }
            break;
        }
        p.ExpectSymbol(")");
        args.Append(')');
        return (type + args.ToString()).Replace(" ", "");
    }

    private static SqlExecResult ParseInsert(LabState state, SqlDb db, SqlParser p)
    {
        p.ExpectKeyword("INSERT");
        p.AcceptKeyword("INTO");
        var table = FindTableOrThrow(db, p.ExpectIdent());

        List<SqlColumn>? namedColumns = null;
        if (p.AcceptSymbol("("))
        {
            namedColumns = [];
            while (true)
            {
                var column = FindColumnOrThrow(table, p.ExpectIdent());
                if (namedColumns.Any(c => string.Equals(c.Name, column.Name, StringComparison.OrdinalIgnoreCase)))
                    throw new LabException($"Msg 2705, Level 16: Column names must be unique. Column '{column.Name}' is specified more than once in the insert list.");
                namedColumns.Add(column);
                if (p.AcceptSymbol(",")) continue;
                break;
            }
            p.ExpectSymbol(")");
        }

        p.ExpectKeyword("VALUES");
        p.ExpectSymbol("(");
        var values = new List<string>();
        while (true)
        {
            values.Add(p.ParseLiteral());
            if (p.AcceptSymbol(",")) continue;
            break;
        }
        p.ExpectSymbol(")");
        p.EndOfStatement();

        var row = new SqlRow { Values = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase) };
        foreach (var column in table.Columns) row.Values[column.Name] = "";

        if (namedColumns is not null)
        {
            if (values.Count != namedColumns.Count)
                throw new LabException($"Msg 213, Level 16: Column name or number of supplied values does not match table definition. {namedColumns.Count} column(s) listed but {values.Count} value(s) supplied.");
            for (var i = 0; i < namedColumns.Count; i++)
                row.Values[namedColumns[i].Name] = values[i];
        }
        else
        {
            if (values.Count != table.Columns.Count)
                throw new LabException($"Msg 213, Level 16: Column name or number of supplied values does not match table definition. Table '{table.Name}' has {table.Columns.Count} column(s) but {values.Count} value(s) were supplied — list the columns or supply one value per column.");
            for (var i = 0; i < table.Columns.Count; i++)
                row.Values[table.Columns[i].Name] = values[i];
        }

        table.Rows.Add(row);
        state.Version++;
        LabEngine.Log(state, "success", $"Inserted 1 row into SQL table '{table.Name}' in database '{db.Name}'.");
        return new SqlExecResult { Affected = 1 };
    }

    private sealed record Predicate(SqlColumn Column, string Value);

    private static List<Predicate> ParsePredicates(SqlParser p, SqlTable table)
    {
        var predicates = new List<Predicate>();
        while (true)
        {
            var column = FindColumnOrThrow(table, p.ExpectIdent());
            p.ExpectSymbol("=");
            predicates.Add(new Predicate(column, p.ParseLiteral()));
            if (p.AcceptKeyword("AND")) continue;
            break;
        }
        return predicates;
    }

    private static bool RowMatches(SqlRow row, IReadOnlyList<Predicate> predicates) =>
        predicates.All(pred => ValuesEqual(row.Values.TryGetValue(pred.Column.Name, out var v) ? v : "", pred.Value));

    private static bool ValuesEqual(string stored, string literal)
    {
        if (decimal.TryParse(stored, NumberStyles.Number, CultureInfo.InvariantCulture, out var a) &&
            decimal.TryParse(literal, NumberStyles.Number, CultureInfo.InvariantCulture, out var b))
            return a == b;
        return string.Equals(stored, literal, StringComparison.Ordinal);
    }

    private static int CompareValues(string x, string y)
    {
        if (decimal.TryParse(x, NumberStyles.Number, CultureInfo.InvariantCulture, out var a) &&
            decimal.TryParse(y, NumberStyles.Number, CultureInfo.InvariantCulture, out var b))
            return a.CompareTo(b);
        var ci = string.Compare(x, y, StringComparison.OrdinalIgnoreCase);
        return ci != 0 ? ci : string.Compare(x, y, StringComparison.Ordinal);
    }

    private static SqlExecResult ParseSelect(SqlDb db, SqlParser p)
    {
        p.ExpectKeyword("SELECT");
        List<string>? wanted = null;
        if (!p.AcceptSymbol("*"))
        {
            wanted = [];
            while (true)
            {
                wanted.Add(p.ExpectIdent());
                if (p.AcceptSymbol(",")) continue;
                break;
            }
        }
        p.ExpectKeyword("FROM");
        var table = FindTableOrThrow(db, p.ExpectIdent());
        var columns = wanted is null
            ? table.Columns.ToList()
            : wanted.Select(w => FindColumnOrThrow(table, w)).ToList();

        var predicates = new List<Predicate>();
        if (p.AcceptKeyword("WHERE"))
            predicates = ParsePredicates(p, table);

        SqlColumn? orderColumn = null;
        var descending = false;
        if (p.AcceptKeyword("ORDER"))
        {
            p.ExpectKeyword("BY");
            orderColumn = FindColumnOrThrow(table, p.ExpectIdent());
            if (p.AcceptKeyword("DESC")) descending = true;
            else p.AcceptKeyword("ASC");
        }
        p.EndOfStatement();

        IEnumerable<SqlRow> matched = table.Rows.Where(r => RowMatches(r, predicates));
        if (orderColumn is not null)
        {
            var col = orderColumn;
            matched = descending
                ? matched.OrderByDescending(r => r.Values.TryGetValue(col.Name, out var v) ? v : "", Comparer<string>.Create(CompareValues))
                : matched.OrderBy(r => r.Values.TryGetValue(col.Name, out var v) ? v : "", Comparer<string>.Create(CompareValues));
        }

        var rows = matched.Select(r =>
        {
            var dict = new Dictionary<string, string>(StringComparer.Ordinal);
            foreach (var column in columns)
                dict[column.Name] = r.Values.TryGetValue(column.Name, out var v) ? v : "";
            return dict;
        }).ToList();

        return new SqlExecResult
        {
            Columns = columns.Select(c => c.Name).ToList(),
            Rows = rows,
            Affected = rows.Count,
        };
    }

    private static SqlExecResult ParseUpdate(LabState state, SqlDb db, SqlParser p)
    {
        p.ExpectKeyword("UPDATE");
        var table = FindTableOrThrow(db, p.ExpectIdent());
        p.ExpectKeyword("SET");
        var assignments = new List<(SqlColumn Column, string Value)>();
        while (true)
        {
            var column = FindColumnOrThrow(table, p.ExpectIdent());
            p.ExpectSymbol("=");
            assignments.Add((column, p.ParseLiteral()));
            if (p.AcceptSymbol(",")) continue;
            break;
        }
        /* UPDATE requires a WHERE clause in this sim (the safe habit, taught in the lesson). */
        p.ExpectKeyword("WHERE");
        var predicates = ParsePredicates(p, table);
        p.EndOfStatement();

        var affected = 0;
        foreach (var row in table.Rows)
        {
            if (!RowMatches(row, predicates)) continue;
            foreach (var (column, value) in assignments)
                row.Values[column.Name] = value;
            affected++;
        }
        if (affected > 0) state.Version++;
        LabEngine.Log(state, "info", $"Updated {affected} row(s) in SQL table '{table.Name}' in database '{db.Name}'.");
        return new SqlExecResult { Affected = affected };
    }

    private static SqlExecResult ParseDelete(LabState state, SqlDb db, SqlParser p)
    {
        p.ExpectKeyword("DELETE");
        p.AcceptKeyword("FROM");
        var table = FindTableOrThrow(db, p.ExpectIdent());
        var predicates = new List<Predicate>();
        if (p.AcceptKeyword("WHERE"))
            predicates = ParsePredicates(p, table);
        p.EndOfStatement();

        var affected = table.Rows.RemoveAll(r => RowMatches(r, predicates));
        if (affected > 0) state.Version++;
        LabEngine.Log(state, "info", $"Deleted {affected} row(s) from SQL table '{table.Name}' in database '{db.Name}'.");
        return new SqlExecResult { Affected = affected };
    }

    /* ================================================================ Redis */

    public static RedisCache? FindRedisCache(LabState state, string? name) =>
        string.IsNullOrWhiteSpace(name)
            ? null
            : state.Caches.FirstOrDefault(c => string.Equals(c.Name, name.Trim(), StringComparison.OrdinalIgnoreCase));

    public static RedisCache FindRedisCacheOrThrow(LabState state, string? name)
    {
        var wanted = (name ?? "").Trim();
        return FindRedisCache(state, wanted)
            ?? throw new LabException($"Redis cache '{wanted}' was not found. Caches: {(state.Caches.Count == 0 ? "(none)" : string.Join(", ", state.Caches.Select(c => c.Name)))}. Create it: floci redis cache create {wanted}.");
    }

    public static RedisCache CreateRedisCache(LabState state, string? name)
    {
        name = (name ?? "").Trim();
        if (string.IsNullOrWhiteSpace(name))
            throw new LabException("Redis cache name is required (e.g. floci redis cache create session-cache).");
        if (FindRedisCache(state, name) is not null)
            throw new LabException($"Redis cache '{name}' already exists. Pick a different name or reset the lab.");
        var cache = new RedisCache { Name = name, Keys = [] };
        state.Caches.Add(cache);
        state.Version++;
        LabEngine.Log(state, "success", $"Created Redis cache '{name}'.");
        return cache;
    }

    /* ------------------------------------------------------------ expiry */

    /// <summary>Removes expired keys from one cache. Called at the start of every
    /// Redis command, from CloneRedacted (the state-DTO read path) and from the
    /// redisKeys check, so expired keys are never observed as live.</summary>
    public static int SweepExpired(RedisCache cache, DateTime? nowUtc = null)
    {
        var now = nowUtc ?? DateTime.UtcNow;
        var removed = cache.Keys.RemoveAll(k =>
            !string.IsNullOrWhiteSpace(k.ExpiresAtUtc) &&
            DateTime.TryParse(k.ExpiresAtUtc, CultureInfo.InvariantCulture,
                DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out var until) &&
            until <= now);
        return removed;
    }

    /// <summary>Sweeps expired keys from every cache in the state.</summary>
    public static int SweepExpired(LabState state, DateTime? nowUtc = null)
    {
        var now = nowUtc ?? DateTime.UtcNow;
        var removed = 0;
        foreach (var cache in state.Caches)
            removed += SweepExpired(cache, now);
        return removed;
    }

    private static RedisKey? FindKey(RedisCache cache, string key) =>
        cache.Keys.FirstOrDefault(k => string.Equals(k.Key, key, StringComparison.Ordinal));

    private static LabException WrongType() => new(WrongTypeMessage);

    private static void RequireType(RedisKey key, string type)
    {
        if (!string.Equals(key.Type, type, StringComparison.OrdinalIgnoreCase))
            throw WrongType();
    }

    private static RedisKey GetOrCreateKey(RedisCache cache, string key, string type)
    {
        var existing = FindKey(cache, key);
        if (existing is not null)
        {
            RequireType(existing, type);
            EnsureTypedValue(existing);
            return existing;
        }
        var created = new RedisKey { Key = key, Type = type };
        EnsureTypedValue(created);
        cache.Keys.Add(created);
        return created;
    }

    private static void EnsureTypedValue(RedisKey key)
    {
        switch (key.Type.ToLowerInvariant())
        {
            case "string": key.StringValue ??= ""; break;
            case "hash": key.HashValue ??= new Dictionary<string, string>(StringComparer.Ordinal); break;
            case "list": key.ListValue ??= []; break;
            case "set": key.SetValue ??= []; break;
        }
    }

    private static long ParseLong(string token, string verb)
    {
        if (!long.TryParse(token, NumberStyles.Integer, CultureInfo.InvariantCulture, out var value))
            throw new LabException("ERR value is not an integer or out of range");
        return value;
    }

    private static void Arity(IReadOnlyList<string> tokens, int min, int max, string verb)
    {
        if (tokens.Count < min || tokens.Count > max)
            throw new LabException($"ERR wrong number of arguments for '{verb.ToLowerInvariant()}' command");
    }

    /// <summary>Executes a Redis command given as a raw command string (tokenized with ShellUtil).</summary>
    public static string ExecuteRedis(LabState state, string? cacheName, string? command)
    {
        var cache = FindRedisCacheOrThrow(state, cacheName);
        var result = Execute(cache, ShellUtil.Tokenize(command ?? ""));
        state.Version++;
        return result;
    }

    /// <summary>Executes a Redis command (already tokenized) against a named cache in the state.</summary>
    public static string ExecuteRedis(LabState state, string? cacheName, IReadOnlyList<string> tokens)
    {
        var cache = FindRedisCacheOrThrow(state, cacheName);
        var result = Execute(cache, tokens);
        state.Version++;
        return result;
    }

    /// <summary>
    /// Executes one Redis command against a cache. Lazy expiry is swept first.
    /// Multi-value replies (HGETALL, LRANGE, SMEMBERS, KEYS) are newline-joined
    /// strings; looking up a missing string/field yields "(nil)" and an empty
    /// collection yields "".
    /// </summary>
    public static string Execute(RedisCache cache, IReadOnlyList<string> tokens)
    {
        SweepExpired(cache);
        if (tokens is null || tokens.Count == 0)
            throw new LabException("ERR empty command");

        var verb = tokens[0];
        var cmd = verb.ToUpperInvariant();

        switch (cmd)
        {
            case "PING":
                Arity(tokens, 1, 2, verb);
                return tokens.Count == 2 ? tokens[1] : "PONG";

            case "SET":
            {
                Arity(tokens, 3, 5, verb);
                string? expiresAt = null;
                if (tokens.Count > 3)
                {
                    var option = tokens[3];
                    if (tokens.Count != 5 || !string.Equals(option, "EX", StringComparison.OrdinalIgnoreCase))
                        throw new LabException("ERR syntax error");
                    var seconds = ParseLong(tokens[4], verb);
                    expiresAt = DateTime.UtcNow.AddSeconds(seconds).ToString("o", CultureInfo.InvariantCulture);
                }
                var key = FindKey(cache, tokens[1]);
                if (key is null)
                {
                    key = new RedisKey { Key = tokens[1], Type = "string" };
                    cache.Keys.Add(key);
                }
                /* SET overwrites any existing type and clears any previous TTL. */
                key.Type = "string";
                key.StringValue = tokens[2];
                key.HashValue = null;
                key.ListValue = null;
                key.SetValue = null;
                key.ExpiresAtUtc = expiresAt;
                return "OK";
            }

            case "GET":
            {
                Arity(tokens, 2, 2, verb);
                var key = FindKey(cache, tokens[1]);
                if (key is null) return "(nil)";
                RequireType(key, "string");
                return key.StringValue ?? "";
            }

            case "DEL":
            {
                Arity(tokens, 2, int.MaxValue, verb);
                var deleted = 0;
                for (var i = 1; i < tokens.Count; i++)
                {
                    var key = FindKey(cache, tokens[i]);
                    if (key is not null) { cache.Keys.Remove(key); deleted++; }
                }
                return deleted.ToString(CultureInfo.InvariantCulture);
            }

            case "EXISTS":
            {
                Arity(tokens, 2, int.MaxValue, verb);
                var count = 0;
                for (var i = 1; i < tokens.Count; i++)
                    if (FindKey(cache, tokens[i]) is not null) count++;
                return count.ToString(CultureInfo.InvariantCulture);
            }

            case "EXPIRE":
            {
                Arity(tokens, 3, 3, verb);
                var key = FindKey(cache, tokens[1]);
                if (key is null) return "0";
                var seconds = ParseLong(tokens[2], verb);
                if (seconds <= 0)
                {
                    cache.Keys.Remove(key);
                    return "1";
                }
                key.ExpiresAtUtc = DateTime.UtcNow.AddSeconds(seconds).ToString("o", CultureInfo.InvariantCulture);
                return "1";
            }

            case "TTL":
            {
                Arity(tokens, 2, 2, verb);
                var key = FindKey(cache, tokens[1]);
                if (key is null) return "-2";
                if (string.IsNullOrWhiteSpace(key.ExpiresAtUtc) ||
                    !DateTime.TryParse(key.ExpiresAtUtc, CultureInfo.InvariantCulture,
                        DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out var until))
                    return "-1";
                var remaining = (long)Math.Ceiling((until - DateTime.UtcNow).TotalSeconds);
                return remaining < 0 ? "-2" : remaining.ToString(CultureInfo.InvariantCulture);
            }

            case "INCR":
            case "DECR":
            {
                Arity(tokens, 2, 2, verb);
                var delta = cmd == "INCR" ? 1L : -1L;
                var key = FindKey(cache, tokens[1]);
                long current = 0;
                if (key is not null)
                {
                    RequireType(key, "string");
                    if (!long.TryParse(key.StringValue ?? "", NumberStyles.Integer, CultureInfo.InvariantCulture, out current))
                        throw new LabException("ERR value is not an integer or out of range");
                }
                var next = checked(current + delta);
                key ??= GetOrCreateKey(cache, tokens[1], "string");
                key.StringValue = next.ToString(CultureInfo.InvariantCulture);
                return key.StringValue;
            }

            case "APPEND":
            {
                Arity(tokens, 3, 3, verb);
                var key = GetOrCreateKey(cache, tokens[1], "string");
                key.StringValue = (key.StringValue ?? "") + tokens[2];
                return key.StringValue.Length.ToString(CultureInfo.InvariantCulture);
            }

            case "HSET":
            {
                if (tokens.Count < 4 || tokens.Count % 2 != 0)
                    throw new LabException($"ERR wrong number of arguments for '{verb.ToLowerInvariant()}' command");
                var key = GetOrCreateKey(cache, tokens[1], "hash");
                var added = 0;
                for (var i = 2; i < tokens.Count; i += 2)
                {
                    if (!key.HashValue!.ContainsKey(tokens[i])) added++;
                    key.HashValue[tokens[i]] = tokens[i + 1];
                }
                return added.ToString(CultureInfo.InvariantCulture);
            }

            case "HGET":
            {
                Arity(tokens, 3, 3, verb);
                var key = FindKey(cache, tokens[1]);
                if (key is null) return "(nil)";
                RequireType(key, "hash");
                EnsureTypedValue(key);
                return key.HashValue!.TryGetValue(tokens[2], out var value) ? value : "(nil)";
            }

            case "HGETALL":
            {
                Arity(tokens, 2, 2, verb);
                var key = FindKey(cache, tokens[1]);
                if (key is null) return "";
                RequireType(key, "hash");
                EnsureTypedValue(key);
                return string.Join("\n", key.HashValue!.Select(kv => $"{kv.Key} {kv.Value}"));
            }

            case "HDEL":
            {
                Arity(tokens, 3, int.MaxValue, verb);
                var key = FindKey(cache, tokens[1]);
                if (key is null) return "0";
                RequireType(key, "hash");
                EnsureTypedValue(key);
                var removed = 0;
                for (var i = 2; i < tokens.Count; i++)
                    if (key.HashValue!.Remove(tokens[i])) removed++;
                if (key.HashValue!.Count == 0) cache.Keys.Remove(key);
                return removed.ToString(CultureInfo.InvariantCulture);
            }

            case "LPUSH":
            case "RPUSH":
            {
                Arity(tokens, 3, int.MaxValue, verb);
                var key = GetOrCreateKey(cache, tokens[1], "list");
                for (var i = 2; i < tokens.Count; i++)
                {
                    /* LPUSH pushes each argument to the head in turn (Redis semantics). */
                    if (cmd == "LPUSH") key.ListValue!.Insert(0, tokens[i]);
                    else key.ListValue!.Add(tokens[i]);
                }
                return key.ListValue!.Count.ToString(CultureInfo.InvariantCulture);
            }

            case "LRANGE":
            {
                Arity(tokens, 4, 4, verb);
                var key = FindKey(cache, tokens[1]);
                if (key is null) return "";
                RequireType(key, "list");
                EnsureTypedValue(key);
                var list = key.ListValue!;
                long start = ParseLong(tokens[2], verb);
                long stop = ParseLong(tokens[3], verb);
                if (start < 0) start += list.Count;
                if (stop < 0) stop += list.Count;
                if (start < 0) start = 0;
                if (stop >= list.Count) stop = list.Count - 1;
                if (list.Count == 0 || start > stop) return "";
                return string.Join("\n", list.Skip((int)start).Take((int)(stop - start + 1)));
            }

            case "LLEN":
            {
                Arity(tokens, 2, 2, verb);
                var key = FindKey(cache, tokens[1]);
                if (key is null) return "0";
                RequireType(key, "list");
                EnsureTypedValue(key);
                return key.ListValue!.Count.ToString(CultureInfo.InvariantCulture);
            }

            case "SADD":
            {
                Arity(tokens, 3, int.MaxValue, verb);
                var key = GetOrCreateKey(cache, tokens[1], "set");
                var added = 0;
                for (var i = 2; i < tokens.Count; i++)
                {
                    if (!key.SetValue!.Contains(tokens[i], StringComparer.Ordinal))
                    {
                        key.SetValue!.Add(tokens[i]);
                        added++;
                    }
                }
                return added.ToString(CultureInfo.InvariantCulture);
            }

            case "SREM":
            {
                Arity(tokens, 3, int.MaxValue, verb);
                var key = FindKey(cache, tokens[1]);
                if (key is null) return "0";
                RequireType(key, "set");
                EnsureTypedValue(key);
                var removed = 0;
                for (var i = 2; i < tokens.Count; i++)
                    if (key.SetValue!.Remove(tokens[i])) removed++;
                if (key.SetValue!.Count == 0) cache.Keys.Remove(key);
                return removed.ToString(CultureInfo.InvariantCulture);
            }

            case "SMEMBERS":
            {
                Arity(tokens, 2, 2, verb);
                var key = FindKey(cache, tokens[1]);
                if (key is null) return "";
                RequireType(key, "set");
                EnsureTypedValue(key);
                /* Sorted for a deterministic teaching display (real Redis sets are unordered). */
                return string.Join("\n", key.SetValue!.OrderBy(m => m, StringComparer.Ordinal));
            }

            case "SCARD":
            {
                Arity(tokens, 2, 2, verb);
                var key = FindKey(cache, tokens[1]);
                if (key is null) return "0";
                RequireType(key, "set");
                EnsureTypedValue(key);
                return key.SetValue!.Count.ToString(CultureInfo.InvariantCulture);
            }

            case "KEYS":
            {
                Arity(tokens, 2, 2, verb);
                var pattern = tokens[1];
                return string.Join("\n", cache.Keys
                    .Where(k => GlobMatch(pattern, k.Key))
                    .Select(k => k.Key)
                    .OrderBy(k => k, StringComparer.Ordinal));
            }

            case "FLUSHDB":
                Arity(tokens, 1, 1, verb);
                cache.Keys.Clear();
                return "OK";

            default:
                throw new LabException($"ERR unknown command '{verb}'");
        }
    }

    /* Glob with '*' wildcards only (any number of stars); a pattern without a
       star is an exact match. Classic greedy star-backtracking matcher. */
    private static bool GlobMatch(string pattern, string value)
    {
        var p = 0;
        var v = 0;
        var star = -1;
        var retry = 0;
        while (v < value.Length)
        {
            if (p < pattern.Length && pattern[p] == value[v]) { p++; v++; }
            else if (p < pattern.Length && pattern[p] == '*') { star = p++; retry = v; }
            else if (star >= 0) { p = star + 1; v = ++retry; }
            else return false;
        }
        while (p < pattern.Length && pattern[p] == '*') p++;
        return p == pattern.Length;
    }
}

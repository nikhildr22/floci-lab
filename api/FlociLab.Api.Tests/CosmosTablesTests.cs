using FlociLab.Api;
using Xunit;

namespace FlociLab.Api.Tests;

public class CosmosTablesTests
{
    private static LabState FreshWithContainer()
    {
        var state = LabEngine.FreshState();
        CosmosTables.CreateCosmosDb(state, "shop");
        CosmosTables.CreateCosmosContainer(state, "shop", "products", "/category");
        return state;
    }

    private static CheckOutcome Eval(LabState state, CheckItem check) =>
        CheckEvaluator.Evaluate(state, [check], "")[0];

    [Fact]
    public void Cosmos_CreateDbAndContainer_DefaultPkPath_AndDupErrors409()
    {
        var state = LabEngine.FreshState();
        Assert.Equal("cosmos-floci-lab", state.Cosmos.Account);
        Assert.Empty(state.Cosmos.Databases);
        Assert.Empty(state.Tables);

        var db = CosmosTables.CreateCosmosDb(state, "shop");
        Assert.Equal("shop", db.Name);
        var dupDb = Assert.Throws<ConflictException>(() => CosmosTables.CreateCosmosDb(state, "shop"));
        Assert.Contains("409", dupDb.Message);

        var container = CosmosTables.CreateCosmosContainer(state, "shop", "products");
        Assert.Equal("/category", container.PartitionKeyPath);
        Assert.Throws<ConflictException>(() => CosmosTables.CreateCosmosContainer(state, "shop", "products"));
        Assert.Throws<NotFoundException>(() => CosmosTables.CreateCosmosContainer(state, "missing", "products"));

        var custom = CosmosTables.CreateCosmosContainer(state, "shop", "orders", "/tenant");
        Assert.Equal("/tenant", custom.PartitionKeyPath);
    }

    [Fact]
    public void Cosmos_CreateItem_ReadVerbatim_AndDup409()
    {
        var state = FreshWithContainer();
        var body = "{\"id\":\"p1\",\"category\":\"books\",\"price\":12}";
        var item = CosmosTables.CreateCosmosItem(state, "shop", "products", "p1", "books", body);
        Assert.Equal("etag-1", item.Etag);
        Assert.Equal(body, CosmosTables.GetCosmosItem(state, "shop", "products", "p1", "books").Body);

        var dup = Assert.Throws<ConflictException>(() =>
            CosmosTables.CreateCosmosItem(state, "shop", "products", "p1", "books", body));
        Assert.Contains("409", dup.Message);
        Assert.Contains("(id, partitionKey)", dup.Message);
    }

    [Fact]
    public void Cosmos_SameIdDifferentPartitionKey_Coexists()
    {
        var state = FreshWithContainer();
        CosmosTables.CreateCosmosItem(state, "shop", "products", "p1", "books", "{\"id\":\"p1\",\"category\":\"books\"}");
        CosmosTables.CreateCosmosItem(state, "shop", "products", "p1", "games", "{\"id\":\"p1\",\"category\":\"games\"}");

        Assert.Equal(2, CosmosTables.QueryCosmosItems(state, "shop", "products").Count);
        Assert.Contains("books", CosmosTables.GetCosmosItem(state, "shop", "products", "p1", "books").Body);
        Assert.Contains("games", CosmosTables.GetCosmosItem(state, "shop", "products", "p1", "games").Body);
    }

    [Fact]
    public void Cosmos_ReadMissing_404WithDifferentPartitionKeyGuidance()
    {
        var state = FreshWithContainer();
        CosmosTables.CreateCosmosItem(state, "shop", "products", "p1", "books", "{\"id\":\"p1\"}");
        var ex = Assert.Throws<NotFoundException>(() =>
            CosmosTables.GetCosmosItem(state, "shop", "products", "p1", "games"));
        Assert.Contains("404", ex.Message);
        Assert.Contains("same id may exist under a different partition key", ex.Message);
        Assert.Contains("books", ex.Message);
        Assert.Throws<NotFoundException>(() => CosmosTables.GetCosmosItem(state, "shop", "nope", "p1", "books"));
    }

    [Fact]
    public void Cosmos_UpsertCreatesThenOverwrites_AndBumpsEtag()
    {
        var state = FreshWithContainer();
        var created = CosmosTables.UpsertCosmosItem(state, "shop", "products", "p1", "books", "{\"id\":\"p1\",\"v\":1}");
        Assert.Equal("etag-1", created.Etag);

        var overwritten = CosmosTables.UpsertCosmosItem(state, "shop", "products", "p1", "books", "{\"id\":\"p1\",\"v\":2}");
        Assert.Equal("etag-2", overwritten.Etag);
        Assert.Contains("\"v\":2", overwritten.Body);
        Assert.Single(CosmosTables.QueryCosmosItems(state, "shop", "products"));
    }

    [Fact]
    public void Cosmos_ReplaceWithStaleEtag_412_AndGoodEtagSucceeds()
    {
        var state = FreshWithContainer();
        var item = CosmosTables.CreateCosmosItem(state, "shop", "products", "p1", "books", "{\"id\":\"p1\",\"v\":1}");

        var stale = Assert.Throws<PreconditionException>(() =>
            CosmosTables.ReplaceCosmosItem(state, "shop", "products", "p1", "books", "{\"id\":\"p1\",\"v\":2}", "etag-999"));
        Assert.Contains("412", stale.Message);
        Assert.Contains(item.Etag, stale.Message);
        Assert.Contains("\"v\":1", CosmosTables.GetCosmosItem(state, "shop", "products", "p1", "books").Body);

        var replaced = CosmosTables.ReplaceCosmosItem(state, "shop", "products", "p1", "books", "{\"id\":\"p1\",\"v\":2}", item.Etag);
        Assert.Equal("etag-2", replaced.Etag);
        Assert.Throws<NotFoundException>(() =>
            CosmosTables.ReplaceCosmosItem(state, "shop", "products", "missing", "books", "{}", null));
    }

    [Fact]
    public void Cosmos_Delete_RemovesItem_Then404()
    {
        var state = FreshWithContainer();
        CosmosTables.CreateCosmosItem(state, "shop", "products", "p1", "books", "{}");
        CosmosTables.DeleteCosmosItem(state, "shop", "products", "p1", "books");
        Assert.Empty(CosmosTables.QueryCosmosItems(state, "shop", "products"));
        Assert.Throws<NotFoundException>(() => CosmosTables.GetCosmosItem(state, "shop", "products", "p1", "books"));
        Assert.Throws<NotFoundException>(() => CosmosTables.DeleteCosmosItem(state, "shop", "products", "p1", "books"));
    }

    [Fact]
    public void Cosmos_Query_All_AndEqualityFilters_StringNumberBool()
    {
        var state = FreshWithContainer();
        CosmosTables.CreateCosmosItem(state, "shop", "products", "p1", "books", "{\"id\":\"p1\",\"category\":\"books\",\"price\":12,\"inStock\":true}");
        CosmosTables.CreateCosmosItem(state, "shop", "products", "p2", "games", "{\"id\":\"p2\",\"category\":\"games\",\"price\":30,\"inStock\":false}");
        CosmosTables.CreateCosmosItem(state, "shop", "products", "p3", "books", "{\"id\":\"p3\",\"category\":\"books\",\"price\":12,\"inStock\":false}");

        Assert.Equal(3, CosmosTables.QueryCosmosItems(state, "shop", "products", null).Count);
        Assert.Equal(["p1", "p3"], CosmosTables.QueryCosmosItems(state, "shop", "products", "c.category='books'").Select(i => i.Id).ToList());
        Assert.Equal(["p1", "p3"], CosmosTables.QueryCosmosItems(state, "shop", "products", "SELECT * FROM c WHERE c.price = 12").Select(i => i.Id).ToList());
        Assert.Equal(["p1"], CosmosTables.QueryCosmosItems(state, "shop", "products", "c.inStock=true").Select(i => i.Id).ToList());
        Assert.Empty(CosmosTables.QueryCosmosItems(state, "shop", "products", "c.missing='x'"));
        Assert.Throws<LabException>(() => CosmosTables.QueryCosmosItems(state, "shop", "products", "c.category > 'books'"));
    }

    [Fact]
    public void Table_CreateUpsertGetDelete_AndListByPartitionKey()
    {
        var state = LabEngine.FreshState();
        var table = CosmosTables.CreateTable(state, "people");
        Assert.Equal("people", table.Name);
        var dupTable = Assert.Throws<ConflictException>(() => CosmosTables.CreateTable(state, "people"));
        Assert.Contains("409", dupTable.Message);

        var ada = CosmosTables.UpsertTableEntity(state, "people", "customers", "cust-1",
            new Dictionary<string, string> { ["name"] = "Ada", ["city"] = "London" });
        Assert.Equal("etag-1", ada.Etag);
        CosmosTables.UpsertTableEntity(state, "people", "customers", "cust-2",
            new Dictionary<string, string> { ["name"] = "Ben" });
        CosmosTables.UpsertTableEntity(state, "people", "suppliers", "sup-1",
            new Dictionary<string, string> { ["name"] = "Acme" });

        var fetched = CosmosTables.GetTableEntity(state, "people", "customers", "cust-1");
        Assert.Equal("Ada", fetched.Properties["name"]);
        Assert.Equal(2, CosmosTables.ListTableEntities(state, "people", "customers").Count);
        Assert.Equal(3, CosmosTables.ListTableEntities(state, "people").Count);
        Assert.Empty(CosmosTables.ListTableEntities(state, "people", "nope"));

        CosmosTables.DeleteTableEntity(state, "people", "customers", "cust-1");
        Assert.Throws<NotFoundException>(() => CosmosTables.GetTableEntity(state, "people", "customers", "cust-1"));
    }

    [Fact]
    public void Table_CreateEntityDup409_AndReplaceStaleEtag412()
    {
        var state = LabEngine.FreshState();
        CosmosTables.CreateTable(state, "people");
        var created = CosmosTables.CreateTableEntity(state, "people", "customers", "cust-1",
            new Dictionary<string, string> { ["name"] = "Ada" });
        Assert.Throws<ConflictException>(() => CosmosTables.CreateTableEntity(state, "people", "customers", "cust-1",
            new Dictionary<string, string> { ["name"] = "Ada again" }));

        var stale = Assert.Throws<PreconditionException>(() => CosmosTables.ReplaceTableEntity(state, "people", "customers", "cust-1",
            new Dictionary<string, string> { ["name"] = "Changed" }, "etag-999"));
        Assert.Contains("412", stale.Message);

        var replaced = CosmosTables.ReplaceTableEntity(state, "people", "customers", "cust-1",
            new Dictionary<string, string> { ["name"] = "Changed" }, created.Etag);
        Assert.Equal("etag-2", replaced.Etag);
        Assert.Equal("Changed", CosmosTables.GetTableEntity(state, "people", "customers", "cust-1").Properties["name"]);
    }

    [Fact]
    public void Checks_CosmosAndTable()
    {
        var state = FreshWithContainer();
        CosmosTables.CreateCosmosItem(state, "shop", "products", "p1", "books", "{\"id\":\"p1\",\"category\":\"books\"}");
        CosmosTables.CreateCosmosItem(state, "shop", "products", "p2", "books", "{\"id\":\"p2\",\"category\":\"books\"}");
        CosmosTables.CreateCosmosItem(state, "shop", "products", "p3", "games", "{\"id\":\"p3\",\"category\":\"games\"}");
        CosmosTables.CreateTable(state, "people");
        CosmosTables.UpsertTableEntity(state, "people", "customers", "cust-1",
            new Dictionary<string, string> { ["name"] = "Ada" });

        Assert.True(Eval(state, new CheckItem { Type = "cosmosDb", Name = "shop" }).Passed);
        Assert.False(Eval(state, new CheckItem { Type = "cosmosDb", Name = "nope" }).Passed);
        Assert.True(Eval(state, new CheckItem { Type = "cosmosContainer", Db = "shop", Name = "products" }).Passed);
        Assert.True(Eval(state, new CheckItem { Type = "cosmosItem", Db = "shop", Container = "products", Id = "p1", PartitionKey = "books" }).Passed);
        var wrongPk = Eval(state, new CheckItem { Type = "cosmosItem", Db = "shop", Container = "products", Id = "p1", PartitionKey = "games" });
        Assert.False(wrongPk.Passed);
        Assert.Contains("same id may exist under a different partition key", wrongPk.Detail);
        Assert.True(Eval(state, new CheckItem { Type = "cosmosItem", Db = "shop", Container = "products", Id = "missing", Exists = false }).Passed);
        Assert.True(Eval(state, new CheckItem { Type = "cosmosItem", Db = "shop", Container = "products", MinCount = 3 }).Passed);
        Assert.True(Eval(state, new CheckItem { Type = "cosmosItem", Db = "shop", Container = "products", PartitionKey = "books", MinCount = 2 }).Passed);
        Assert.False(Eval(state, new CheckItem { Type = "cosmosItem", Db = "shop", Container = "products", PartitionKey = "games", MinCount = 2 }).Passed);
        Assert.True(Eval(state, new CheckItem { Type = "cosmosItem", Db = "shop", Container = "products", Id = "p1", BodyIncludes = "books" }).Passed);
        Assert.False(Eval(state, new CheckItem { Type = "cosmosItem", Db = "shop", Container = "products", Id = "p1", BodyIncludes = "games" }).Passed);

        Assert.True(Eval(state, new CheckItem { Type = "table", Name = "people" }).Passed);
        Assert.True(Eval(state, new CheckItem { Type = "tableEntity", Table = "people", PartitionKey = "customers", RowKey = "cust-1" }).Passed);
        Assert.True(Eval(state, new CheckItem { Type = "tableEntity", Name = "people", PartitionKey = "customers", MinCount = 1 }).Passed);
        Assert.False(Eval(state, new CheckItem { Type = "tableEntity", Table = "people", PartitionKey = "customers", RowKey = "nope" }).Passed);
        Assert.True(Eval(state, new CheckItem { Type = "tableEntity", Table = "people", PartitionKey = "customers", RowKey = "nope", Exists = false }).Passed);
    }

    [Fact]
    public void SetupOps_SeedCosmosAndTables_AutoCreateParents_AndDtoDeepCopy()
    {
        var state = LabEngine.FreshState();
        LabEngine.ApplySetup(state,
        [
            new SetupOp { Op = "seedCosmosItem", Db = "shop", Container = "products", Id = "p1", PartitionKey = "books", Body = "{\"id\":\"p1\"}" },
            new SetupOp { Op = "seedCosmosItem", Db = "shop", Container = "products", Id = "p1", PartitionKey = "books", Body = "{\"id\":\"p1\",\"v\":2}" },
            new SetupOp { Op = "createCosmosDb", Name = "extra" },
            new SetupOp { Op = "createCosmosContainer", Db = "extra", Name = "orders", PartitionKeyPath = "/tenant" },
            new SetupOp { Op = "createTable", Name = "people" },
            new SetupOp { Op = "seedTableEntity", Table = "widgets", PartitionKey = "w", RowKey = "w1", Properties = new Dictionary<string, string> { ["name"] = "Widget" } },
        ]);

        var item = CosmosTables.GetCosmosItem(state, "shop", "products", "p1", "books");
        Assert.Contains("\"v\":2", item.Body); // seed upserts
        Assert.Equal("etag-2", item.Etag);
        Assert.Equal("/tenant", CosmosTables.FindCosmosContainer(state, "extra", "orders")!.PartitionKeyPath);
        Assert.Equal("Widget", CosmosTables.GetTableEntity(state, "widgets", "w", "w1").Properties["name"]);
        Assert.True(Eval(state, new CheckItem { Type = "cosmosItem", Db = "shop", Container = "products", Id = "p1", BodyIncludes = "v" }).Passed);

        var dto = LabEngine.CloneRedacted(state);
        Assert.Equal("cosmos-floci-lab", dto.Cosmos.Account);
        Assert.Single(dto.Cosmos.Databases[0].Containers[0].Items);
        dto.Cosmos.Databases[0].Containers[0].Items[0].Body = "mutated";
        dto.Tables[1].Entities[0].Properties["name"] = "Mutated";
        Assert.Contains("\"v\":2", CosmosTables.GetCosmosItem(state, "shop", "products", "p1", "books").Body);
        Assert.Equal("Widget", CosmosTables.GetTableEntity(state, "widgets", "w", "w1").Properties["name"]);
    }

    [Fact]
    public void Cli_CosmosCreateQueryFlow_OutputAndConflicts()
    {
        var state = LabEngine.FreshState();

        var (dbLines, e1) = CliRunner.Run(state, "floci cosmos db create shop");
        Assert.Equal(0, e1);
        Assert.Contains(dbLines, l => l.Contains("Created Cosmos database 'shop'"));
        Assert.Contains(dbLines, l => l.Contains("cosmos-floci-lab"));

        var (cLines, e2) = CliRunner.Run(state, "floci cosmos container create shop products --pk /category");
        Assert.Equal(0, e2);
        Assert.Contains(cLines, l => l.Contains("partitionKeyPath=/category"));

        var (iLines, e3) = CliRunner.Run(state, "floci cosmos item create shop products --id p1 --pk books --body '{\"id\":\"p1\",\"category\":\"books\",\"price\":12}'");
        Assert.Equal(0, e3);
        Assert.Contains(iLines, l => l.Contains("etag=etag-1"));
        Assert.Contains(iLines, l => l.Contains("\"category\":\"books\""));

        var (dupLines, e4) = CliRunner.Run(state, "floci cosmos item create shop products --id p1 --pk books --body '{\"id\":\"p1\"}'");
        Assert.Equal(1, e4);
        Assert.Contains(dupLines, l => l.Contains("409"));

        var (qLines, e5) = CliRunner.Run(state, "floci cosmos item query shop products --where \"c.category='books'\"");
        Assert.Equal(0, e5);
        Assert.Contains(qLines, l => l.Contains("1 item(s)"));
        Assert.Contains(qLines, l => l.Contains("p1"));

        var (uLines, e6) = CliRunner.Run(state, "floci cosmos item upsert shop products --id p1 --pk books --body '{\"id\":\"p1\",\"category\":\"books\",\"price\":15}' --if-match etag-999");
        Assert.Equal(1, e6);
        Assert.Contains(uLines, l => l.Contains("412"));

        var (rLines, e7) = CliRunner.Run(state, "floci cosmos item read shop products --id p1 --pk books");
        Assert.Equal(0, e7);
        Assert.Contains(rLines, l => l.Contains("etag=etag-1"));

        var (help, e8) = CliRunner.Run(state, "help");
        Assert.Equal(0, e8);
        Assert.Contains(help, l => l.Contains("floci cosmos item query"));
        Assert.Contains(help, l => l.Contains("floci table entity upsert"));
    }

    [Fact]
    public void Cli_TableFlow_PropsListAndEtag412()
    {
        var state = LabEngine.FreshState();

        var (_, e1) = CliRunner.Run(state, "floci table create people");
        Assert.Equal(0, e1);
        var (dupLines, eDup) = CliRunner.Run(state, "floci table create people");
        Assert.Equal(1, eDup);
        Assert.Contains(dupLines, l => l.Contains("409"));

        var (uLines, e2) = CliRunner.Run(state, "floci table entity upsert people --pk customers --rk cust-1 --props \"name=Ada=Byron,city=London\"");
        Assert.Equal(0, e2);
        Assert.Contains(uLines, l => l.Contains("etag=etag-1"));
        Assert.Equal("Ada=Byron", CosmosTables.GetTableEntity(state, "people", "customers", "cust-1").Properties["name"]);

        var (gLines, e3) = CliRunner.Run(state, "floci table entity get people --pk customers --rk cust-1");
        Assert.Equal(0, e3);
        Assert.Contains(gLines, l => l.Contains("city=London"));

        var (staleLines, e4) = CliRunner.Run(state, "floci table entity upsert people --pk customers --rk cust-1 --props \"name=Changed\" --if-match etag-999");
        Assert.Equal(1, e4);
        Assert.Contains(staleLines, l => l.Contains("412"));

        var (lLines, e5) = CliRunner.Run(state, "floci table entity list people --pk customers");
        Assert.Equal(0, e5);
        Assert.Contains(lLines, l => l.Contains("1 entit(y/ies) in partition 'customers'"));
        Assert.Contains(lLines, l => l.Contains("cust-1"));

        var (_, e6) = CliRunner.Run(state, "floci table entity delete people --pk customers --rk cust-1");
        Assert.Equal(0, e6);
        Assert.Empty(CosmosTables.ListTableEntities(state, "people"));
    }
}

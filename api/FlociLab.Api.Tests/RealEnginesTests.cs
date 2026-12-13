using System.Text.Json.Nodes;
using System.Xml.Linq;
using FlociLab.Api;
using Xunit;

namespace FlociLab.Api.Tests;

public class RealEnginesTests
{
    private static JsonObject Parse(string json) => JsonNode.Parse(json)!.AsObject();

    private static JsonObject Prop(JsonObject root, string name) => root[name]!.AsObject();

    /* ------------------------------------------------------------- splitter */

    [Fact]
    public void SplitCommand_QuotesAndBareTokens()
    {
        Assert.Equal(["SET", "k1", "hello world", "EX", "300"],
            RealEngines.SplitCommand("SET k1 \"hello world\" EX 300"));
        Assert.Equal(["HSET", "user:1", "name", "Ada Lovelace"],
            RealEngines.SplitCommand("HSET user:1 name 'Ada Lovelace'"));
        Assert.Equal(["PING"], RealEngines.SplitCommand("  PING  "));
        Assert.Empty(RealEngines.SplitCommand(""));
        Assert.Empty(RealEngines.SplitCommand("   "));
        Assert.Equal(["SET", "empty", ""], RealEngines.SplitCommand("SET empty \"\""));
    }

    /* ------------------------------------------------------------- ARM bodies */

    [Fact]
    public void BuildPostgresBody_SkuStorageAndAdmin()
    {
        var root = Parse(RealEngines.BuildPostgresBody("pgadmin", "Secret123!", "15"));
        Assert.Equal("eastus", root["location"]!.GetValue<string>());
        Assert.Equal("Standard_B1ms", Prop(root, "sku")["name"]!.GetValue<string>());
        Assert.Equal("Burstable", Prop(root, "sku")["tier"]!.GetValue<string>());
        var props = Prop(root, "properties");
        Assert.Equal("pgadmin", props["administratorLogin"]!.GetValue<string>());
        Assert.Equal("Secret123!", props["administratorLoginPassword"]!.GetValue<string>());
        Assert.Equal("15", props["version"]!.GetValue<string>());
        Assert.Equal(32, props["storage"]!.AsObject()["storageSizeGB"]!.GetValue<int>());
    }

    [Fact]
    public void BuildMysqlBody_SkuStorageAndAdmin()
    {
        var root = Parse(RealEngines.BuildMysqlBody("mysqladmin", "Secret123!", "8.0"));
        Assert.Equal("eastus", root["location"]!.GetValue<string>());
        Assert.Equal("Standard_B1ms", Prop(root, "sku")["name"]!.GetValue<string>());
        var props = Prop(root, "properties");
        Assert.Equal("mysqladmin", props["administratorLogin"]!.GetValue<string>());
        Assert.Equal("Secret123!", props["administratorLoginPassword"]!.GetValue<string>());
        Assert.Equal("8.0", props["version"]!.GetValue<string>());
        Assert.Equal(32, props["storage"]!.AsObject()["storageSizeGB"]!.GetValue<int>());
    }

    [Fact]
    public void BuildSqlServerBody_AdminOnly()
    {
        var root = Parse(RealEngines.BuildSqlServerBody("sqladmin", "Secret123!"));
        Assert.Equal("eastus", root["location"]!.GetValue<string>());
        var props = Prop(root, "properties");
        Assert.Equal("sqladmin", props["administratorLogin"]!.GetValue<string>());
        Assert.Equal("Secret123!", props["administratorLoginPassword"]!.GetValue<string>());
        Assert.Null(root["sku"]);
    }

    [Fact]
    public void BuildRedisBody_BasicSkuAndNonTlsPort()
    {
        var root = Parse(RealEngines.BuildRedisBody());
        Assert.Equal("eastus", root["location"]!.GetValue<string>());
        var sku = Prop(root, "sku");
        Assert.Equal("Basic", sku["name"]!.GetValue<string>());
        Assert.Equal("C", sku["family"]!.GetValue<string>());
        Assert.Equal(0, sku["capacity"]!.GetValue<int>());
        Assert.True(Prop(root, "properties")["enableNonTlsPort"]!.GetValue<bool>());
    }

    /* ------------------------------------------------------------- Atom XML */

    [Fact]
    public void AtomBuilders_ContainExpectedDescriptions()
    {
        var queue = XDocument.Parse(RealEngines.BuildAtomQueueXml());
        Assert.Contains(queue.Descendants(), e => e.Name.LocalName == "QueueDescription");
        Assert.Contains(queue.Descendants(),
            e => e.Name.LocalName == "LockDuration" && e.Value == "PT30S");
        Assert.Contains(queue.Descendants(),
            e => e.Name.LocalName == "MaxDeliveryCount" && e.Value == "10");

        var topic = XDocument.Parse(RealEngines.BuildAtomTopicXml());
        Assert.Contains(topic.Descendants(), e => e.Name.LocalName == "TopicDescription");
        Assert.Contains(topic.Descendants(),
            e => e.Name.LocalName == "DefaultMessageTimeToLive" && e.Value == "P14D");

        var sub = XDocument.Parse(RealEngines.BuildAtomSubscriptionXml());
        Assert.Contains(sub.Descendants(), e => e.Name.LocalName == "SubscriptionDescription");
        Assert.Contains(sub.Descendants(),
            e => e.Name.LocalName == "RequiresSession" && e.Value == "false");
    }

    [Fact]
    public void ParseAtomFeed_NamesAndCounts()
    {
        const string feed = """
            <?xml version="1.0" encoding="UTF-8"?>
            <feed xmlns="http://www.w3.org/2005/Atom">
              <entry>
                <title type="text">orders</title>
                <content type="application/xml">
                  <QueueDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect">
                    <MessageCount>3</MessageCount>
                    <CountDetails xmlns:sb="http://schemas.microsoft.com/netservices/2011/06/servicebus">
                      <sb:ActiveMessageCount>2</sb:ActiveMessageCount>
                      <sb:DeadLetterMessageCount>1</sb:DeadLetterMessageCount>
                    </CountDetails>
                  </QueueDescription>
                </content>
              </entry>
              <entry>
                <title type="text">events</title>
                <content type="application/xml">
                  <TopicDescription xmlns="http://schemas.microsoft.com/netservices/2010/10/servicebus/connect">
                  </TopicDescription>
                </content>
              </entry>
            </feed>
            """;
        var entities = RealEngines.ParseAtomFeed(feed);
        Assert.Equal(2, entities.Count);
        Assert.Equal("orders", entities[0].Name);
        Assert.Equal(3, entities[0].MessageCount);
        Assert.Equal(2, entities[0].ActiveMessageCount);
        Assert.Equal("events", entities[1].Name);
        Assert.Null(entities[1].MessageCount);
        Assert.Null(entities[1].ActiveMessageCount);

        Assert.Empty(RealEngines.ParseAtomFeed(""));
        Assert.Empty(RealEngines.ParseAtomFeed("<feed xmlns=\"http://www.w3.org/2005/Atom\"/>"));
    }

    /* ------------------------------------------------------------- misc helpers */

    [Fact]
    public void ParseProvisioningState_Variants()
    {
        Assert.Equal("Succeeded",
            RealEngines.ParseProvisioningState("{\"properties\":{\"provisioningState\":\"Succeeded\"}}"));
        Assert.Equal("Succeeded",
            RealEngines.ParseProvisioningState("{\"properties\":{\"state\":\"Ready\",\"provisioningState\":\"Succeeded\"}}"));
        Assert.Equal("Ready",
            RealEngines.ParseProvisioningState("{\"properties\":{\"state\":\"Ready\"}}"));
        Assert.Equal("Failed",
            RealEngines.ParseProvisioningState("{\"properties\":{\"provisioningState\":\"Failed\"}}"));
        Assert.Null(RealEngines.ParseProvisioningState("{\"name\":\"x\"}"));
        Assert.Null(RealEngines.ParseProvisioningState(""));
        Assert.Null(RealEngines.ParseProvisioningState(null));
        Assert.Null(RealEngines.ParseProvisioningState("not json"));
    }

    [Fact]
    public void BuildEhEntitiesCsv_JoinsNameAndPartitions()
    {
        var hubs = new Dictionary<string, int> { ["eh1"] = 4, ["eh2"] = 2 };
        Assert.Equal("eh1:4,eh2:2", RealEngines.BuildEhEntitiesCsv(hubs));
        Assert.Equal("", RealEngines.BuildEhEntitiesCsv(new Dictionary<string, int>()));
    }
}

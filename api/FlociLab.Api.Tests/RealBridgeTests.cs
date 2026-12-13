using FlociLab.Api;
using Xunit;

namespace FlociLab.Api.Tests;

public class RealBridgeTests
{
    /* Exact shape emitted by `floci az env -o text` (probed live). */
    private const string FlociEnvText =
        "export AZURE_STORAGE_CONNECTION_STRING='DefaultEndpointsProtocol=http;AccountName=devstoreaccount1;" +
        "AccountKey=Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMh0==;" +
        "BlobEndpoint=http://localhost.floci.io:4577/devstoreaccount1;" +
        "QueueEndpoint=http://localhost.floci.io:4577/devstoreaccount1-queue;" +
        "TableEndpoint=http://localhost.floci.io:4577/devstoreaccount1-table;'\n\n" +
        "# Run: eval \"$(floci az env)\"\n";

    [Fact]
    public void ParseEnvExports_ReadsFlociEnvLine()
    {
        var env = RealBridge.ParseEnvExports(FlociEnvText);
        Assert.True(env.TryGetValue("AZURE_STORAGE_CONNECTION_STRING", out var cs));
        /* Real floci key ends GMh0== (differs from the documented fallback). */
        Assert.Contains("AccountKey=Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMh0==", cs);
        Assert.Contains("BlobEndpoint=http://localhost.floci.io:4577/devstoreaccount1", cs);
    }

    [Theory]
    [InlineData("export FOO=bar", "FOO", "bar")]
    [InlineData("export FOO=\"a b=c\"", "FOO", "a b=c")]
    [InlineData("FOO='x;y'", "FOO", "x;y")]
    [InlineData("  export FOO=  spaced  ", "FOO", "spaced")]
    public void ParseEnvExports_HandlesQuotingVariants(string line, string key, string expected)
    {
        var env = RealBridge.ParseEnvExports(line);
        Assert.Equal(expected, env[key]);
    }

    [Fact]
    public void ParseEnvExports_IgnoresCommentsAndBlanks()
    {
        var env = RealBridge.ParseEnvExports("# comment\n\nnot-an-assignment\n=broken\n");
        Assert.Empty(env);
    }

    [Fact]
    public void ParseConnectionString_PreservesBase64Padding()
    {
        var env = RealBridge.ParseEnvExports(FlociEnvText);
        var cs = RealBridge.ParseConnectionString(env["AZURE_STORAGE_CONNECTION_STRING"]);
        Assert.Equal("devstoreaccount1", cs["AccountName"]);
        Assert.EndsWith("GMh0==", cs["AccountKey"]);
        Assert.Equal("http://localhost.floci.io:4577/devstoreaccount1-table", cs["TableEndpoint"]);
    }

    [Fact]
    public void ParseConnectionString_EmptyIsEmpty()
    {
        Assert.Empty(RealBridge.ParseConnectionString(""));
        Assert.Empty(RealBridge.ParseConnectionString("  ; ; "));
    }

    [Fact]
    public void DefaultStorageConnectionString_UsesFallbackKeyAndEndpoints()
    {
        var cs = RealBridge.DefaultStorageConnectionString("devstoreaccount1");
        var parsed = RealBridge.ParseConnectionString(cs);
        Assert.Equal(RealBridge.FallbackStorageKey, parsed["AccountKey"]);
        Assert.EndsWith("GMGw==", parsed["AccountKey"]);
        Assert.Equal("http://localhost.floci.io:4577/devstoreaccount1", parsed["BlobEndpoint"]);
    }

    /* Known vectors computed independently (python hmac-sha256 over
       "verb\ntype\nlink\ndate\n\n" lowercased, base64 key decoded). */
    [Theory]
    [InlineData("GET", "dbs", "dbs", "Mon, 13 Dec 2026 00:00:00 GMT",
        "type=master&ver=1.0&sig=NNI9cyemWcSQnXw2yiMe5GwNETa/wHbQclUzBqVR9jY=")]
    [InlineData("POST", "dbs", "dbs", "Mon, 13 Dec 2026 00:00:00 GMT",
        "type=master&ver=1.0&sig=oIQcMWk0Ug72xe6BMNy3cHPK8+692owANTIKBp7JpSU=")]
    [InlineData("GET", "docs", "dbs/testdb/colls/testcoll", "Wed, 01 Jan 2025 12:00:00 GMT",
        "type=master&ver=1.0&sig=5uwkGDcYoYstJQhPRPq0Q6gYq2V5tFmsaQz/5av8o9g=")]
    public void CosmosAuthorizationHeader_KnownVectors(
        string verb, string type, string link, string date, string expected)
    {
        Assert.Equal(expected,
            RealBridge.CosmosAuthorizationHeader(verb, type, link, date, RealBridge.CosmosMasterKey));
    }

    [Fact]
    public void ParseJsonVersionField_ReadsFlociStatusAndHealth()
    {
        Assert.Equal("0.18.0", RealBridge.ParseJsonVersionField(
            "{\"container\":\"floci-az\",\"version\":\"0.18.0\",\"reachable\":true}"));
        Assert.Equal("0.18.0", RealBridge.ParseJsonVersionField(
            "{\"status\":\"UP\",\"version\":\"0.18.0\"}"));
        Assert.Null(RealBridge.ParseJsonVersionField("not json"));
        Assert.Null(RealBridge.ParseJsonVersionField("{\"version\":3}"));
        Assert.Null(RealBridge.ParseJsonVersionField("{}"));
    }

    [Fact]
    public void ResolveDefaultFunctionProjectDir_FromBinDir()
    {
        var resolved = RealBridge.ResolveDefaultFunctionProjectDir(
            "/Users/someone/dev/test-lab/floci-lab/api/FlociLab.Api/bin/Debug/net11.0/");
        Assert.Equal("/Users/someone/dev/test-lab/MyFunctionApp", resolved);
    }

    [Fact]
    public void EscapeODataStringLiteral_DoublesSingleQuotes()
    {
        Assert.Equal("o''brien", RealBridge.EscapeODataStringLiteral("o'brien"));
        Assert.Equal("plain", RealBridge.EscapeODataStringLiteral("plain"));
    }

    [Fact]
    public void FindOnPath_FindsDotnetAndRejectsMissing()
    {
        Assert.NotNull(RealBridge.FindOnPath("dotnet"));
        Assert.True(RealBridge.IsOnPath("dotnet"));
        Assert.Null(RealBridge.FindOnPath("floci-lab-no-such-executable-xyz"));
        Assert.False(RealBridge.IsOnPath("floci-lab-no-such-executable-xyz"));
    }
}

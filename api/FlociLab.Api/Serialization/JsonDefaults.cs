using System.Text.Json;

namespace FlociLab.Api.Serialization;

/// <summary>Shared serializer settings so HTTP bodies and internal clones agree.</summary>
public static class JsonDefaults
{
    public static readonly JsonSerializerOptions Options = new(JsonSerializerDefaults.Web)
    {
        PropertyNameCaseInsensitive = true,
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        // Dictionary keys (app settings, variables) are case sensitive and must keep their casing.
        DictionaryKeyPolicy = null,
        WriteIndented = false
    };
}

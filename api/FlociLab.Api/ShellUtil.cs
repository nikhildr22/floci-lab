namespace FlociLab.Api;

/// <summary>Small shell-ish helpers shared by the pipeline runner and the CLI.</summary>
public static class ShellUtil
{
    /// <summary>Splits a command line respecting single/double quotes. Quotes are stripped.</summary>
    public static List<string> Tokenize(string input)
    {
        var tokens = new List<string>();
        if (string.IsNullOrWhiteSpace(input)) return tokens;

        var current = new System.Text.StringBuilder();
        char? quote = null;
        var hasToken = false;

        for (var i = 0; i < input.Length; i++)
        {
            var c = input[i];
            if (quote is char q)
            {
                if (c == q) quote = null;
                else current.Append(c);
                continue;
            }
            if (c is '"' or '\'')
            {
                quote = c;
                hasToken = true;
                continue;
            }
            if (char.IsWhiteSpace(c))
            {
                if (hasToken || current.Length > 0)
                {
                    tokens.Add(current.ToString());
                    current.Clear();
                    hasToken = false;
                }
                continue;
            }
            current.Append(c);
            hasToken = true;
        }
        if (hasToken || current.Length > 0) tokens.Add(current.ToString());
        return tokens;
    }

    /// <summary>Finds the value following a flag, e.g. --name hello-lab. Supports --flag=value.</summary>
    public static string? Flag(IReadOnlyList<string> tokens, string name)
    {
        for (var i = 0; i < tokens.Count; i++)
        {
            var t = tokens[i];
            if (t.Equals(name, StringComparison.OrdinalIgnoreCase) && i + 1 < tokens.Count)
                return tokens[i + 1];
            if (t.StartsWith(name + "=", StringComparison.OrdinalIgnoreCase))
                return t[(name.Length + 1)..];
        }
        return null;
    }

    /// <summary>Returns the first token that looks like an http(s) URL.</summary>
    public static string? Url(IReadOnlyList<string> tokens) =>
        tokens.FirstOrDefault(t => t.StartsWith("http://", StringComparison.OrdinalIgnoreCase) ||
                                   t.StartsWith("https://", StringComparison.OrdinalIgnoreCase));

    /// <summary>Splits a settings argument like "K=V K2=V2" (quotes already handled by Tokenize).</summary>
    public static Dictionary<string, string> ParseSettings(string value)
    {
        var result = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var token in Tokenize(value))
        {
            var idx = token.IndexOf('=');
            if (idx > 0)
                result[token[..idx]] = token[(idx + 1)..];
        }
        return result;
    }

    /// <summary>
    /// Expands $(name) variables. Unknown names expand to an empty string.
    /// Repeated passes handle variables referencing other variables.
    /// </summary>
    public static string Expand(string input, IReadOnlyDictionary<string, string> variables)
    {
        var result = input;
        for (var pass = 0; pass < 5; pass++)
        {
            var changed = false;
            result = System.Text.RegularExpressions.Regex.Replace(result, @"\$\(([^)]+)\)", match =>
            {
                var name = match.Groups[1].Value.Trim();
                if (variables.TryGetValue(name, out var value))
                {
                    changed = true;
                    return value;
                }
                changed = true;
                return "";
            });
            if (!changed) break;
        }
        return result;
    }

    /// <summary>Parses a Floci function endpoint into (app, function, name, slot).</summary>
    public static bool TryParseFunctionUrl(string url, out string app, out string function,
        out string? name, out string? slot)
    {
        app = "";
        function = "";
        name = null;
        slot = null;
        try
        {
            var uri = new Uri(url);
            var segments = uri.AbsolutePath.Split('/', StringSplitOptions.RemoveEmptyEntries);
            var apiIndex = Array.FindIndex(segments, s => string.Equals(s, "api", StringComparison.OrdinalIgnoreCase));
            if (apiIndex < 0 || apiIndex + 2 >= segments.Length) return false;
            app = Uri.UnescapeDataString(segments[apiIndex + 1]);
            function = Uri.UnescapeDataString(segments[apiIndex + 2]);
            var query = Microsoft.AspNetCore.WebUtilities.QueryHelpers.ParseQuery(uri.Query);
            name = query.TryGetValue("name", out var n) ? n.ToString() : null;
            slot = query.TryGetValue("slot", out var s) ? s.ToString() : null;
            return true;
        }
        catch
        {
            return false;
        }
    }
}

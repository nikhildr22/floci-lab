using System.Globalization;
using System.Text;

namespace FlociLab.Api;

/// <summary>
/// Simulated Azure data-plane services (SPEC §7): Blob storage, Service Bus,
/// Event Hubs and Key Vault. Static methods take the live <see cref="LabState"/>
/// exactly like <see cref="LabEngine"/>; callers must hold the engine gate.
/// Resource-name lookups are case-insensitive for teaching friendliness, except
/// where the spec calls out case-sensitivity (vault-reference setting values
/// and Key Vault principal matching are handled by their callers).
/// </summary>
public static class DataServices
{
    /// <summary>Abandoned messages dead-letter once deliveryCount reaches this.</summary>
    public const int DeadLetterThreshold = 3;

    /// <summary>
    /// Peek-lock duration (seconds), mirroring the real Service Bus default.
    /// Expiry is lazy: expired locks are released on the next SB read path
    /// (receive, complete/abandon lookup, state DTO). Expiry only unlocks —
    /// it never changes deliveryCount and never dead-letters; dead-lettering
    /// stays abandon-driven per SPEC §7.2.
    /// </summary>
    public const int DefaultLockDurationSeconds = 30;

    private static readonly TimeSpan LockDuration = TimeSpan.FromSeconds(DefaultLockDurationSeconds);

    /// <summary>Default Event Hub partition count (teaching default).</summary>
    public const int DefaultEventHubPartitions = 2;

    /* ------------------------------------------------------------------ blob */

    public static BlobContainer? FindContainer(LabState state, string? name) =>
        string.IsNullOrWhiteSpace(name)
            ? null
            : state.Containers.FirstOrDefault(c => string.Equals(c.Name, name.Trim(), StringComparison.OrdinalIgnoreCase));

    public static BlobContainer FindContainerOrThrow(LabState state, string? name)
    {
        var containerName = (name ?? "").Trim();
        return FindContainer(state, containerName)
            ?? throw new NotFoundException($"Container '{containerName}' was not found. Create it first: floci storage container create {containerName}.");
    }

    public static BlobContainer CreateContainer(LabState state, string? name, string? publicAccess = null)
    {
        name = (name ?? "").Trim();
        if (string.IsNullOrWhiteSpace(name))
            throw new LabException("Container name is required (e.g. floci storage container create data).");
        if (FindContainer(state, name) is not null)
            throw new LabException($"Container '{name}' already exists.");
        var access = NormalizePublicAccess(publicAccess);
        var container = new BlobContainer { Name = name, PublicAccess = access, Blobs = [] };
        state.Containers.Add(container);
        state.Version++;
        LabEngine.Log(state, "success", $"Created blob container '{name}' (publicAccess={access}).");
        return container;
    }

    public static string NormalizePublicAccess(string? publicAccess)
    {
        if (string.IsNullOrWhiteSpace(publicAccess)) return "off";
        var value = publicAccess.Trim().ToLowerInvariant();
        return value switch
        {
            "off" or "blob" or "container" => value,
            _ => throw new LabException($"Invalid publicAccess '{publicAccess}'. Use off, blob, or container."),
        };
    }

    /// <summary>Uploads (or overwrites) a blob. The container must already exist.</summary>
    public static BlobItem UploadBlob(LabState state, string? containerName, string? name, string? content, string? contentType = null)
    {
        var container = FindContainerOrThrow(state, containerName);
        name = (name ?? "").Trim();
        if (string.IsNullOrWhiteSpace(name))
            throw new LabException("Blob name is required (e.g. floci storage blob upload data hello.txt \"hi\").");
        content ??= "";
        var type = string.IsNullOrWhiteSpace(contentType) ? "text/plain" : contentType.Trim();
        var existing = container.Blobs.FirstOrDefault(b => string.Equals(b.Name, name, StringComparison.OrdinalIgnoreCase));
        var now = LabEngine.Now();
        if (existing is null)
        {
            existing = new BlobItem { Name = name };
            container.Blobs.Add(existing);
        }
        existing.Content = content;
        existing.Size = Encoding.UTF8.GetByteCount(content);
        existing.ContentType = type;
        existing.LastModified = now;
        state.Version++;
        LabEngine.Log(state, "success", $"Uploaded blob '{name}' to container '{container.Name}' ({existing.Size} bytes).");
        return existing;
    }

    public static List<BlobItem> ListBlobs(LabState state, string? containerName) =>
        FindContainerOrThrow(state, containerName).Blobs;

    public static BlobItem GetBlob(LabState state, string? containerName, string? blobName)
    {
        var container = FindContainerOrThrow(state, containerName);
        var name = (blobName ?? "").Trim();
        return container.Blobs.FirstOrDefault(b => string.Equals(b.Name, name, StringComparison.OrdinalIgnoreCase))
            ?? throw new NotFoundException($"Blob '{name}' was not found in container '{container.Name}'.");
    }

    public static BlobItem? FindBlob(LabState state, string? containerName, string? blobName)
    {
        var container = FindContainer(state, containerName);
        var name = (blobName ?? "").Trim();
        return container?.Blobs.FirstOrDefault(b => string.Equals(b.Name, name, StringComparison.OrdinalIgnoreCase));
    }

    public static void DeleteBlob(LabState state, string? containerName, string? blobName)
    {
        var container = FindContainerOrThrow(state, containerName);
        var name = (blobName ?? "").Trim();
        var blob = container.Blobs.FirstOrDefault(b => string.Equals(b.Name, name, StringComparison.OrdinalIgnoreCase))
            ?? throw new NotFoundException($"Blob '{name}' was not found in container '{container.Name}'.");
        container.Blobs.Remove(blob);
        state.Version++;
        LabEngine.Log(state, "info", $"Deleted blob '{blob.Name}' from container '{container.Name}'.");
    }

    /* ------------------------------------------------------------ service bus */

    public static SbQueue? FindQueue(LabState state, string? name) =>
        string.IsNullOrWhiteSpace(name)
            ? null
            : state.ServiceBus.Queues.FirstOrDefault(q => string.Equals(q.Name, name.Trim(), StringComparison.OrdinalIgnoreCase));

    public static SbQueue FindQueueOrThrow(LabState state, string? name)
    {
        var queueName = (name ?? "").Trim();
        return FindQueue(state, queueName)
            ?? throw new NotFoundException($"Queue '{queueName}' was not found in namespace '{state.ServiceBus.Namespace}'. Create it: floci sb queue create {queueName}.");
    }

    public static SbTopic? FindTopic(LabState state, string? name) =>
        string.IsNullOrWhiteSpace(name)
            ? null
            : state.ServiceBus.Topics.FirstOrDefault(t => string.Equals(t.Name, name.Trim(), StringComparison.OrdinalIgnoreCase));

    public static SbTopic FindTopicOrThrow(LabState state, string? name)
    {
        var topicName = (name ?? "").Trim();
        return FindTopic(state, topicName)
            ?? throw new NotFoundException($"Topic '{topicName}' was not found in namespace '{state.ServiceBus.Namespace}'. Create it: floci sb topic create {topicName}.");
    }

    public static SbSubscription FindSubscriptionOrThrow(SbTopic topic, string? subscriptionName)
    {
        var name = (subscriptionName ?? "").Trim();
        return topic.Subscriptions.FirstOrDefault(s => string.Equals(s.Name, name, StringComparison.OrdinalIgnoreCase))
            ?? throw new NotFoundException($"Subscription '{name}' was not found on topic '{topic.Name}'. Subscriptions: {(topic.Subscriptions.Count == 0 ? "(none)" : string.Join(", ", topic.Subscriptions.Select(s => s.Name)))}.");
    }

    public static SbQueue CreateQueue(LabState state, string? name)
    {
        name = (name ?? "").Trim();
        if (string.IsNullOrWhiteSpace(name))
            throw new LabException("Queue name is required (e.g. floci sb queue create jobs).");
        if (FindQueue(state, name) is not null)
            throw new LabException($"Queue '{name}' already exists.");
        var queue = new SbQueue { Name = name };
        state.ServiceBus.Queues.Add(queue);
        state.Version++;
        LabEngine.Log(state, "success", $"Created Service Bus queue '{name}' in '{state.ServiceBus.Namespace}'.");
        return queue;
    }

    /// <summary>
    /// Creates a topic. When no subscriptions are given (null or empty) the lab
    /// creates a single "$Default" subscription for teaching convenience — real
    /// Azure topics start with no subscriptions.
    /// </summary>
    public static SbTopic CreateTopic(LabState state, string? name, IReadOnlyList<string>? subscriptions = null)
    {
        name = (name ?? "").Trim();
        if (string.IsNullOrWhiteSpace(name))
            throw new LabException("Topic name is required (e.g. floci sb topic create orders).");
        if (FindTopic(state, name) is not null)
            throw new LabException($"Topic '{name}' already exists.");
        var subs = new List<string>();
        if (subscriptions is { Count: > 0 })
        {
            foreach (var s in subscriptions)
            {
                var trimmed = (s ?? "").Trim();
                if (trimmed.Length > 0 && !subs.Contains(trimmed, StringComparer.OrdinalIgnoreCase))
                    subs.Add(trimmed);
            }
        }
        if (subs.Count == 0) subs.Add("$Default");
        var topic = new SbTopic
        {
            Name = name,
            Subscriptions = subs.Select(s => new SbSubscription { Name = s }).ToList(),
        };
        state.ServiceBus.Topics.Add(topic);
        state.Version++;
        LabEngine.Log(state, "success", $"Created Service Bus topic '{name}' (subscriptions: {string.Join(", ", subs)}).");
        return topic;
    }

    private static SbMessage NewMessage(LabState state, string? body) => new()
    {
        Id = $"msg-{state.NextMessageId++}",
        Body = body ?? "",
        EnqueuedAt = LabEngine.Now(),
        DeliveryCount = 0,
        LockedBy = null,
        LockToken = null,
        LockedUntilUtc = null,
    };

    public static SbMessage SendToQueue(LabState state, string? queueName, string? body)
    {
        var queue = FindQueueOrThrow(state, queueName);
        var message = NewMessage(state, body);
        queue.Messages.Add(message);
        state.Version++;
        LabEngine.Log(state, "success", $"Sent {message.Id} to queue '{queue.Name}'.");
        return message;
    }

    /// <summary>Fans out one copy of the message to every subscription on the topic.</summary>
    public static List<SbMessage> SendToTopic(LabState state, string? topicName, string? body)
    {
        var topic = FindTopicOrThrow(state, topicName);
        var copies = new List<SbMessage>();
        foreach (var subscription in topic.Subscriptions)
        {
            var copy = NewMessage(state, body);
            subscription.Messages.Add(copy);
            copies.Add(copy);
        }
        state.Version++;
        LabEngine.Log(state, "success", $"Sent to topic '{topic.Name}' ({copies.Count} subscription copies).");
        return copies;
    }

    /// <summary>Seeds a single subscription (used by the seedSbMessage setup op).</summary>
    public static SbMessage SendToSubscription(LabState state, string? topicName, string? subscriptionName, string? body)
    {
        var topic = FindTopicOrThrow(state, topicName);
        var subscription = FindSubscriptionOrThrow(topic, subscriptionName);
        var message = NewMessage(state, body);
        subscription.Messages.Add(message);
        state.Version++;
        LabEngine.Log(state, "success", $"Sent {message.Id} to topic '{topic.Name}' subscription '{subscription.Name}'.");
        return message;
    }

    /// <summary>
    /// Releases every lock whose LockedUntilUtc has passed in one message list.
    /// Expiry only unlocks (token/lockedBy/lockedUntilUtc cleared): deliveryCount
    /// is unchanged (it already counted this delivery at receive time) and the
    /// message is NOT dead-lettered — that remains the abandon rule (SPEC §7.2).
    /// Returns how many locks expired; expired tokens are collected when asked.
    /// </summary>
    private static int UnlockExpiredInList(
        LabState state, List<SbMessage> messages, string targetDescription, DateTime nowUtc, List<string>? expiredTokens = null)
    {
        var unlocked = 0;
        foreach (var message in messages)
        {
            if (message.LockToken is null) continue;
            if (string.IsNullOrWhiteSpace(message.LockedUntilUtc)) continue;
            if (!DateTime.TryParse(message.LockedUntilUtc, CultureInfo.InvariantCulture,
                    DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out var until))
                continue;
            if (until > nowUtc) continue;
            expiredTokens?.Add(message.LockToken);
            message.LockToken = null;
            message.LockedBy = null;
            message.LockedUntilUtc = null;
            unlocked++;
            LabEngine.Log(state, "info",
                $"Lock expired on {targetDescription} for {message.Id}; it is available again (deliveryCount={message.DeliveryCount}).");
        }
        if (unlocked > 0) state.Version++;
        return unlocked;
    }

    /// <summary>
    /// Unlocks expired locks on every queue and subscription. Called lazily on
    /// SB read paths (receive, settle lookup, state DTO, queue triggers) rather
    /// than by a background timer, so the sim needs no clock thread.
    /// </summary>
    public static int UnlockExpiredLocks(LabState state, DateTime? nowUtc = null)
    {
        var now = nowUtc ?? DateTime.UtcNow;
        var unlocked = 0;
        foreach (var queue in state.ServiceBus.Queues)
            unlocked += UnlockExpiredInList(state, queue.Messages, $"queue '{queue.Name}'", now);
        foreach (var topic in state.ServiceBus.Topics)
            foreach (var subscription in topic.Subscriptions)
                unlocked += UnlockExpiredInList(state, subscription.Messages, $"topic '{topic.Name}' subscription '{subscription.Name}'", now);
        return unlocked;
    }

    /// <summary>
    /// Locks the oldest unlocked messages (FIFO), first releasing any expired
    /// locks in the list. Each received message gets a fresh lockToken,
    /// lockedUntilUtc = now + 30s, lockedBy="you", and deliveryCount++.
    /// </summary>
    private static List<SbMessage> ReceiveFrom(LabState state, List<SbMessage> messages, int max, string targetDescription, TimeSpan? lockDuration = null)
    {
        UnlockExpiredInList(state, messages, targetDescription, DateTime.UtcNow);
        var duration = lockDuration ?? LockDuration;
        var received = new List<SbMessage>();
        foreach (var message in messages)
        {
            if (received.Count >= max) break;
            if (message.LockToken is not null) continue;
            message.LockToken = $"lock-{state.NextLockId++}";
            message.LockedBy = "you";
            message.LockedUntilUtc = DateTime.UtcNow.Add(duration).ToString("o");
            message.DeliveryCount++;
            received.Add(message);
        }
        if (received.Count > 0) state.Version++;
        return received;
    }

    public static List<SbMessage> ReceiveFromQueue(LabState state, string? queueName, int max = 1)
    {
        var queue = FindQueueOrThrow(state, queueName);
        return ReceiveFrom(state, queue.Messages, Math.Max(0, max), $"queue '{queue.Name}'");
    }

    public static List<SbMessage> ReceiveFromSubscription(LabState state, string? topicName, string? subscriptionName, int max = 1)
    {
        var topic = FindTopicOrThrow(state, topicName);
        var subscription = FindSubscriptionOrThrow(topic, subscriptionName);
        return ReceiveFrom(state, subscription.Messages, Math.Max(0, max), $"topic '{topic.Name}' subscription '{subscription.Name}'");
    }

    /// <summary>Resolves a CLI target: a queue name, or "topic/subscription".</summary>
    public static List<SbMessage> ReceiveTarget(LabState state, string? target, int max = 1)
    {
        var (topicName, subscriptionName) = SplitTarget(target, out var queueName);
        if (topicName is not null)
            return ReceiveFromSubscription(state, topicName, subscriptionName, max);
        if (FindQueue(state, queueName) is not null)
            return ReceiveFromQueue(state, queueName, max);
        if (FindTopic(state, queueName) is { } topic)
            throw new LabException($"'{queueName}' is a topic. Receive from a subscription: floci sb receive {(topic.Subscriptions.Count > 0 ? $"{topic.Name}/{topic.Subscriptions[0].Name}" : $"{topic.Name}/$Default")}.");
        throw new NotFoundException($"Queue or topic '{queueName}' was not found. Create it: floci sb queue create {queueName} (or floci sb topic create).");
    }

    private static (string? Topic, string? Subscription) SplitTarget(string? target, out string queueName)
    {
        var value = (target ?? "").Trim();
        var idx = value.IndexOf('/');
        if (idx > 0 && idx < value.Length - 1)
        {
            queueName = "";
            return (value[..idx].Trim(), value[(idx + 1)..].Trim());
        }
        queueName = value;
        return (null, null);
    }

    private static SbMessage FindLocked(LabState state, List<SbMessage> messages, string? lockToken, string targetDescription)
    {
        var token = (lockToken ?? "").Trim();
        if (string.IsNullOrWhiteSpace(token))
            throw new LabException("lockToken is required. Receive a message first to get its lockToken.");
        /* Expire first so a timed-out token gets an "expired" explanation instead
           of a generic not-found, and so settle never acts on a dead lock. */
        var expiredTokens = new List<string>();
        UnlockExpiredInList(state, messages, targetDescription, DateTime.UtcNow, expiredTokens);
        var found = messages.FirstOrDefault(m => string.Equals(m.LockToken, token, StringComparison.Ordinal));
        if (found is not null) return found;
        if (expiredTokens.Contains(token, StringComparer.Ordinal))
            throw new NotFoundException($"Lock token '{token}' on {targetDescription} has expired (locks last {DefaultLockDurationSeconds}s). The message is available again — receive it to get a fresh lock token.");
        throw new NotFoundException($"No locked message with lockToken '{token}' on {targetDescription}. The token may already have been completed/abandoned/expired, or belongs to another queue, topic or subscription. Receive again to see current lock tokens.");
    }

    public static SbMessage CompleteInQueue(LabState state, string? queueName, string? lockToken) =>
        CompleteMessage(state, FindQueueOrThrow(state, queueName).Messages, lockToken, $"queue '{queueName}'");

    public static SbMessage CompleteInSubscription(LabState state, string? topicName, string? subscriptionName, string? lockToken)
    {
        var topic = FindTopicOrThrow(state, topicName);
        var subscription = FindSubscriptionOrThrow(topic, subscriptionName);
        return CompleteMessage(state, subscription.Messages, lockToken, $"topic '{topic.Name}' subscription '{subscription.Name}'");
    }

    private static SbMessage CompleteMessage(LabState state, List<SbMessage> messages, string? lockToken, string targetDescription)
    {
        var message = FindLocked(state, messages, lockToken, targetDescription);
        message.LockToken = null;
        message.LockedBy = null;
        message.LockedUntilUtc = null;
        messages.Remove(message);
        state.Version++;
        LabEngine.Log(state, "success", $"Completed {message.Id} on {targetDescription}.");
        return message;
    }

    public static SbMessage CompleteTarget(LabState state, string? target, string? lockToken)
    {
        var (topicName, subscriptionName) = SplitTarget(target, out var queueName);
        return topicName is not null
            ? CompleteInSubscription(state, topicName, subscriptionName, lockToken)
            : CompleteInQueue(state, queueName, lockToken);
    }

    /* ------------------------------------------------- explorer operations */

    /// <summary>Purge = receive+complete everything active (the sim clears locks too).</summary>
    public static int PurgeQueue(LabState state, string? queueName)
    {
        var queue = FindQueueOrThrow(state, queueName);
        var count = queue.Messages.Count;
        queue.Messages.Clear();
        if (count > 0) { state.Version++; LabEngine.Log(state, "warn", $"Purged {count} message(s) from queue '{queue.Name}'."); }
        return count;
    }

    public static int PurgeSubscription(LabState state, string? topicName, string? subscriptionName)
    {
        var topic = FindTopicOrThrow(state, topicName);
        var subscription = FindSubscriptionOrThrow(topic, subscriptionName);
        var count = subscription.Messages.Count;
        subscription.Messages.Clear();
        if (count > 0) { state.Version++; LabEngine.Log(state, "warn", $"Purged {count} message(s) from '{topic.Name}/{subscription.Name}'."); }
        return count;
    }

    public static SbMessage ResendDeadLetterFromQueue(LabState state, string? queueName, string? messageId)
    {
        var queue = FindQueueOrThrow(state, queueName);
        return ResendDeadLetter(state, queue.Messages, queue.DeadLetters, messageId, $"queue '{queue.Name}'");
    }

    public static SbMessage ResendDeadLetterFromSubscription(LabState state, string? topicName, string? subscriptionName, string? messageId)
    {
        var topic = FindTopicOrThrow(state, topicName);
        var subscription = FindSubscriptionOrThrow(topic, subscriptionName);
        return ResendDeadLetter(state, subscription.Messages, subscription.DeadLetters, messageId, $"topic '{topic.Name}' subscription '{subscription.Name}'");
    }

    private static SbMessage ResendDeadLetter(LabState state, List<SbMessage> messages, List<SbMessage> deadLetters, string? messageId, string targetDescription)
    {
        var id = (messageId ?? "").Trim();
        var message = deadLetters.FirstOrDefault(m => string.Equals(m.Id, id, StringComparison.OrdinalIgnoreCase))
            ?? throw new NotFoundException($"Dead-letter message '{id}' not found on {targetDescription}.");
        deadLetters.Remove(message);
        message.DeliveryCount = 0;
        message.LockToken = null;
        message.LockedBy = null;
        message.LockedUntilUtc = null;
        message.DeadLetterReason = null;
        messages.Add(message);
        state.Version++;
        LabEngine.Log(state, "success", $"Resent dead-letter {message.Id} to {targetDescription}.");
        return message;
    }

    public static void DeleteQueue(LabState state, string? name)
    {
        var queue = FindQueueOrThrow(state, name);
        state.ServiceBus.Queues.Remove(queue);
        state.Version++;
        LabEngine.Log(state, "warn", $"Deleted queue '{queue.Name}' ({queue.Messages.Count} active, {queue.DeadLetters.Count} dead-lettered discarded).");
    }

    public static void DeleteTopic(LabState state, string? name)
    {
        var topic = FindTopicOrThrow(state, name);
        state.ServiceBus.Topics.Remove(topic);
        state.Version++;
        LabEngine.Log(state, "warn", $"Deleted topic '{topic.Name}'.");
    }

    public static void DeleteSubscription(LabState state, string? topicName, string? subscriptionName)
    {
        var topic = FindTopicOrThrow(state, topicName);
        var subscription = FindSubscriptionOrThrow(topic, subscriptionName);
        topic.Subscriptions.Remove(subscription);
        state.Version++;
        LabEngine.Log(state, "warn", $"Deleted subscription '{subscription.Name}' on topic '{topic.Name}'.");
    }

    public static SbSubscription CreateSubscription(LabState state, string? topicName, string? name)
    {
        var topic = FindTopicOrThrow(state, topicName);
        var subName = (name ?? "").Trim();
        if (string.IsNullOrWhiteSpace(subName))
            throw new LabException("Subscription name is required.");
        if (topic.Subscriptions.Any(s => string.Equals(s.Name, subName, StringComparison.OrdinalIgnoreCase)))
            throw new LabException($"Topic '{topic.Name}' already has a subscription '{subName}'.");
        var subscription = new SbSubscription { Name = subName };
        topic.Subscriptions.Add(subscription);
        state.Version++;
        LabEngine.Log(state, "success", $"Created subscription '{subName}' on topic '{topic.Name}'.");
        return subscription;
    }

    /// <returns>The abandoned message and whether it dead-lettered (deliveryCount &gt;= 3).</returns>
    public static (SbMessage Message, bool DeadLettered) AbandonInQueue(LabState state, string? queueName, string? lockToken)
    {
        var queue = FindQueueOrThrow(state, queueName);
        return AbandonMessage(state, queue.Messages, queue.DeadLetters, lockToken, $"queue '{queue.Name}'");
    }

    public static (SbMessage Message, bool DeadLettered) AbandonInSubscription(LabState state, string? topicName, string? subscriptionName, string? lockToken)
    {
        var topic = FindTopicOrThrow(state, topicName);
        var subscription = FindSubscriptionOrThrow(topic, subscriptionName);
        return AbandonMessage(state, subscription.Messages, subscription.DeadLetters, lockToken, $"topic '{topic.Name}' subscription '{subscription.Name}'");
    }

    public static (SbMessage Message, bool DeadLettered) AbandonTarget(LabState state, string? target, string? lockToken)
    {
        var (topicName, subscriptionName) = SplitTarget(target, out var queueName);
        return topicName is not null
            ? AbandonInSubscription(state, topicName, subscriptionName, lockToken)
            : AbandonInQueue(state, queueName, lockToken);
    }

    private static (SbMessage Message, bool DeadLettered) AbandonMessage(
        LabState state, List<SbMessage> messages, List<SbMessage> deadLetters, string? lockToken, string targetDescription)
    {
        var message = FindLocked(state, messages, lockToken, targetDescription);
        message.LockToken = null;
        message.LockedBy = null;
        message.LockedUntilUtc = null;
        state.Version++;
        if (message.DeliveryCount >= DeadLetterThreshold)
        {
            messages.Remove(message);
            message.DeadLetterReason = "MaxDeliveryCountExceeded";
            deadLetters.Add(message);
            LabEngine.Log(state, "warn", $"Dead-lettered {message.Id} on {targetDescription} after {message.DeliveryCount} deliveries (MaxDeliveryCountExceeded).");
            return (message, true);
        }
        LabEngine.Log(state, "info", $"Abandoned {message.Id} on {targetDescription}; it is available again.");
        return (message, false);
    }

    /* -------------------------------------------------------------- event hubs */

    public static EventHub? FindHub(LabState state, string? name) =>
        string.IsNullOrWhiteSpace(name)
            ? null
            : state.EventHubs.Hubs.FirstOrDefault(h => string.Equals(h.Name, name.Trim(), StringComparison.OrdinalIgnoreCase));

    public static EventHub FindHubOrThrow(LabState state, string? name)
    {
        var hubName = (name ?? "").Trim();
        return FindHub(state, hubName)
            ?? throw new NotFoundException($"Event hub '{hubName}' was not found in namespace '{state.EventHubs.Namespace}'. Create it: floci eh create {hubName}.");
    }

    public static EventHub CreateHub(LabState state, string? name, int? partitions = null)
    {
        name = (name ?? "").Trim();
        if (string.IsNullOrWhiteSpace(name))
            throw new LabException("Event hub name is required (e.g. floci eh create telemetry).");
        if (FindHub(state, name) is not null)
            throw new LabException($"Event hub '{name}' already exists.");
        var partitionCount = partitions ?? DefaultEventHubPartitions;
        if (partitionCount < 1)
            throw new LabException($"Partitions must be at least 1 (got {partitionCount}).");
        var hub = new EventHub
        {
            Name = name,
            Partitions = partitionCount,
            ConsumerOffsets = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase) { ["$Default"] = 0 },
        };
        state.EventHubs.Hubs.Add(hub);
        state.Version++;
        LabEngine.Log(state, "success", $"Created event hub '{name}' with {partitionCount} partition(s).");
        return hub;
    }

    /// <summary>FNV-1a (32-bit) stable hash used for partition-key routing.</summary>
    public static int PartitionForKey(string partitionKey, int partitions)
    {
        var hash = 2166136261u;
        foreach (var b in Encoding.UTF8.GetBytes(partitionKey))
        {
            unchecked
            {
                hash ^= b;
                hash *= 16777619u;
            }
        }
        return (int)(hash % (uint)partitions);
    }

    public static EhEvent SendEvent(LabState state, string? hubName, string? body, string? partitionKey = null)
    {
        var hub = FindHubOrThrow(state, hubName);
        var key = string.IsNullOrEmpty(partitionKey) ? null : partitionKey;
        /* Round-robin is derived from the append count: with no keyed events in
           the mix this cycles 0,1,2,... evenly across partitions. */
        var partition = key is not null
            ? PartitionForKey(key, hub.Partitions)
            : hub.Events.Count % hub.Partitions;
        var evt = new EhEvent
        {
            Offset = hub.Events.Count(e => e.Partition == partition),
            Partition = partition,
            Body = body ?? "",
            EnqueuedAt = LabEngine.Now(),
            PartitionKey = key,
        };
        hub.Events.Add(evt);
        state.Version++;
        LabEngine.Log(state, "success", $"Sent event to hub '{hub.Name}' partition {partition} offset {evt.Offset}.");
        return evt;
    }

    /// <summary>
    /// Reads up to <paramref name="count"/> events from the consumer group's
    /// cursor (in insertion order) and advances the cursor past what was taken.
    /// </summary>
    public static (List<EhEvent> Events, int NextOffset) ReadEvents(LabState state, string? hubName, string? group = null, int count = 10)
    {
        var hub = FindHubOrThrow(state, hubName);
        var groupName = string.IsNullOrWhiteSpace(group) ? "$Default" : group.Trim();
        var cursor = hub.ConsumerOffsets.TryGetValue(groupName, out var existing) ? existing : 0;
        var taken = hub.Events.Skip(cursor).Take(Math.Max(0, count)).ToList();
        var next = cursor + taken.Count;
        hub.ConsumerOffsets[groupName] = next;
        if (taken.Count > 0)
        {
            state.Version++;
            LabEngine.Log(state, "info", $"Consumer group '{groupName}' read {taken.Count} event(s) from hub '{hub.Name}' (next offset {next}).");
        }
        return (taken, next);
    }

    /* --------------------------------------------------------------- key vault */

    public static KeyVault? FindVault(LabState state, string? name) =>
        string.IsNullOrWhiteSpace(name)
            ? null
            : state.KeyVaults.FirstOrDefault(v => string.Equals(v.Name, name.Trim(), StringComparison.OrdinalIgnoreCase));

    public static KeyVault FindVaultOrThrow(LabState state, string? name)
    {
        var vaultName = (name ?? "").Trim();
        return FindVault(state, vaultName)
            ?? throw new NotFoundException($"Key vault '{vaultName}' was not found. Create it: floci kv create {vaultName}.");
    }

    public static KeyVault CreateVault(LabState state, string? name, IReadOnlyList<VaultPolicy>? policies = null)
    {
        name = (name ?? "").Trim();
        if (string.IsNullOrWhiteSpace(name))
            throw new LabException("Key vault name is required (e.g. floci kv create lab-vault).");
        if (FindVault(state, name) is not null)
            throw new LabException($"Key vault '{name}' already exists.");
        var vault = new KeyVault
        {
            Name = name,
            VaultUri = $"https://{name}.vault.azure.net/",
            AccessPolicies = [],
            Secrets = [],
        };
        state.KeyVaults.Add(vault);
        state.Version++;
        LabEngine.Log(state, "success", $"Created key vault '{name}' ({vault.VaultUri}).");
        if (policies is not null)
            foreach (var policy in policies)
                GrantAccess(state, name, policy.Principal, policy.Permissions);
        return vault;
    }

    /// <summary>Links a policy to a vault without touching state (used before the vault is added).</summary>
    private static VaultPolicy NormalizePolicy(string? principal, IEnumerable<string>? permissions)
    {
        var perms = new List<string>();
        foreach (var raw in permissions ?? [])
            foreach (var part in (raw ?? "").Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
                if (!perms.Contains(part, StringComparer.OrdinalIgnoreCase))
                    perms.Add(part.ToLowerInvariant());
        return new VaultPolicy { Principal = (principal ?? "").Trim(), Permissions = perms };
    }

    /// <summary>Adds or merges an access policy (granting the same permission twice is a no-op).</summary>
    public static VaultPolicy GrantAccess(LabState state, string? vaultName, string? principal, IReadOnlyList<string>? permissions)
    {
        var vault = FindVaultOrThrow(state, vaultName);
        var normalized = NormalizePolicy(principal, permissions);
        if (string.IsNullOrWhiteSpace(normalized.Principal))
            throw new LabException("Principal is required for a vault grant (e.g. floci kv grant lab-vault you get,list).");
        if (normalized.Permissions.Count == 0)
            throw new LabException("At least one permission is required (e.g. get, list, set).");
        var existing = vault.AccessPolicies.FirstOrDefault(p => string.Equals(p.Principal, normalized.Principal, StringComparison.OrdinalIgnoreCase));
        if (existing is null)
        {
            vault.AccessPolicies.Add(normalized);
            existing = normalized;
        }
        else
        {
            foreach (var perm in normalized.Permissions)
                if (!existing.Permissions.Contains(perm, StringComparer.OrdinalIgnoreCase))
                    existing.Permissions.Add(perm);
        }
        state.Version++;
        LabEngine.Log(state, "success", $"Granted '{string.Join(",", normalized.Permissions)}' on vault '{vault.Name}' to principal '{existing.Principal}'.");
        return existing;
    }

    public static VaultSecret SetSecret(LabState state, string? vaultName, string? name, string? value)
    {
        var vault = FindVaultOrThrow(state, vaultName);
        name = (name ?? "").Trim();
        if (string.IsNullOrWhiteSpace(name))
            throw new LabException("Secret name is required (e.g. floci kv secret set lab-vault api-key \"...\").");
        value ??= "";
        var secret = vault.Secrets.FirstOrDefault(s => string.Equals(s.Name, name, StringComparison.OrdinalIgnoreCase));
        if (secret is null)
        {
            secret = new VaultSecret { Name = name };
            vault.Secrets.Add(secret);
        }
        secret.Value = value;
        secret.Preview = LabEngine.Preview(value);
        secret.Enabled = true;
        secret.Version++;
        secret.UpdatedAt = LabEngine.Now();
        state.Version++;
        /* Log() masks vault secret values as a backstop; never print the value itself. */
        LabEngine.Log(state, "success", $"Set secret '{secret.Name}' on vault '{vault.Name}' (version {secret.Version}).");
        return secret;
    }

    public static VaultSecret? FindSecret(KeyVault vault, string? secretName) =>
        string.IsNullOrWhiteSpace(secretName)
            ? null
            : vault.Secrets.FirstOrDefault(s => string.Equals(s.Name, secretName.Trim(), StringComparison.OrdinalIgnoreCase));

    /// <summary>Throws <see cref="ForbiddenException"/> (403) when the principal lacks the permission.</summary>
    public static void RequirePermission(KeyVault vault, string? principal, string permission)
    {
        var who = string.IsNullOrWhiteSpace(principal) ? "you" : principal.Trim();
        var allowed = vault.AccessPolicies.Any(p =>
            string.Equals(p.Principal, who, StringComparison.OrdinalIgnoreCase) &&
            p.Permissions.Any(perm => string.Equals(perm, permission, StringComparison.OrdinalIgnoreCase)));
        if (!allowed)
            throw new ForbiddenException(
                $"Access denied: principal '{who}' needs '{permission}' on vault '{vault.Name}'. Grant: floci kv grant {vault.Name} {who} {permission}");
    }

    public static VaultSecret ShowSecret(LabState state, string? vaultName, string? secretName, string? principal = null)
    {
        var vault = FindVaultOrThrow(state, vaultName);
        RequirePermission(vault, string.IsNullOrWhiteSpace(principal) ? "you" : principal, "get");
        var name = (secretName ?? "").Trim();
        return FindSecret(vault, name)
            ?? throw new NotFoundException($"Secret '{name}' was not found in vault '{vault.Name}'. Set it: floci kv secret set {vault.Name} {name} \"...\".");
    }

    public static List<string> ListSecretNames(LabState state, string? vaultName, string? principal = null)
    {
        var vault = FindVaultOrThrow(state, vaultName);
        RequirePermission(vault, string.IsNullOrWhiteSpace(principal) ? "you" : principal, "list");
        return vault.Secrets.Select(s => s.Name).ToList();
    }
}

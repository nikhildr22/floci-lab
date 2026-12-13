using FlociLab.Api;
using Xunit;

namespace FlociLab.Api.Tests;

public class DataServicesTests
{
    private static LabState FreshWithDeployedApp()
    {
        var state = LabEngine.FreshState();
        LabEngine.CreateApp(state, "hello-lab", "DOTNET-ISOLATED|10.0", "dotnet-isolated",
            "/home/site/wwwroot/HelloHttp",
            new Dictionary<string, string> { ["FUNCTIONS_WORKER_RUNTIME"] = "dotnet-isolated" }, null);
        LabEngine.EnsureArtifact(state, published: true, packaged: true, rootValid: true, null);
        LabEngine.Deploy(state, "hello-lab", "production", "test");
        return state;
    }

    private static CheckOutcome Eval(LabState state, CheckItem check) =>
        CheckEvaluator.Evaluate(state, [check], "")[0];

    /* ------------------------------------------------------------------ blob */

    [Fact]
    public void BlobCrud_AndChecks()
    {
        var state = LabEngine.FreshState();
        var container = DataServices.CreateContainer(state, "data", "blob");
        Assert.Equal("blob", container.PublicAccess);
        Assert.Throws<LabException>(() => DataServices.CreateContainer(state, "data"));

        var blob = DataServices.UploadBlob(state, "data", "hello.txt", "hello blob world", "text/plain");
        Assert.Equal(16, blob.Size);
        Assert.Equal("hello blob world", DataServices.GetBlob(state, "data", "hello.txt").Content);
        Assert.Single(DataServices.ListBlobs(state, "data"));

        Assert.True(Eval(state, new CheckItem { Type = "blobContainer", Name = "data" }).Passed);
        Assert.True(Eval(state, new CheckItem { Type = "blob", Container = "data", Name = "hello.txt", ContentIncludes = "blob", MinCount = 1 }).Passed);
        Assert.False(Eval(state, new CheckItem { Type = "blob", Container = "data", Name = "hello.txt", ContentIncludes = "nope" }).Passed);
        Assert.False(Eval(state, new CheckItem { Type = "blobContainer", Name = "missing" }).Passed);

        DataServices.DeleteBlob(state, "data", "hello.txt");
        Assert.Empty(DataServices.ListBlobs(state, "data"));
        Assert.True(Eval(state, new CheckItem { Type = "blob", Container = "data", Name = "hello.txt", Exists = false }).Passed);
        Assert.Throws<NotFoundException>(() => DataServices.GetBlob(state, "data", "hello.txt"));
        Assert.Throws<NotFoundException>(() => DataServices.UploadBlob(state, "nope", "x.txt", "x"));
    }

    [Fact]
    public void BlobUpload_SizeIsUtf8Bytes_AndOverwriteKeepsOne()
    {
        var state = LabEngine.FreshState();
        DataServices.CreateContainer(state, "data");
        // "héllo" = 5 chars, 6 UTF-8 bytes (é is 2 bytes).
        var blob = DataServices.UploadBlob(state, "data", "u.txt", "héllo");
        Assert.Equal(6, blob.Size);
        DataServices.UploadBlob(state, "data", "u.txt", "v2");
        Assert.Single(DataServices.ListBlobs(state, "data"));
        Assert.Equal("v2", DataServices.GetBlob(state, "data", "u.txt").Content);
        Assert.Equal("text/plain", blob.ContentType);
    }

    /* ------------------------------------------------------------ service bus */

    [Fact]
    public void SbSendReceiveComplete()
    {
        var state = LabEngine.FreshState();
        DataServices.CreateQueue(state, "jobs");
        Assert.Throws<LabException>(() => DataServices.CreateQueue(state, "jobs"));

        var sent = DataServices.SendToQueue(state, "jobs", "task-1");
        Assert.Equal("msg-1", sent.Id);
        DataServices.SendToQueue(state, "jobs", "task-2");

        var received = DataServices.ReceiveFromQueue(state, "jobs", 1);
        var message = Assert.Single(received);
        Assert.Equal("task-1", message.Body);
        Assert.Equal(1, message.DeliveryCount);
        Assert.Equal("you", message.LockedBy);
        Assert.False(string.IsNullOrWhiteSpace(message.LockToken));

        // Locked messages are skipped by the next receive.
        var second = Assert.Single(DataServices.ReceiveFromQueue(state, "jobs"));
        Assert.Equal("task-2", second.Body);

        DataServices.CompleteInQueue(state, "jobs", message.LockToken);
        var queue = DataServices.FindQueue(state, "jobs")!;
        Assert.Single(queue.Messages);
        Assert.True(Eval(state, new CheckItem { Type = "sbQueue", Name = "jobs", MessageCount = 1, DeadLetterCount = 0 }).Passed);
        Assert.Throws<NotFoundException>(() => DataServices.CompleteInQueue(state, "jobs", "lock-nope"));
    }

    [Fact]
    public void SbAbandon_UnlocksThenDeadLettersAfterThreeDeliveries()
    {
        var state = LabEngine.FreshState();
        DataServices.CreateQueue(state, "jobs");
        DataServices.SendToQueue(state, "jobs", "poison");

        for (var attempt = 1; attempt <= 2; attempt++)
        {
            var received = Assert.Single(DataServices.ReceiveFromQueue(state, "jobs"));
            Assert.Equal(attempt, received.DeliveryCount);
            var (abandoned, dead) = DataServices.AbandonInQueue(state, "jobs", received.LockToken);
            Assert.False(dead);
            Assert.Null(abandoned.LockToken);
            Assert.Null(abandoned.LockedBy);
            Assert.Single(DataServices.FindQueue(state, "jobs")!.Messages);
        }

        var third = Assert.Single(DataServices.ReceiveFromQueue(state, "jobs"));
        Assert.Equal(3, third.DeliveryCount);
        var (_, deadLettered) = DataServices.AbandonInQueue(state, "jobs", third.LockToken);
        Assert.True(deadLettered);

        var queue = DataServices.FindQueue(state, "jobs")!;
        Assert.Empty(queue.Messages);
        Assert.Single(queue.DeadLetters);
        Assert.Equal("poison", queue.DeadLetters[0].Body);
        Assert.True(Eval(state, new CheckItem { Type = "sbQueue", Name = "jobs", MessageCount = 0, DeadLetterCount = 1 }).Passed);
    }

    [Fact]
    public void SbQueue_MinMessageCount_ToleratesExtraMessages()
    {
        var state = LabEngine.FreshState();
        DataServices.CreateQueue(state, "orders");
        DataServices.SendToQueue(state, "orders", "Order 5001");
        DataServices.SendToQueue(state, "orders", "Order 5001 (sent twice)");

        var tolerant = CheckEvaluator.Evaluate(state,
            [new CheckItem { Type = "sbQueue", Name = "orders", MinMessageCount = 1 }], "");
        Assert.True(tolerant[0].Passed, tolerant[0].Detail);

        var exact = CheckEvaluator.Evaluate(state,
            [new CheckItem { Type = "sbQueue", Name = "orders", MessageCount = 1 }], "");
        Assert.False(exact[0].Passed);
    }

    [Fact]
    public void SbPurge_ClearsActiveMessages_ButKeepsDeadLetters()
    {
        var state = LabEngine.FreshState();
        DataServices.CreateQueue(state, "jobs");
        DataServices.SendToQueue(state, "jobs", "poison");
        for (var i = 0; i < 3; i++)
        {
            var received = DataServices.ReceiveFromQueue(state, "jobs", 1)[0];
            DataServices.AbandonInQueue(state, "jobs", received.LockToken);
        }
        DataServices.SendToQueue(state, "jobs", "good");
        Assert.Equal(1, DataServices.PurgeQueue(state, "jobs"));
        var queue = DataServices.FindQueue(state, "jobs")!;
        Assert.Empty(queue.Messages);
        Assert.Single(queue.DeadLetters);
        Assert.Equal("MaxDeliveryCountExceeded", queue.DeadLetters[0].DeadLetterReason);
    }

    [Fact]
    public void SbResendDeadLetter_MovesBackToActiveWithFreshDeliveryCount()
    {
        var state = LabEngine.FreshState();
        DataServices.CreateQueue(state, "jobs");
        DataServices.SendToQueue(state, "jobs", "poison");
        for (var i = 0; i < 3; i++)
        {
            var received = DataServices.ReceiveFromQueue(state, "jobs", 1)[0];
            DataServices.AbandonInQueue(state, "jobs", received.LockToken);
        }
        var dlq = DataServices.FindQueue(state, "jobs")!.DeadLetters[0];
        var resent = DataServices.ResendDeadLetterFromQueue(state, "jobs", dlq.Id);
        Assert.Equal(0, resent.DeliveryCount);
        Assert.Null(resent.DeadLetterReason);
        var queue = DataServices.FindQueue(state, "jobs")!;
        Assert.Single(queue.Messages);
        Assert.Empty(queue.DeadLetters);
    }

    [Fact]
    public void SbDeleteQueueAndSubscription_RemoveEntities()
    {
        var state = LabEngine.FreshState();
        DataServices.CreateQueue(state, "temp");
        DataServices.CreateTopic(state, "events", ["s1"]);
        DataServices.CreateSubscription(state, "events", "s2");
        DataServices.DeleteSubscription(state, "events", "s2");
        Assert.DoesNotContain(state.ServiceBus.Topics[0].Subscriptions, s => s.Name == "s2");
        DataServices.DeleteQueue(state, "temp");
        Assert.DoesNotContain(state.ServiceBus.Queues, q => q.Name == "temp");
    }

    [Fact]
    public void SbTopic_FansOutToEachSubscription()
    {
        var state = LabEngine.FreshState();
        DataServices.CreateTopic(state, "orders", ["billing", "shipping"]);
        Assert.Throws<LabException>(() => DataServices.CreateTopic(state, "orders"));

        var copies = DataServices.SendToTopic(state, "orders", "order-42");
        Assert.Equal(2, copies.Count);
        Assert.True(Eval(state, new CheckItem { Type = "sbTopic", Name = "orders", MessageCount = 2 }).Passed, "sum over subscriptions");
        Assert.True(Eval(state, new CheckItem { Type = "sbTopic", Name = "orders", Subscription = "billing", MessageCount = 1 }).Passed);
        Assert.False(Eval(state, new CheckItem { Type = "sbTopic", Name = "orders", Subscription = "billing", MessageCount = 2 }).Passed);

        var received = Assert.Single(DataServices.ReceiveTarget(state, "orders/shipping"));
        Assert.Equal("order-42", received.Body);
        DataServices.CompleteTarget(state, "orders/shipping", received.LockToken);
        Assert.True(Eval(state, new CheckItem { Type = "sbTopic", Name = "orders", Subscription = "shipping", MessageCount = 0 }).Passed);
        Assert.True(Eval(state, new CheckItem { Type = "sbTopic", Name = "orders", MessageCount = 1 }).Passed);
    }

    [Fact]
    public void SbTopic_DefaultSubscriptionWhenOmitted()
    {
        var state = LabEngine.FreshState();
        var topic = DataServices.CreateTopic(state, "events");
        Assert.Single(topic.Subscriptions);
        Assert.Equal("$Default", topic.Subscriptions[0].Name);
    }

    /* ------------------------------------------- peek-lock lifecycle + expiry */

    private static void ExpireLock(SbMessage message) =>
        message.LockedUntilUtc = DateTime.UtcNow.AddMinutes(-1).ToString("o");

    [Fact]
    public void SbLifecycle_LockInvisibilityAbandonRedeliveryComplete()
    {
        var state = LabEngine.FreshState();
        DataServices.CreateQueue(state, "jobs");
        DataServices.SendToQueue(state, "jobs", "first");
        DataServices.SendToQueue(state, "jobs", "second");

        var before = DateTime.UtcNow;
        var first = Assert.Single(DataServices.ReceiveFromQueue(state, "jobs"));
        var after = DateTime.UtcNow;
        Assert.Equal("first", first.Body);
        Assert.Equal(1, first.DeliveryCount);
        Assert.Equal("you", first.LockedBy);
        Assert.False(string.IsNullOrWhiteSpace(first.LockToken));
        // Receive stamps a ~30s peek-lock expiry (real Service Bus default).
        Assert.False(string.IsNullOrWhiteSpace(first.LockedUntilUtc));
        var until = DateTime.Parse(first.LockedUntilUtc!, System.Globalization.CultureInfo.InvariantCulture,
            System.Globalization.DateTimeStyles.AssumeUniversal | System.Globalization.DateTimeStyles.AdjustToUniversal);
        Assert.True(until >= before.AddSeconds(29) && until <= after.AddSeconds(31),
            $"lockedUntilUtc {until:o} should be ~30s after receive");

        // Locked messages are invisible to the next receiver; with both locked, empty.
        var second = Assert.Single(DataServices.ReceiveFromQueue(state, "jobs"));
        Assert.Equal("second", second.Body);
        Assert.Empty(DataServices.ReceiveFromQueue(state, "jobs"));

        // Abandon unlocks without touching deliveryCount; the DTO carries expiry too.
        // (Received messages are live references, so capture the token string first.)
        var firstToken = first.LockToken;
        var (abandoned, dead) = DataServices.AbandonInQueue(state, "jobs", firstToken);
        Assert.False(dead);
        Assert.Null(abandoned.LockToken);
        Assert.Null(abandoned.LockedBy);
        Assert.Null(abandoned.LockedUntilUtc);
        Assert.Equal(1, abandoned.DeliveryCount);
        Assert.Equal(2, DataServices.FindQueue(state, "jobs")!.Messages.Count);

        // Redelivery: same message, deliveryCount rises, fresh token + expiry.
        var redelivered = Assert.Single(DataServices.ReceiveFromQueue(state, "jobs"));
        Assert.Equal("first", redelivered.Body);
        Assert.Equal(2, redelivered.DeliveryCount);
        Assert.NotEqual(firstToken, redelivered.LockToken);
        Assert.False(string.IsNullOrWhiteSpace(redelivered.LockedUntilUtc));

        // Complete removes exactly the locked message.
        DataServices.CompleteInQueue(state, "jobs", redelivered.LockToken);
        var queue = DataServices.FindQueue(state, "jobs")!;
        var remaining = Assert.Single(queue.Messages);
        Assert.Equal("second", remaining.Body);
        DataServices.CompleteInQueue(state, "jobs", second.LockToken);
        Assert.Empty(queue.Messages);
        Assert.Empty(queue.DeadLetters);
    }

    [Fact]
    public void SbAbandon_PreservesFifoOrder()
    {
        var state = LabEngine.FreshState();
        DataServices.CreateQueue(state, "jobs");
        DataServices.SendToQueue(state, "jobs", "a");
        DataServices.SendToQueue(state, "jobs", "b");
        DataServices.SendToQueue(state, "jobs", "c");

        // Abandon the head: it is the next delivery again, ahead of b and c.
        var a1 = Assert.Single(DataServices.ReceiveFromQueue(state, "jobs"));
        DataServices.AbandonInQueue(state, "jobs", a1.LockToken);
        var a2 = Assert.Single(DataServices.ReceiveFromQueue(state, "jobs"));
        Assert.Equal("a", a2.Body);
        Assert.Equal(2, a2.DeliveryCount);

        // Lock everything, abandon only the middle: it is the next delivery.
        var b1 = Assert.Single(DataServices.ReceiveFromQueue(state, "jobs"));
        var c1 = Assert.Single(DataServices.ReceiveFromQueue(state, "jobs"));
        Assert.Equal("b", b1.Body);
        Assert.Equal("c", c1.Body);
        DataServices.AbandonInQueue(state, "jobs", b1.LockToken);
        var b2 = Assert.Single(DataServices.ReceiveFromQueue(state, "jobs"));
        Assert.Equal("b", b2.Body);
        Assert.Equal(2, b2.DeliveryCount);
    }

    [Fact]
    public void SbSettle_TokenMisuse_ErrorsAndLeavesStateUntouched()
    {
        var state = LabEngine.FreshState();
        DataServices.CreateQueue(state, "jobs");
        DataServices.CreateQueue(state, "other");
        DataServices.SendToQueue(state, "jobs", "mine");
        DataServices.SendToQueue(state, "other", "theirs");

        var mine = Assert.Single(DataServices.ReceiveFromQueue(state, "jobs"));
        var theirs = Assert.Single(DataServices.ReceiveFromQueue(state, "other"));
        // Capture token strings: received messages are live references that
        // abandon/complete mutate (clearing LockToken on the same object).
        var mineToken = mine.LockToken!;
        var theirsToken = theirs.LockToken!;

        // Empty, bogus and foreign-queue tokens all fail clearly.
        Assert.Throws<LabException>(() => DataServices.AbandonInQueue(state, "jobs", " "));
        var bogus = Assert.Throws<NotFoundException>(() => DataServices.CompleteInQueue(state, "jobs", "lock-nope"));
        Assert.Contains("lock-nope", bogus.Message);
        Assert.Contains("queue 'jobs'", bogus.Message);
        Assert.Throws<NotFoundException>(() => DataServices.CompleteInQueue(state, "jobs", theirsToken));
        Assert.Throws<NotFoundException>(() => DataServices.AbandonInQueue(state, "jobs", theirsToken));

        // Failed settles changed nothing: my lock is still the live one.
        var queue = DataServices.FindQueue(state, "jobs")!;
        var locked = Assert.Single(queue.Messages);
        Assert.Equal(mineToken, locked.LockToken);
        Assert.Equal(1, locked.DeliveryCount);

        // Double-abandon / double-complete: the second settle of a token fails.
        var (_, dead) = DataServices.AbandonInQueue(state, "jobs", mineToken);
        Assert.False(dead);
        Assert.Throws<NotFoundException>(() => DataServices.AbandonInQueue(state, "jobs", mineToken));

        // Stale token (superseded by a re-receive) must not complete the message.
        var again = Assert.Single(DataServices.ReceiveFromQueue(state, "jobs"));
        var againToken = again.LockToken!;
        Assert.NotEqual(mineToken, againToken);
        Assert.Throws<NotFoundException>(() => DataServices.CompleteInQueue(state, "jobs", mineToken));
        Assert.Single(DataServices.FindQueue(state, "jobs")!.Messages);
        DataServices.CompleteInQueue(state, "jobs", againToken);
        Assert.Throws<NotFoundException>(() => DataServices.CompleteInQueue(state, "jobs", againToken));
    }

    [Fact]
    public void SbLockExpiry_UnlocksWithoutDeliveryCountChangeOrDeadLetter()
    {
        var state = LabEngine.FreshState();
        DataServices.CreateQueue(state, "jobs");
        DataServices.SendToQueue(state, "jobs", "poison");

        // Two abandon cycles bring deliveryCount to 2 (below the DLQ threshold).
        for (var i = 0; i < 2; i++)
        {
            var r = Assert.Single(DataServices.ReceiveFromQueue(state, "jobs"));
            DataServices.AbandonInQueue(state, "jobs", r.LockToken);
        }

        // Third delivery: let the lock expire instead of abandoning.
        var third = Assert.Single(DataServices.ReceiveFromQueue(state, "jobs"));
        Assert.Equal(3, third.DeliveryCount);
        ExpireLock(third);
        Assert.Equal(1, DataServices.UnlockExpiredLocks(state));

        // Expiry unlocked it in place: no deliveryCount bump, no dead-letter —
        // DLQ at deliveryCount >= 3 stays the abandon rule (SPEC §7.2).
        var queue = DataServices.FindQueue(state, "jobs")!;
        var message = Assert.Single(queue.Messages);
        Assert.Null(message.LockToken);
        Assert.Null(message.LockedBy);
        Assert.Null(message.LockedUntilUtc);
        Assert.Equal(3, message.DeliveryCount);
        Assert.Empty(queue.DeadLetters);

        // It can be received again (deliveryCount 4), and abandoning THAT dead-letters.
        var fourth = Assert.Single(DataServices.ReceiveFromQueue(state, "jobs"));
        Assert.Equal(4, fourth.DeliveryCount);
        var (_, deadLettered) = DataServices.AbandonInQueue(state, "jobs", fourth.LockToken);
        Assert.True(deadLettered);
        Assert.Single(DataServices.FindQueue(state, "jobs")!.DeadLetters);
    }

    [Fact]
    public void SbLockExpiry_OnReceivePath_AndStateDto()
    {
        var state = LabEngine.FreshState();
        DataServices.CreateQueue(state, "jobs");
        DataServices.SendToQueue(state, "jobs", "a");
        DataServices.SendToQueue(state, "jobs", "b");
        var a1 = Assert.Single(DataServices.ReceiveFromQueue(state, "jobs"));
        var b1 = Assert.Single(DataServices.ReceiveFromQueue(state, "jobs"));
        ExpireLock(a1);
        ExpireLock(b1);

        // No explicit unlock call: receive releases expired locks first, then
        // takes the oldest (a) with a fresh token; b is unlocked, count intact.
        var a2 = Assert.Single(DataServices.ReceiveFromQueue(state, "jobs"));
        Assert.Equal("a", a2.Body);
        Assert.Equal(2, a2.DeliveryCount);
        var queue = DataServices.FindQueue(state, "jobs")!;
        var bNow = queue.Messages.Single(m => m.Body == "b");
        Assert.Null(bNow.LockToken);
        Assert.Equal(1, bNow.DeliveryCount);

        // The state DTO is also a read path: cloning releases expired locks,
        // so a DTO reader never sees a timed-out lock as live.
        ExpireLock(a2);
        var dto = LabEngine.CloneRedacted(state);
        var dtoA = dto.ServiceBus.Queues[0].Messages.Single(m => m.Body == "a");
        Assert.Null(dtoA.LockToken);
        Assert.Null(dtoA.LockedUntilUtc);
        Assert.Equal(2, dtoA.DeliveryCount);
        Assert.Null(queue.Messages.Single(m => m.Body == "a").LockToken); // live state too (lazy)
    }

    [Fact]
    public void SbLockExpiry_ExpiredToken_SettleExplainsExpiry()
    {
        var state = LabEngine.FreshState();
        DataServices.CreateQueue(state, "jobs");
        DataServices.SendToQueue(state, "jobs", "task");
        var received = Assert.Single(DataServices.ReceiveFromQueue(state, "jobs"));
        var token = received.LockToken!;
        ExpireLock(received);

        var completeError = Assert.Throws<NotFoundException>(() => DataServices.CompleteInQueue(state, "jobs", token));
        Assert.Contains("expired", completeError.Message);
        Assert.Contains(token, completeError.Message);

        // The expiry already unlocked it, so abandon reports the same story.
        var abandonError = Assert.Throws<NotFoundException>(() => DataServices.AbandonInQueue(state, "jobs", token));
        Assert.Contains("expired", abandonError.Message);

        var queue = DataServices.FindQueue(state, "jobs")!;
        var message = Assert.Single(queue.Messages);
        Assert.Null(message.LockToken);
        Assert.Equal(1, message.DeliveryCount);
    }

    [Fact]
    public void SbTopicSubscription_LocksIndependent_AndLockTokensGloballyUnique()
    {
        var state = LabEngine.FreshState();
        DataServices.CreateTopic(state, "orders", ["billing", "shipping"]);
        DataServices.CreateQueue(state, "jobs");
        DataServices.SendToTopic(state, "orders", "order-42");
        DataServices.SendToQueue(state, "jobs", "side-task");

        var billing1 = Assert.Single(DataServices.ReceiveFromSubscription(state, "orders", "billing"));
        var shipping1 = Assert.Single(DataServices.ReceiveFromSubscription(state, "orders", "shipping"));
        var queued = Assert.Single(DataServices.ReceiveFromQueue(state, "jobs"));
        // Capture token strings before abandon mutates the live message objects.
        var billing1Token = billing1.LockToken;
        var shipping1Token = shipping1.LockToken;
        var queuedToken = queued.LockToken;

        // Abandoning billing must not touch shipping's copy or its lock.
        DataServices.AbandonInSubscription(state, "orders", "billing", billing1Token);
        var topic = DataServices.FindTopic(state, "orders")!;
        var shippingCopy = Assert.Single(topic.Subscriptions.Single(s => s.Name == "shipping").Messages);
        Assert.Equal(shipping1Token, shippingCopy.LockToken);
        // Billing's (now dead) token cannot complete shipping's copy.
        Assert.Throws<NotFoundException>(() =>
            DataServices.CompleteInSubscription(state, "orders", "shipping", billing1Token));

        var billing2 = Assert.Single(DataServices.ReceiveFromSubscription(state, "orders", "billing"));
        Assert.Equal(2, billing2.DeliveryCount);

        // One global counter: no token is ever reused across queues/topics/subs.
        var tokens = new[] { billing1Token, shipping1Token, queuedToken, billing2.LockToken };
        Assert.All(tokens, t => Assert.False(string.IsNullOrWhiteSpace(t)));
        Assert.Equal(tokens.Length, tokens.Distinct().Count());
    }

    [Fact]
    public void Cli_SbReceiveShowsLockExpiry_AndAbandonExpiredTokenExplains()
    {
        var state = LabEngine.FreshState();
        DataServices.CreateQueue(state, "jobs");
        DataServices.SendToQueue(state, "jobs", "cli-task");

        var (received, exit) = CliRunner.Run(state, "floci sb receive jobs");
        Assert.Equal(0, exit);
        var line = Assert.Single(received);
        Assert.Contains("lockedUntilUtc=", line);
        Assert.Contains("deliveryCount=1", line);

        var message = DataServices.FindQueue(state, "jobs")!.Messages[0];
        var token = message.LockToken!;
        ExpireLock(message);
        var (abandonLines, abandonExit) = CliRunner.Run(state, $"floci sb abandon jobs {token}");
        Assert.Equal(1, abandonExit);
        Assert.Contains(abandonLines, l => l.Contains("expired"));

        var (again, againExit) = CliRunner.Run(state, "floci sb receive jobs");
        Assert.Equal(0, againExit);
        Assert.Contains("deliveryCount=2", Assert.Single(again));
    }

    /* -------------------------------------------------------------- event hubs */

    [Fact]
    public void EhSamePartitionKey_AlwaysSamePartition()
    {
        var state = LabEngine.FreshState();
        DataServices.CreateHub(state, "telemetry", 4);
        var first = DataServices.SendEvent(state, "telemetry", "a", "device-7");
        var second = DataServices.SendEvent(state, "telemetry", "b", "device-7");
        var third = DataServices.SendEvent(state, "telemetry", "c", "device-7");
        Assert.Equal(first.Partition, second.Partition);
        Assert.Equal(first.Partition, third.Partition);
        Assert.Equal([0, 1, 2], [first.Offset, second.Offset, third.Offset]);
        Assert.Equal(DataServices.PartitionForKey("device-7", 4), first.Partition);
    }

    [Fact]
    public void EhRoundRobin_AndPerGroupReadCursors()
    {
        var state = LabEngine.FreshState();
        var hub = DataServices.CreateHub(state, "telemetry"); // default 2 partitions
        Assert.Equal(2, hub.Partitions);
        var sent = Enumerable.Range(0, 4).Select(i => DataServices.SendEvent(state, "telemetry", $"e{i}")).ToList();
        Assert.Equal([0, 1, 0, 1], sent.Select(e => e.Partition).ToList());
        Assert.Equal([0, 0, 1, 1], sent.Select(e => e.Offset).ToList());

        var (page1, next1) = DataServices.ReadEvents(state, "telemetry", "g1", 2);
        Assert.Equal(["e0", "e1"], page1.Select(e => e.Body).ToList());
        Assert.Equal(2, next1);
        var (page2, next2) = DataServices.ReadEvents(state, "telemetry", "g1", 10);
        Assert.Equal(["e2", "e3"], page2.Select(e => e.Body).ToList());
        Assert.Equal(4, next2);
        var (empty, next3) = DataServices.ReadEvents(state, "telemetry", "g1", 10);
        Assert.Empty(empty);
        Assert.Equal(4, next3);

        // A different consumer group has an independent cursor.
        var (all, _) = DataServices.ReadEvents(state, "telemetry", "$Default", 10);
        Assert.Equal(4, all.Count);

        Assert.True(Eval(state, new CheckItem { Type = "eventHub", Name = "telemetry", MinEvents = 4, BodyIncludes = "e2" }).Passed);
        Assert.False(Eval(state, new CheckItem { Type = "eventHub", Name = "telemetry", MinEvents = 5 }).Passed);
        Assert.Throws<LabException>(() => DataServices.CreateHub(state, "bad", 0));
    }

    /* --------------------------------------------------------------- key vault */

    [Fact]
    public void KvDenied_ThenGrant_ThenShowAndList()
    {
        var state = LabEngine.FreshState();
        DataServices.CreateVault(state, "lab-vault");
        DataServices.SetSecret(state, "lab-vault", "api-key", "s3cr3t-value");

        var denied = Assert.Throws<ForbiddenException>(() => DataServices.ShowSecret(state, "lab-vault", "api-key", "you"));
        Assert.Contains("floci kv grant lab-vault you get", denied.Message);
        Assert.Throws<ForbiddenException>(() => DataServices.ListSecretNames(state, "lab-vault", "you"));

        DataServices.GrantAccess(state, "lab-vault", "you", ["get"]);
        Assert.Equal("s3cr3t-value", DataServices.ShowSecret(state, "lab-vault", "api-key", "you").Value);
        // "get" alone does not imply "list".
        Assert.Throws<ForbiddenException>(() => DataServices.ListSecretNames(state, "lab-vault", "you"));

        DataServices.GrantAccess(state, "lab-vault", "YOU", ["list"]); // principal match is case-insensitive; grant merges
        Assert.Equal(["api-key"], DataServices.ListSecretNames(state, "lab-vault", "you"));
        Assert.Single(DataServices.FindVault(state, "lab-vault")!.AccessPolicies);
    }

    [Fact]
    public void KvVersionBumps_AndDtoRedactsValueButKeepsPreview()
    {
        var state = LabEngine.FreshState();
        DataServices.CreateVault(state, "lab-vault");
        var conn = "DefaultEndpointsProtocol=http;AccountKey=supersecretkey;AccountName=devstoreaccount1";
        var v1 = DataServices.SetSecret(state, "lab-vault", "conn", conn);
        Assert.Equal(1, v1.Version);
        Assert.True(v1.Enabled);
        var v2 = DataServices.SetSecret(state, "lab-vault", "conn", conn + "2");
        Assert.Equal(2, v2.Version);

        var dto = LabEngine.CloneRedacted(state);
        var secret = Assert.Single(dto.KeyVaults).Secrets.Single();
        Assert.Equal("***", secret.Value);
        Assert.Contains("AccountKey=***", secret.Preview);
        Assert.DoesNotContain("supersecretkey", secret.Preview);
        // Mask() also scrubs current vault values from arbitrary text.
        Assert.Equal("x=***", LabEngine.Mask(state, $"x={conn}2"));

        Assert.True(Eval(state, new CheckItem { Type = "keyVault", Name = "lab-vault", Secret = "conn", ValueEquals = conn + "2", Enabled = true }).Passed);
        Assert.False(Eval(state, new CheckItem { Type = "keyVault", Name = "lab-vault", Secret = "conn", ValueEquals = conn }).Passed);
        Assert.True(Eval(state, new CheckItem { Type = "keyVault", Name = "missing", Exists = false }).Passed);
    }

    [Fact]
    public void VaultReferenceCheck_RequiresExactReferenceAndEnabledSecret()
    {
        var state = FreshWithDeployedApp();
        DataServices.CreateVault(state, "lab-vault");
        DataServices.SetSecret(state, "lab-vault", "api-key", "s3cr3t");
        var app = LabEngine.FindApp(state, "hello-lab")!;
        var check = new CheckItem { Type = "vaultReference", App = "hello-lab", Key = "ApiKey", Vault = "lab-vault", Secret = "api-key" };

        Assert.False(Eval(state, check).Passed, "setting not set yet");

        LabEngine.SetSetting(state, "hello-lab", "ApiKey", "@Microsoft.KeyVault(VaultName=lab-vault;SecretName=api-key)");
        Assert.True(Eval(state, check).Passed, Eval(state, check).Detail);

        // The reference string comparison is case-sensitive.
        LabEngine.SetSetting(state, "hello-lab", "ApiKey", "@Microsoft.KeyVault(VaultName=LAB-VAULT;SecretName=api-key)");
        Assert.False(Eval(state, check).Passed);

        // A disabled secret also fails the check.
        LabEngine.SetSetting(state, "hello-lab", "ApiKey", "@Microsoft.KeyVault(VaultName=lab-vault;SecretName=api-key)");
        DataServices.FindVault(state, "lab-vault")!.Secrets[0].Enabled = false;
        Assert.False(Eval(state, check).Passed);
    }

    /* ---------------------------------------------- functions, plans, identity */

    [Fact]
    public void TimerFire_IncrementsInvocations_AndFunctionInvokedCheck()
    {
        var state = FreshWithDeployedApp();
        LabEngine.AddFunction(state, "hello-lab", "Timer1", null, "timer");
        Assert.Throws<LabException>(() => LabEngine.AddFunction(state, "hello-lab", "Timer1", null, "timer"));

        var fired = LabEngine.FireTrigger(state, "hello-lab", "Timer1");
        Assert.Equal(200, fired.Status);
        Assert.Equal("Timer function 'Timer1' fired on 'hello-lab'.", fired.Body);
        Assert.Equal(1, fired.Invocations);

        Assert.True(Eval(state, new CheckItem { Type = "functionInvoked", App = "hello-lab", Function = "Timer1", MinCount = 1 }).Passed);
        Assert.True(Eval(state, new CheckItem { Type = "functionInvoked", App = "hello-lab", Function = "Timer1", Count = 1 }).Passed);
        Assert.False(Eval(state, new CheckItem { Type = "functionInvoked", App = "hello-lab", Function = "Timer1", Count = 2 }).Passed);
    }

    [Fact]
    public void AddFunction_SecondHttpFunctionInvokesWithItsOwnBody()
    {
        var state = FreshWithDeployedApp();
        var fn = LabEngine.AddFunction(state, "hello-lab", "Echo", ["GET"], "http");
        Assert.Equal("/devstoreaccount1-functions/api/hello-lab/Echo", fn.Endpoint);

        var echo = LabEngine.Invoke(state, "hello-lab", "Echo", "Bob", null);
        Assert.Equal(200, echo.Status);
        Assert.Equal("Echo invoked (name=Bob)", echo.Body);
        Assert.Equal(1, fn.Invocations);

        var hello = LabEngine.Invoke(state, "hello-lab", "HelloHttp", "Bob", null);
        Assert.Equal("Hello, Bob!", hello.Body);

        var missing = LabEngine.Invoke(state, "hello-lab", "Nope", null, null);
        Assert.Equal(404, missing.Status);
        Assert.Contains("Echo", missing.Body); // 404 lists registered names
    }

    [Fact]
    public void InvokeNonHttpTrigger_Returns400WithHint()
    {
        var state = FreshWithDeployedApp();
        var fn = LabEngine.AddFunction(state, "hello-lab", "Timer1", null, "timer");
        var result = LabEngine.Invoke(state, "hello-lab", "Timer1", null, null);
        Assert.Equal(400, result.Status);
        Assert.Contains("timer-triggered", result.Body);
        Assert.Contains("trigger fire endpoint", result.Body);
        Assert.Equal(0, fn.Invocations);
    }

    [Fact]
    public void QueueTriggerFire_ProcessesMessage_ThenReportsEmpty()
    {
        var state = FreshWithDeployedApp();
        LabEngine.AddFunction(state, "hello-lab", "Worker", null, "queue");
        DataServices.CreateQueue(state, "Worker");
        DataServices.SendToQueue(state, "Worker", "process-me");

        var fired = LabEngine.FireTrigger(state, "hello-lab", "Worker");
        Assert.Equal(200, fired.Status);
        Assert.Equal("Queue function 'Worker' processed: process-me", fired.Body);
        Assert.Equal(1, fired.Invocations);
        Assert.Empty(DataServices.FindQueue(state, "Worker")!.Messages);

        var empty = LabEngine.FireTrigger(state, "hello-lab", "Worker");
        Assert.Equal("Queue function 'Worker' fired; queue 'Worker' is empty.", empty.Body);
        Assert.Equal(1, empty.Invocations); // empty fires do not count as invocations

        Assert.Throws<NotFoundException>(() => LabEngine.FireTrigger(state, "hello-lab", "Nope"));
    }

    [Fact]
    public void TriggerFire_OnStoppedApp_Returns503WithoutCounting()
    {
        var state = FreshWithDeployedApp();
        LabEngine.AddFunction(state, "hello-lab", "Timer1", null, "timer");
        LabEngine.UpdateApp(state, "hello-lab", null, null, "stopped");
        var fired = LabEngine.FireTrigger(state, "hello-lab", "Timer1");
        Assert.Equal(503, fired.Status);
        Assert.Equal(0, fired.Invocations);
    }

    [Fact]
    public void PlanAndIdentity_DefaultsOpsAndChecks()
    {
        var engine = new LabEngine();
        engine.Reset();
        engine.Locked(s =>
        {
            LabEngine.ApplySetup(s,
            [
                new SetupOp { Op = "createApp", Name = "hello-lab", Stack = "DOTNET-ISOLATED|10.0", Plan = "Premium" },
                new SetupOp { Op = "assignIdentity", App = "hello-lab" },
            ]);
            return true;
        });
        var dto = engine.Snapshot();
        var app = Assert.Single(dto.Apps);
        Assert.Equal("Premium", app.Plan);
        Assert.Equal("principal-hello-lab", app.IdentityPrincipalId);

        var state = engine.Locked(s => s);
        Assert.True(Eval(state, new CheckItem { Type = "appExists", Name = "hello-lab", Plan = "Premium", IdentityAssigned = true }).Passed);
        Assert.False(Eval(state, new CheckItem { Type = "appExists", Name = "hello-lab", Plan = "Consumption" }).Passed);
        Assert.False(Eval(state, new CheckItem { Type = "appExists", Name = "hello-lab", IdentityAssigned = false }).Passed);

        // Default plan is Consumption; setPlan op changes it.
        var fresh = LabEngine.FreshState();
        var created = LabEngine.CreateApp(fresh, "other", "DOTNET-ISOLATED|10.0", null, null, null, null);
        Assert.Equal("Consumption", created.Plan);
        Assert.Null(created.IdentityPrincipalId);
        LabEngine.ApplySetup(fresh, [new SetupOp { Op = "setPlan", App = "other", Plan = "dedicated" }]);
        Assert.Equal("Dedicated", created.Plan);
    }

    /* ------------------------------------------------------------- setup seeding */

    [Fact]
    public void SetupOps_SeedAllDataServices()
    {
        var state = LabEngine.FreshState();
        LabEngine.ApplySetup(state,
        [
            new SetupOp { Op = "createContainer", Name = "data", PublicAccess = "blob" },
            new SetupOp { Op = "seedBlob", Container = "auto", Name = "a.txt", Content = "auto-created" },
            new SetupOp { Op = "createSbQueue", Name = "jobs" },
            new SetupOp { Op = "seedSbMessage", Queue = "jobs", Body = "seeded" },
            new SetupOp { Op = "createSbTopic", Name = "orders" },
            new SetupOp { Op = "seedSbMessage", Topic = "orders", Body = "fanout" },
            new SetupOp { Op = "createEventHub", Name = "telemetry", Partitions = 3 },
            new SetupOp { Op = "seedEvent", Hub = "telemetry", Body = "evt-1", PartitionKey = "k1" },
            new SetupOp { Op = "createKeyVault", Name = "lab-vault" },
            new SetupOp { Op = "setVaultSecret", Vault = "lab-vault", Name = "api-key", Value = "shh" },
            new SetupOp { Op = "grantVaultAccess", Vault = "lab-vault", Principal = "you", Permissions = ["get", "list"] },
        ]);

        Assert.Equal(2, state.Containers.Count);
        Assert.Equal("auto-created", DataServices.GetBlob(state, "auto", "a.txt").Content);
        Assert.Single(DataServices.FindQueue(state, "jobs")!.Messages);
        Assert.Single(DataServices.FindTopic(state, "orders")!.Subscriptions); // $Default
        Assert.Single(DataServices.FindTopic(state, "orders")!.Subscriptions[0].Messages);
        var hub = DataServices.FindHub(state, "telemetry")!;
        Assert.Equal(3, hub.Partitions);
        Assert.Single(hub.Events);
        Assert.Equal("shh", DataServices.ShowSecret(state, "lab-vault", "api-key", "you").Value);

        var dto = LabEngine.CloneRedacted(state);
        Assert.Equal("sb-floci-lab", dto.ServiceBus.Namespace);
        Assert.Equal("eh-floci-lab", dto.EventHubs.Namespace);
        Assert.Equal("***", dto.KeyVaults[0].Secrets[0].Value);
    }

    /* --------------------------------------------------------------------- CLI */

    [Fact]
    public void Cli_StorageSbEhKvFlow()
    {
        var state = LabEngine.FreshState();

        var (c1, e1) = CliRunner.Run(state, "floci storage container create data --public-access blob");
        Assert.Equal(0, e1);
        Assert.Contains(c1, l => l.Contains("publicAccess=blob"));
        var (_, e2) = CliRunner.Run(state, "floci storage blob upload data hello.txt \"hello cli\"");
        Assert.Equal(0, e2);
        var (download, e3) = CliRunner.Run(state, "floci storage blob download data hello.txt");
        Assert.Equal(0, e3);
        Assert.Contains("hello cli", download);

        var (_, e4) = CliRunner.Run(state, "floci sb queue create jobs");
        Assert.Equal(0, e4);
        (_, e4) = CliRunner.Run(state, "floci sb send jobs \"do thing\"");
        Assert.Equal(0, e4);
        var (received, e5) = CliRunner.Run(state, "floci sb receive jobs");
        Assert.Equal(0, e5);
        var display = Assert.Single(received);
        Assert.Contains("msg-1", display);
        Assert.Contains("do thing", display);
        Assert.Contains("deliveryCount=1", display);
        var lockToken = DataServices.FindQueue(state, "jobs")!.Messages[0].LockToken!;
        var (_, e6) = CliRunner.Run(state, $"floci sb complete jobs {lockToken}");
        Assert.Equal(0, e6);
        Assert.Empty(DataServices.FindQueue(state, "jobs")!.Messages);

        var (_, e7) = CliRunner.Run(state, "floci sb topic create orders --subscription billing");
        Assert.Equal(0, e7);
        (_, e7) = CliRunner.Run(state, "floci sb send orders \"order-1\"");
        Assert.Equal(0, e7);
        Assert.Single(DataServices.FindTopic(state, "orders")!.Subscriptions[0].Messages);

        var (_, e8) = CliRunner.Run(state, "floci eh create telemetry --partitions 2");
        Assert.Equal(0, e8);
        (_, e8) = CliRunner.Run(state, "floci eh send telemetry \"temp=21\" --key sensor-1");
        Assert.Equal(0, e8);
        var (read, e9) = CliRunner.Run(state, "floci eh read telemetry --group g1 --count 5");
        Assert.Equal(0, e9);
        Assert.Contains(read, l => l.Contains("temp=21"));

        var (_, e10) = CliRunner.Run(state, "floci kv create lab-vault");
        Assert.Equal(0, e10);
        (_, e10) = CliRunner.Run(state, "floci kv secret set lab-vault api-key \"topsecret\"");
        Assert.Equal(0, e10);
        var (denied, e11) = CliRunner.Run(state, "floci kv secret show lab-vault api-key");
        Assert.Equal(1, e11);
        Assert.Contains(denied, l => l.Contains("Access denied"));
        Assert.Contains(denied, l => l.Contains("floci kv grant lab-vault you get"));
        (_, e10) = CliRunner.Run(state, "floci kv grant lab-vault you get,list");
        Assert.Equal(0, e10);
        var (shown, e12) = CliRunner.Run(state, "floci kv secret show lab-vault api-key");
        Assert.Equal(0, e12);
        Assert.Contains("topsecret", shown);
        var (listed, e13) = CliRunner.Run(state, "floci kv secret list lab-vault");
        Assert.Equal(0, e13);
        Assert.Contains(listed, l => l.Contains("api-key"));
    }

    [Fact]
    public void Cli_FunctionTriggerIdentityAndPlan()
    {
        var state = LabEngine.FreshState();
        var (created, e0) = CliRunner.Run(state, "az functionapp create --name hello-lab --stack \"DOTNET-ISOLATED|10.0\" --plan Premium");
        Assert.Equal(0, e0);
        Assert.Equal("Premium", LabEngine.FindApp(state, "hello-lab")!.Plan);

        var (_, e1) = CliRunner.Run(state, "floci function add hello-lab Timer1 --trigger timer");
        Assert.Equal(0, e1);
        var (fired, e2) = CliRunner.Run(state, "floci trigger fire hello-lab Timer1");
        Assert.Equal(0, e2);
        Assert.Contains(fired, l => l.Contains("Timer function 'Timer1' fired on 'hello-lab'."));
        Assert.Equal(1, LabEngine.FindApp(state, "hello-lab")!.Functions.Single(f => f.Name == "Timer1").Invocations);

        var (_, e3) = CliRunner.Run(state, "az functionapp identity assign --name hello-lab");
        Assert.Equal(0, e3);
        Assert.Equal("principal-hello-lab", LabEngine.FindApp(state, "hello-lab")!.IdentityPrincipalId);

        var (help, e4) = CliRunner.Run(state, "help");
        Assert.Equal(0, e4);
        Assert.Contains(help, l => l.Contains("floci storage blob upload"));
        Assert.Contains(help, l => l.Contains("floci sb receive"));
        Assert.Contains(help, l => l.Contains("floci kv grant"));
        Assert.Contains(help, l => l.Contains("floci trigger fire"));
    }

    /* ---------------------------------------------------------------- pipeline */

    [Fact]
    public void PipelineScript_FlociLinesRunAndFail()
    {
        var engine = new LabEngine();
        engine.Reset();
        var runner = new PipelineRunner(engine);
        var yaml = """
            stages:
              - stage: Seed
                steps:
                  - script: floci storage container create data
                  - script: floci storage blob upload data hello.txt "from pipeline"
                  - script: floci sb queue create jobs
                  - script: floci sb send jobs "seeded by pipeline"
            """;
        var run = runner.Run(yaml);
        Assert.Equal("succeeded", run.Status);
        var state = engine.Snapshot();
        Assert.Single(state.Containers);
        Assert.Single(state.ServiceBus.Queues[0].Messages);

        var badYaml = """
            stages:
              - stage: Seed
                steps:
                  - script: floci storage blob upload missing-container x.txt "boom"
            """;
        var badRun = runner.Run(badYaml);
        Assert.Equal("failed", badRun.Status);
        Assert.Contains("floci command failed", badRun.Error ?? "");
    }
}

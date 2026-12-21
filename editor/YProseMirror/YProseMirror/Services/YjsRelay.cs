using System.Collections.Concurrent;
using System.Net.WebSockets;
using System.Threading.Channels;

namespace YProseMirror.Services;

/// <summary>
/// A minimal Yjs relay for the y-prosemirror editor plugin (see EditorScripts/relay-provider.js).
/// The server does not interpret Yjs data. It stores every document update per room, replays the stored
/// updates to joining clients, and broadcasts updates and awareness (cursor) messages to the other
/// clients in the room. Documents live in memory only and are lost when the app restarts.
/// </summary>
public sealed class YjsRelay
{
    private enum MessageType : byte
    {
        Update = 0,
        Awareness = 1,
        Synced = 2,
        CompactRequest = 3,
        Compact = 4
    }

    private const int MaxMessageSize = 16 * 1024 * 1024;

    // Once a room holds this many updates, a client is asked to replace them with a single snapshot.
    private const int CompactionThreshold = 500;

    private readonly ConcurrentDictionary<string, Room> rooms = new();
    private readonly ILogger<YjsRelay> logger;

    public YjsRelay(ILogger<YjsRelay> logger)
    {
        this.logger = logger;
    }

    public async Task HandleAsync(string roomName, WebSocket socket, CancellationToken cancellationToken)
    {
        var room = rooms.GetOrAdd(roomName, _ => new Room());
        var connection = new Connection(socket);
        var sendLoop = SendLoopAsync(connection, cancellationToken);

        room.Join(connection);
        try
        {
            while (await ReceiveAsync(socket, cancellationToken) is { } message)
            {
                room.Handle(connection, message);
            }
        }
        catch (Exception ex) when (ex is WebSocketException or OperationCanceledException or InvalidDataException)
        {
            logger.LogDebug(ex, "Collaboration connection to room {Room} closed unexpectedly.", roomName);
        }
        finally
        {
            room.Leave(connection);
            connection.Outbox.Writer.TryComplete();
            await sendLoop;
        }

        if (socket.State is WebSocketState.Open or WebSocketState.CloseReceived)
        {
            await socket.CloseAsync(WebSocketCloseStatus.NormalClosure, null, CancellationToken.None);
        }
    }

    private static async Task<byte[]?> ReceiveAsync(WebSocket socket, CancellationToken cancellationToken)
    {
        var buffer = new byte[16 * 1024];
        using var message = new MemoryStream();
        while (true)
        {
            var result = await socket.ReceiveAsync(buffer, cancellationToken);
            if (result.MessageType == WebSocketMessageType.Close)
            {
                return null;
            }
            if (result.MessageType != WebSocketMessageType.Binary || message.Length + result.Count > MaxMessageSize)
            {
                throw new InvalidDataException("Unsupported collaboration message.");
            }
            message.Write(buffer, 0, result.Count);
            if (result.EndOfMessage)
            {
                return message.ToArray();
            }
        }
    }

    // WebSocket.SendAsync must not run concurrently, so each connection sends from its own queue.
    private static async Task SendLoopAsync(Connection connection, CancellationToken cancellationToken)
    {
        try
        {
            await foreach (var message in connection.Outbox.Reader.ReadAllAsync(cancellationToken))
            {
                await connection.Socket.SendAsync(message, WebSocketMessageType.Binary, true, cancellationToken);
            }
        }
        catch (Exception ex) when (ex is WebSocketException or OperationCanceledException)
        {
            connection.Socket.Abort();
        }
    }

    private sealed class Connection(WebSocket socket)
    {
        public WebSocket Socket { get; } = socket;
        public Channel<byte[]> Outbox { get; } = Channel.CreateUnbounded<byte[]>(new() { SingleReader = true });
        public byte[]? LastAwareness { get; set; }

        // The Yjs client ID of this connection (from its first awareness message) and its latest awareness clock.
        public ulong? ClientId { get; set; }
        public ulong AwarenessClock { get; set; }

        public void Send(byte[] message) => Outbox.Writer.TryWrite(message);
    }

    /// <summary>
    /// Awareness updates (y-protocols) are encoded as varUint(count) followed by count entries of
    /// varUint(clientID), varUint(clock), varString(JSON state).
    /// </summary>
    private static class AwarenessEncoding
    {
        public static List<(ulong ClientId, ulong Clock)> ReadEntries(ReadOnlySpan<byte> data)
        {
            var entries = new List<(ulong, ulong)>();
            var position = 0;
            var count = ReadVarUInt(data, ref position);
            for (ulong i = 0; i < count; i++)
            {
                var clientId = ReadVarUInt(data, ref position);
                var clock = ReadVarUInt(data, ref position);
                position += checked((int)ReadVarUInt(data, ref position));
                entries.Add((clientId, clock));
            }
            return entries;
        }

        // An entry with a null state removes the client's cursor from the other editors.
        public static byte[] CreateRemoval(ulong clientId, ulong clock)
        {
            var message = new List<byte> { (byte)MessageType.Awareness };
            WriteVarUInt(message, 1);
            WriteVarUInt(message, clientId);
            WriteVarUInt(message, clock);
            WriteVarUInt(message, 4);
            message.AddRange("null"u8);
            return [.. message];
        }

        private static ulong ReadVarUInt(ReadOnlySpan<byte> data, ref int position)
        {
            ulong value = 0;
            for (var shift = 0; shift < 64; shift += 7)
            {
                var b = data[position++];
                value |= (ulong)(b & 0x7F) << shift;
                if (b < 0x80)
                {
                    return value;
                }
            }
            throw new InvalidDataException("Invalid varUint.");
        }

        private static void WriteVarUInt(List<byte> buffer, ulong value)
        {
            while (value > 0x7F)
            {
                buffer.Add((byte)(0x80 | (value & 0x7F)));
                value >>= 7;
            }
            buffer.Add((byte)value);
        }
    }

    private sealed class Room
    {
        private readonly Lock gate = new();
        private readonly List<Connection> connections = [];
        private readonly List<byte[]> updates = [];
        private Connection? seeder;
        private bool seeded;
        private Connection? compactionTarget;
        private int compactedUpdateCount;

        public void Join(Connection connection)
        {
            lock (gate)
            {
                connections.Add(connection);
                foreach (var update in updates)
                {
                    connection.Send(update);
                }
                foreach (var other in connections)
                {
                    if (other != connection && other.LastAwareness is { } awareness)
                    {
                        connection.Send(awareness);
                    }
                }

                // The first client of an empty room fills it with its initial editor content.
                var shouldSeed = !seeded && updates.Count == 0;
                if (shouldSeed)
                {
                    seeded = true;
                    seeder = connection;
                }
                connection.Send([(byte)MessageType.Synced, shouldSeed ? (byte)1 : (byte)0]);
            }
        }

        public void Leave(Connection connection)
        {
            lock (gate)
            {
                connections.Remove(connection);
                if (connection.ClientId is { } clientId)
                {
                    // Remove the cursor immediately, even if the client could not say goodbye (crash, lost network).
                    Broadcast(connection, AwarenessEncoding.CreateRemoval(clientId, connection.AwarenessClock + 1));
                }
                if (compactionTarget == connection)
                {
                    compactionTarget = null;
                }
                if (seeder == connection)
                {
                    // Let the next client seed if this one left before sending any content.
                    seeder = null;
                    seeded = updates.Count > 0;
                }
            }
        }

        public void Handle(Connection sender, byte[] message)
        {
            if (message.Length < 2)
            {
                return;
            }

            lock (gate)
            {
                switch ((MessageType)message[0])
                {
                    case MessageType.Update:
                        updates.Add(message);
                        seeded = true;
                        Broadcast(sender, message);
                        RequestCompactionIfNeeded(sender);
                        break;

                    case MessageType.Awareness:
                        if (!TrackAwareness(sender, message))
                        {
                            break;
                        }
                        sender.LastAwareness = message;
                        Broadcast(sender, message);
                        break;

                    case MessageType.Compact when compactionTarget == sender:
                        // Every update stored before the request reached the sender before the request itself,
                        // so the snapshot contains them. Updates stored afterwards are kept as they are.
                        message[0] = (byte)MessageType.Update;
                        updates.RemoveRange(0, compactedUpdateCount);
                        updates.Insert(0, message);
                        compactionTarget = null;
                        break;
                }
            }
        }

        private static bool TrackAwareness(Connection sender, byte[] message)
        {
            List<(ulong ClientId, ulong Clock)> entries;
            try
            {
                entries = AwarenessEncoding.ReadEntries(message.AsSpan(1));
            }
            catch (Exception ex) when (ex is IndexOutOfRangeException or InvalidDataException or OverflowException)
            {
                return false;
            }

            sender.ClientId ??= entries.Count > 0 ? entries[0].ClientId : null;
            foreach (var (clientId, clock) in entries)
            {
                if (clientId == sender.ClientId)
                {
                    sender.AwarenessClock = clock;
                }
            }
            return true;
        }

        private void Broadcast(Connection sender, byte[] message)
        {
            foreach (var connection in connections)
            {
                if (connection != sender)
                {
                    connection.Send(message);
                }
            }
        }

        private void RequestCompactionIfNeeded(Connection sender)
        {
            if (compactionTarget is null && updates.Count >= CompactionThreshold)
            {
                compactionTarget = sender;
                compactedUpdateCount = updates.Count;
                sender.Send([(byte)MessageType.CompactRequest]);
            }
        }
    }
}

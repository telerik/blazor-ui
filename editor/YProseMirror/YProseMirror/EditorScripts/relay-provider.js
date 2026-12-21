import * as Y from "yjs";
import * as awarenessProtocol from "y-protocols/awareness";

// Message types of the relay protocol. Must match Services/YjsRelay.cs.
const MessageType = Object.freeze({
    Update: 0,          // both directions: Yjs document update
    Awareness: 1,       // both directions: y-protocols awareness update (cursors, user names)
    Synced: 2,          // server -> client: all stored updates were sent. Payload [1] = client should seed the document.
    CompactRequest: 3,  // server -> client: reply with a full-state snapshot
    Compact: 4          // client -> server: full-state snapshot that replaces the stored updates
});

/**
 * Connects a Y.Doc to the ASP.NET Core relay endpoint over a WebSocket and reconnects automatically.
 */
export class RelayProvider {
    constructor(url, doc) {
        this.url = url;
        this.doc = doc;
        this.awareness = new awarenessProtocol.Awareness(doc);
        this.synced = false;
        this.seedRequested = false;
        this.destroyed = false;
        this._ws = null;
        this._retries = 0;
        this._reconnectTimer = null;
        this._syncedHandlers = new Set();

        this._onDocUpdate = (update, origin) => {
            if (origin !== this) {
                this._send(MessageType.Update, update);
            }
        };
        this._onAwarenessUpdate = ({ added, updated, removed }, origin) => {
            if (origin !== this) {
                const changed = added.concat(updated, removed);
                this._send(MessageType.Awareness, awarenessProtocol.encodeAwarenessUpdate(this.awareness, changed));
            }
        };
        this._onPageHide = () => {
            awarenessProtocol.removeAwarenessStates(this.awareness, [this.doc.clientID], "page hide");
        };

        doc.on("update", this._onDocUpdate);
        this.awareness.on("update", this._onAwarenessUpdate);
        window.addEventListener("pagehide", this._onPageHide);
        this._connect();
    }

    onSynced(handler) {
        this._syncedHandlers.add(handler);
        return () => this._syncedHandlers.delete(handler);
    }

    destroy() {
        if (this.destroyed) {
            return;
        }
        this._onPageHide();
        this.destroyed = true;
        clearTimeout(this._reconnectTimer);
        window.removeEventListener("pagehide", this._onPageHide);
        this.doc.off("update", this._onDocUpdate);
        this.awareness.off("update", this._onAwarenessUpdate);
        this.awareness.destroy();
        this._ws?.close();
        this._syncedHandlers.clear();
    }

    _connect() {
        const ws = new WebSocket(this.url);
        ws.binaryType = "arraybuffer";
        ws.onmessage = (e) => this._receive(new Uint8Array(e.data));
        ws.onclose = () => {
            this._ws = null;
            this.synced = false;
            const remoteClients = [...this.awareness.getStates().keys()].filter((id) => id !== this.doc.clientID);
            awarenessProtocol.removeAwarenessStates(this.awareness, remoteClients, this);
            if (!this.destroyed) {
                const delay = Math.min(1000 * 2 ** this._retries++, 10000);
                this._reconnectTimer = setTimeout(() => this._connect(), delay);
            }
        };
        this._ws = ws;
    }

    _receive(message) {
        const payload = message.subarray(1);
        switch (message[0]) {
            case MessageType.Update:
                Y.applyUpdate(this.doc, payload, this);
                break;
            case MessageType.Awareness:
                awarenessProtocol.applyAwarenessUpdate(this.awareness, payload, this);
                break;
            case MessageType.Synced:
                this._retries = 0;
                this.synced = true;
                this.seedRequested = payload[0] === 1;
                // Push edits made while disconnected (Yjs ignores what the server already has) and our presence.
                if (this.doc.store.clients.size > 0) {
                    this._send(MessageType.Update, Y.encodeStateAsUpdate(this.doc));
                }
                if (this.awareness.getLocalState() !== null) {
                    this._send(MessageType.Awareness, awarenessProtocol.encodeAwarenessUpdate(this.awareness, [this.doc.clientID]));
                }
                this._syncedHandlers.forEach((handler) => handler());
                break;
            case MessageType.CompactRequest:
                this._send(MessageType.Compact, Y.encodeStateAsUpdate(this.doc));
                break;
        }
    }

    _send(type, payload) {
        if (this._ws?.readyState !== WebSocket.OPEN) {
            return;
        }
        const message = new Uint8Array(payload.length + 1);
        message[0] = type;
        message.set(payload, 1);
        this._ws.send(message);
    }
}

import * as Y from "yjs";
import { ySyncPlugin, yCursorPlugin, yUndoPlugin, undo, redo } from "y-prosemirror";
import { Plugin, PluginKey } from "prosemirror-state";
import { RelayProvider } from "./relay-provider.js";

// Kendo theme color names. Each one maps to the --kendo-color-{name} and --kendo-color-on-{name} CSS variables.
const themeColors = ["primary", "secondary", "tertiary", "success", "warning", "error", "info", "inverse"];
const rxThemeColor = /^[a-z-]+$/;

// One shared Y.Doc + connection per room, reused when the editor re-creates its plugin views.
const sessions = new Map();

function defaultUrl(room) {
    const url = new URL(`yjs/${encodeURIComponent(room)}`, document.baseURI);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    return url.href;
}

// The same name always gets the same cursor color.
function themeColorFor(name) {
    let hash = 0;
    for (const char of name) {
        hash = (hash * 31 + char.codePointAt(0)) >>> 0;
    }
    return themeColors[hash % themeColors.length];
}

// The theme color comes from another user's awareness state, so only accept a plain name before using it in a style.
function themeColorOf(user) {
    return rxThemeColor.test(user.themeColor ?? "") ? user.themeColor : "inverse";
}

// Like y-prosemirror's defaultCursorBuilder, but styled with the Kendo theme colors and with a <span> label,
// because the cursor is rendered inside paragraphs, where a <div> is not valid.
// y-prosemirror only accepts 6-digit hex in user.color, so the theme color is passed as user.themeColor instead.
function cursorBuilder(user) {
    const color = themeColorOf(user);
    const cursor = document.createElement("span");
    cursor.classList.add("ProseMirror-yjs-cursor");
    cursor.style.borderColor = `var(--kendo-color-${color})`;
    const label = document.createElement("span");
    label.classList.add("ProseMirror-yjs-cursor-label");
    label.style.backgroundColor = `var(--kendo-color-${color})`;
    label.style.color = `var(--kendo-color-on-${color})`;
    label.textContent = user.name;
    cursor.append("\u2060", label, "\u2060");
    return cursor;
}

function selectionBuilder(user) {
    return {
        style: `background-color: color-mix(in srgb, var(--kendo-color-${themeColorOf(user)}) 45%, transparent)`,
        class: "ProseMirror-yjs-selection"
    };
}

function getSession(room, url) {
    let session = sessions.get(room);
    if (!session) {
        const doc = new Y.Doc();
        const provider = new RelayProvider(url, doc);
        session = { room, doc, provider, fragment: doc.getXmlFragment("prosemirror"), views: 0 };
        sessions.set(room, session);
    }
    return session;
}

function releaseSession(session) {
    // ProseMirror destroys and re-creates all plugin views on state.reconfigure(),
    // so only tear the connection down if no view picked the session up again.
    setTimeout(() => {
        if (session.views === 0 && sessions.get(session.room) === session) {
            sessions.delete(session.room);
            session.provider.destroy();
            session.doc.destroy();
        }
    });
}

/**
 * Keeps the session alive while an editor uses it and seeds an empty shared document with the
 * editor's initial content (the TelerikEditor Value). It must run before ySyncPlugin, which
 * replaces the editor content with the (possibly still empty) shared document on init.
 */
function sessionPlugin(session) {
    return new Plugin({
        key: new PluginKey("y-session"),
        view: (view) => {
            const initialDoc = view.state.doc;
            let destroyed = false;
            session.views++;

            const trySeed = () => {
                const { provider, fragment } = session;
                if (destroyed || !provider.seedRequested) {
                    return;
                }
                provider.seedRequested = false;
                if (fragment.length === 0 && !initialDoc.eq(initialDoc.type.createAndFill())) {
                    const tr = view.state.tr
                        .replaceWith(0, view.state.doc.content.size, initialDoc.content)
                        .setMeta("addToHistory", false);
                    view.dispatch(tr);
                }
            };
            const unsubscribe = session.provider.onSynced(trySeed);
            setTimeout(trySeed);

            return {
                destroy: () => {
                    destroyed = true;
                    unsubscribe();
                    session.views--;
                    releaseSession(session);
                }
            };
        }
    });
}

/**
 * Builds the TelerikEditor plugin list with y-prosemirror collaboration.
 * @param {any} args The argument the TelerikEditor passes to its Plugins provider.
 * @param {{ room?: string, url?: string, user?: { name: string, themeColor?: string } }} [options]
 *   user: shown next to this user's cursor in the other editors. themeColor is a Kendo theme color name,
 *   for example "success" or "primary". It is picked from the name if not set.
 */
export function createPlugins(args, options = {}) {
    const room = options.room ?? "default";
    const session = getSession(room, options.url ?? defaultUrl(room));

    const awareness = session.provider.awareness;
    if (options.user?.name) {
        awareness.setLocalStateField("user", { themeColor: themeColorFor(options.user.name), ...options.user });
    }
    const schema = args.getSchema();

    // Yjs keeps its own undo stack (yUndoPlugin), so the editor's prosemirror-history plugin is dropped.
    const editorPlugins = args.getPlugins(schema).filter((plugin) => !plugin.key.startsWith("history$"));

    return [
        sessionPlugin(session),
        ySyncPlugin(session.fragment),
        yCursorPlugin(awareness, { cursorBuilder, selectionBuilder }),
        yUndoPlugin(),
        args.ProseMirror.keymap({ "Mod-z": undo, "Mod-y": redo, "Mod-Shift-z": redo }),
        ...editorPlugins
    ];
}

/* global __editorArgs */
// Re-exports the TelerikEditor's own ProseMirror classes in place of prosemirror-state,
// prosemirror-view and prosemirror-model (see build.mjs). `args.ProseMirror` does not expose
// every class y-prosemirror needs, so the remaining ones are taken from real instances.

const pm = __editorArgs.ProseMirror;
const schema = __editorArgs.getSchema();
const doc = schema.topNodeType.createAndFill();
const state = pm.EditorState.create({ schema, doc });

export const { EditorState, Plugin, PluginKey, Transaction, EditorView, Decoration, DecorationSet, Schema, Mark } = pm;

export const Node = doc.constructor;
export const Fragment = doc.content.constructor;
export const Slice = doc.slice(0).constructor;

export const TextSelection = state.selection.constructor;
export const Selection = Object.getPrototypeOf(TextSelection);
export const AllSelection = Selection.fromJSON(doc, { type: "all" }).constructor;
export const NodeSelection = Selection.fromJSON(doc, { type: "node", anchor: 0 }).constructor;

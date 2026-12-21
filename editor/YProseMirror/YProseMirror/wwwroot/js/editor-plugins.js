// Plugins provider for the collaborative TelerikEditor on the Home page.
// YProseMirror.plugins() comes from yprosemirror.bundle.js (built from EditorScripts/ with "npm run build").
// Every editor that uses the same room edits the same shared document.
window.collaborativeEditor = {
    user: null,
    // Called by Home.razor before the Editor renders. Other users see this name next to the user's cursor.
    setUser(name) {
        this.user = { name };
    }
};

window.collaborativeEditorPlugins = (args) =>
    window.YProseMirror.plugins(args, { room: "home", user: window.collaborativeEditor.user ?? undefined });

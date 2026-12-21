import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const shim = fileURLToPath(new URL("./prosemirror-shim.js", import.meta.url));

// y-prosemirror imports prosemirror-state/view/model. The TelerikEditor ships its own bundled
// ProseMirror, and mixing two copies breaks plugin keys and instanceof checks. All
// prosemirror-* imports are therefore redirected to a shim that re-exports the editor's classes.
const useEditorProseMirror = {
    name: "use-editor-prosemirror",
    setup(b) {
        b.onResolve({ filter: /^prosemirror-(state|view|model)$/ }, () => ({ path: shim }));
    }
};

// The shim needs the editor's ProseMirror classes while the modules evaluate (y-prosemirror
// creates PluginKeys at module level), so the whole bundle is wrapped in a factory that runs
// the first time the editor calls the plugins provider. `__editorArgs` is the factory argument.
await build({
    entryPoints: [fileURLToPath(new URL("./index.js", import.meta.url))],
    outfile: fileURLToPath(new URL("../wwwroot/js/yprosemirror.bundle.js", import.meta.url)),
    bundle: true,
    format: "iife",
    globalName: "__yProseMirror",
    target: "es2020",
    minify: true,
    sourcemap: true,
    plugins: [useEditorProseMirror],
    banner: { js: "(() => {\nconst __createYProseMirror = (__editorArgs) => {" },
    footer: {
        js: [
            "return __yProseMirror;",
            "};",
            "let __instance = null;",
            "window.YProseMirror = {",
            "  plugins: (args, options) => (__instance ??= __createYProseMirror(args)).createPlugins(args, options)",
            "};",
            "})();"
        ].join("\n")
    }
});

console.log("Built wwwroot/js/yprosemirror.bundle.js");

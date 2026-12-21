# Collaborative Telerik Editor for Blazor with y-prosemirror

This Telerik Blazor Web App lets multiple users edit the same HTML content in the [Telerik UI for Blazor Editor](https://www.telerik.com/blazor-ui/documentation/components/editor/overview) at the same time. It adds [y-prosemirror](https://github.com/yjs/y-prosemirror) to the Editor as a ProseMirror plugin, so edits are merged in real time and each user's cursor and selection are shown with their name.

Open the Home page (`/`) in several browser windows to try it out.

## How the Integration Works

The Telerik Editor is built on [ProseMirror](https://prosemirror.net). Its `Plugins` parameter takes the name of a JavaScript function that returns the list of ProseMirror plugins the Editor uses. See [Telerik Editor for Blazor - ProseMirror Plugins](https://www.telerik.com/blazor-ui/documentation/components/editor/prosemirror-plugins).

```razor
<TelerikEditor @bind-Value="@EditorValue"
               EditMode="@EditorEditMode.Div"
               Plugins="collaborativeEditorPlugins" />
```

`collaborativeEditorPlugins` (in `wwwroot/js/editor-plugins.js`) calls `YProseMirror.plugins()` from the generated bundle. That returns:

1. A session plugin that keeps the shared document connection alive while the Editor is open. It also fills an empty shared document with the Editor's initial `Value`.
2. `ySyncPlugin`, which keeps the Editor content in sync with the shared Yjs document.
3. `yCursorPlugin`, which shows other users' cursors and selections in Kendo theme colors.
4. `yUndoPlugin` and an Undo/Redo keymap (Ctrl/Cmd+Z, Ctrl/Cmd+Y, Ctrl/Cmd+Shift+Z), so that undo only reverts the current user's own changes.
5. The Editor's built-in plugins from `args.getPlugins(schema)`, except its own `history` (undo) plugin, which the Yjs undo replaces.

### Versions

The project uses **y-prosemirror 1.3.7** and **yjs 13.x**, as recommended in the [y-prosemirror README](https://github.com/yjs/y-prosemirror/tree/v1.3.7). `y-prosemirror` is pinned to exactly `1.3.7` in `package.json`.

### Using the Editor's own ProseMirror

y-prosemirror imports `prosemirror-state`, `prosemirror-view` and `prosemirror-model`. The Telerik Editor already contains its own copy of ProseMirror, and two copies in one page don't work together (for example, plugin keys and `instanceof` checks fail).

The esbuild step (`EditorScripts/build.mjs`) therefore redirects these imports to `EditorScripts/prosemirror-shim.js`. The shim re-exports the classes that the Editor passes to the plugins provider in `args.ProseMirror`. Some classes that y-prosemirror needs are not in `args.ProseMirror` (the selection classes, `Node`, `Fragment` and `Slice`), so the shim takes them from objects that the Editor's ProseMirror creates. Note that `args.ProseMirror.Node` is the browser's DOM `Node`, not ProseMirror's.

Because the shim needs the Editor's arguments, the bundle is wrapped in a function. That function runs the first time the Editor calls the plugins provider.

### Sync Server

Browsers connect to the `/yjs/{room}` WebSocket endpoint in `Program.cs`, which is handled by `Services/YjsRelay.cs`. There is no separate Node.js server. The relay doesn't need to understand the Yjs data. It:

- stores all document changes per room and sends them to new users;
- forwards document changes and cursor (awareness) updates to the other users in the room;
- lets only the first user of an empty room fill it with the Editor's initial content;
- removes a user's cursor as soon as they disconnect;
- merges the stored changes into one snapshot after 500 changes.

The browser side of the connection is `EditorScripts/relay-provider.js`. It reconnects automatically and sends edits made while offline. The message types in that file must match the `MessageType` enum in `YjsRelay.cs`.

### User Names and Colors

`Home.razor` creates a random user name and calls `collaborativeEditor.setUser()` before it renders the Editor. Other users see that name next to this user's cursor. The cursor color is a Kendo theme color (`success`, `warning`, `error`, `info` or `inverse`) picked from the name. The label text uses the matching `--kendo-color-on-*` color, so it stays readable.

## Project structure

```
YProseMirror.slnx
YProseMirror/
├── EditorScripts/                 Source of the y-prosemirror bundle (not served to browsers)
│   ├── build.mjs                  esbuild script that creates wwwroot/js/yprosemirror.bundle.js
│   ├── index.js                   YProseMirror.plugins(): builds the Editor plugin list
│   ├── prosemirror-shim.js        Uses the Editor's ProseMirror instead of a second copy
│   └── relay-provider.js          WebSocket connection to the sync server
├── Services/
│   └── YjsRelay.cs                In-memory WebSocket sync server
├── Components/
│   ├── App.razor                  Loads yprosemirror.bundle.js and editor-plugins.js
│   └── Pages/Home.razor           The collaborative TelerikEditor
├── wwwroot/
│   ├── app.css                    Remote cursor and name label styles
│   └── js/
│       ├── editor-plugins.js      Plugins provider used by the Editor (Plugins="collaborativeEditorPlugins")
│       └── yprosemirror.bundle.js Generated. Do not edit.
├── package.json                   npm dependencies (y-prosemirror, yjs, y-protocols, esbuild)
├── package-lock.json
├── Program.cs                     Registers WebSockets, YjsRelay and the /yjs/{room} endpoint
└── YProseMirror.csproj            Builds the JS bundle as part of dotnet build
```

npm commands must be run in the `YProseMirror/` project folder, where `package.json` is.

## Running the App

### Prerequisites

- **.NET 11 SDK** (the project targets `net11.0`).
- **Node.js 18 or later** with npm. The project was tested with Node.js 24. `npm` must be on the `PATH`, because `dotnet build` runs it.
- **Access to Telerik UI for Blazor.** The `Telerik.UI.for.Blazor` package comes from the Telerik NuGet feed, and the app needs a Telerik license key. See [Telerik UI for Blazor - Getting Started](https://www.telerik.com/blazor-ui/documentation/getting-started/what-you-need) for setting up the NuGet feed and the license key.

### Steps

1. Restore and build from the solution folder:

   ```sh
   dotnet build
   ```

   The build installs the npm packages (`npm ci`) if `node_modules` is missing, and runs `npm run build` whenever files in `EditorScripts/` or `package.json` have changed. To build only the bundle, run `npm ci` and `npm run build` in the `YProseMirror/` folder.
1. Run the app:

   ```sh
   dotnet run --project YProseMirror
   ```

   It listens on `http://localhost:5126`, or also `https://localhost:7207` with the `https` launch profile.
1. Open the Home page in two or more browser windows and edit the text.

### Notes

- The `csproj` uses `Version="*"` for `Telerik.UI.for.Blazor`. The shim relies on what the Editor passes to the plugins provider, so retest the collaboration after Telerik updates, or pin the version.
- If you copy the project, `node_modules` doesn't need to be copied. `yprosemirror.bundle.js` and its `.map` file are generated too, but `dotnet build` only creates them when `EditorScripts/` or `package.json` is newer. To be safe, copy them or delete them so they are rebuilt.
- When running outside the `Development` environment without publishing (`dotnet run` with another environment), static files fail to load. That is standard ASP.NET Core static web assets behavior. Use `dotnet publish` for other environments.

## Limitations

- Documents are kept only in server memory. They are lost when the app restarts, and the server can't be scaled out to multiple instances without adding storage or a shared backplane.
- The `/yjs/{room}` endpoint has no authentication or authorization.
- All Home page editors share one room (`"home"`). Pass another `room` to `YProseMirror.plugins()` for separate documents.
- The cursor styles are in `app.css`, so they only work with `EditMode="@EditorEditMode.Div"`. `Iframe` mode would need them added inside the iframe.
- The Editor's `Value` only fills an empty shared document. After that, the shared document is the source of truth, and changing `Value` from C# won't reach other users in a reliable way.

## Resources

- [Telerik Editor for Blazor - ProseMirror Plugins](https://www.telerik.com/blazor-ui/documentation/components/editor/prosemirror-plugins)
- [Telerik Editor for Blazor - ProseMirror Schema](https://www.telerik.com/blazor-ui/documentation/components/editor/prosemirror-schema/overview)
- [y-prosemirror 1.3.7](https://github.com/yjs/y-prosemirror/tree/v1.3.7)
- [Yjs documentation](https://docs.yjs.dev)
- [ProseMirror](https://prosemirror.net)

using YProseMirror.Services;
using YProseMirror.Components;

var builder = WebApplication.CreateBuilder(args);

// Add services to the container.
builder.Services.AddRazorComponents()
    .AddInteractiveServerComponents();

builder.Services.AddTelerikBlazor();
builder.Services.AddSingleton<YjsRelay>();

var app = builder.Build();

// Configure the HTTP request pipeline.
if (!app.Environment.IsDevelopment())
{
    app.UseExceptionHandler("/Error", createScopeForErrors: true);
    // The default HSTS value is 30 days. You may want to change this for production scenarios, see https://aka.ms/aspnetcore-hsts.
    app.UseHsts();
}
app.UseStatusCodePagesWithReExecute("/not-found", createScopeForStatusCodePages: true);
app.UseHttpsRedirection();
app.UseWebSockets();

app.MapStaticAssets();

// Yjs sync endpoint used by the y-prosemirror TelerikEditor plugin (EditorScripts/relay-provider.js).
app.Map("/yjs/{room:regex(^[\\w-]{{1,100}}$)}", async (HttpContext context, string room, YjsRelay relay) =>
{
    if (!context.WebSockets.IsWebSocketRequest)
    {
        return Results.BadRequest();
    }
    using var socket = await context.WebSockets.AcceptWebSocketAsync();
    await relay.HandleAsync(room, socket, context.RequestAborted);
    return Results.Empty;
});
app.MapRazorComponents<App>()
    .AddInteractiveServerRenderMode();

app.Run();

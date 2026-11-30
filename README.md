# penpot-mcp-keeper

Keeps one [Penpot](https://penpot.app) tab open in a headless browser, with Penpot's MCP plugin connected, so AI
agents (Claude Code, Claude Desktop, any MCP client) can design in a self-hosted Penpot without anyone keeping a
browser window open.

## Why

Penpot's MCP server does not change designs by itself: every tool call runs inside the Penpot web app, through the
MCP plugin of an open, connected tab. Close the tab, or let the browser suspend it, and the agents' tools stop
working. This keeper is that tab, as a background service:

- it signs in once (you do that, in a visible window) and keeps Penpot's sign-in itself (Penpot's cookie lasts only
  as long as a browser stays open, so the keeper saves it and restores it when it starts);
- it opens your design file with no window, makes sure the toolbar's **MCP** button says *MCP connected*, and
  checks again every minute, reconnecting or reloading the file when the connection drops;
- background throttling is off for its browser, so Penpot keeps answering while nobody looks at it;
- on macOS it installs as a login service (launchd) that starts it at login and restarts it if it stops.

Tested with Penpot 2.18 (self-hosted with Docker Compose and `enable-mcp`) and Playwright 1.65 on macOS.

## Use

```sh
npm install                 # Playwright (and `npx playwright install chromium` if you have no Chromium yet)
node keeper.mjs --login     # a window opens: sign in to Penpot; open a file, or it makes one named "Agents"
node keeper.mjs --probe     # no window: opens the file and says whether MCP is connected (writes probe.png)
./install.sh                # macOS: run it at login, keep it running (log: keeper.log)
```

`PENPOT_URL` sets Penpot's address; otherwise `penpotUrl` in `state.json`, else `http://localhost:9001`. Behind a proxy
that needs a key (DropBox's), the key file in `PENPOT_PROXY_KEY_FILE` is sent as the `dropbox_penpot_key` cookie.
While it runs, `POST http://127.0.0.1:9011/open {"fileId", "teamId"}` switches its tab to another file and answers
once MCP is connected there (one switch at a time). To stop the service:
`launchctl bootout gui/$(id -u)/dev.penpot-mcp-keeper`.

## Connect an agent

Each person makes their own MCP key in Penpot (**Your account → Integrations → MCP Server**), then registers the
server with their client, for example Claude Code:

```sh
claude mcp add penpot -s user -t http "http://localhost:9001/mcp/stream?userToken=YOUR_MCP_KEY"
```

The keeper does not need the key: it holds the tab the tools run in. Tool calls act on the file the keeper has open,
as the Penpot user who signed in to the keeper.

## What stays private

`profile/` (the browser profile), `session.json` (Penpot's sign-in cookies, mode 600), `state.json` (the file's
address) and the logs and screenshots are git-ignored. Anyone who can read `session.json` can act as you in Penpot:
keep the folder yours.

## Licence

MIT

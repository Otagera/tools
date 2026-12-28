# Tools

Small personal utilities in one app, at `tools.otagera.xyz`, so each new need
doesn't become another app. Anything with its own domain (money, comics, TV)
stays in its own app; this holds small, general tools, and links out to the
rest from the home page (`src/lib/apps.ts`).

Same stack as Kudi and Couch: TanStack Start + React 19 + Tailwind 4 + Nitro,
Node 24, `node:sqlite`, passkey sign-in with a setup code, Biome, the node
test runner, deployed through `Otagera/workflows`.

## Drop

Send text, links and files between the Android phone and the Mac.

- **Android:** install Tools (Chrome menu → *Add to Home screen*), then
  *Share → Tools* from any app. Text arrives at once; files upload in chunks
  with a progress bar. Turn on notifications in Settings to hear when the Mac
  sends something.
- **Mac, browser:** `/drop`. Type and ⌘↵, drag files onto the page, or paste
  a screenshot with ⌘V. *Send clipboard* sends whatever is copied.
- **Mac, terminal:** `bin/tools.mjs` (node builtins only, no install).

  ```sh
  ln -s "$PWD/bin/tools.mjs" ~/.local/bin/tools
  tools login              # token from Settings → Mac command line; kept in the keychain
  tools push photo.jpg     # files
  tools push               # the clipboard
  echo hi | tools push     # stdin
  tools pull               # newest item: text → clipboard, file → ~/Downloads
  tools ls
  ```

### Storage

Everything lives on the Hetzner volume on lumina-1
(`/mnt/HC_Volume_106816620/tools`), never the root disk, which is always
nearly full. The volume is shared with the comics cache, which budgets 80% of
it, so Tools has a hard quota:

| | |
| --- | --- |
| Text | kept until deleted |
| Files | kept `TOOLS_FILE_DAYS` (7) days, then the bytes are deleted; the row stays as history |
| Pinned files | never expire; they count against the quota |
| Quota | `TOOLS_QUOTA_MB` (3 GB), files plus uploads in progress. An upload that wouldn't fit is refused |
| Largest file | `TOOLS_MAX_FILE_MB` (2 GB) |

If the quota gets tight, Hetzner volumes grow live (resize, then `resize2fs`);
they can't shrink.

Uploads are chunked (8 MB) because Traefik v3 cuts any single request off
after 60 seconds. Maintenance runs every 30 minutes in-process (and after
each upload): `docker exec <container> node src/server/cli.ts maintenance`
runs it by hand.

## Links

Bookmarks you can find again: every saved page is fetched once and its
readable text indexed (SQLite FTS5, with stemming), so search matches what
the page *said*, not just its title.

- **Android:** *Share → Tools* on a link opens a choice: *Send to Mac* (Drop)
  or *Save link*, with an optional note. Files and plain text still go
  straight to Drop.
- **Mac, Chrome:** Settings has a *Save to Tools* button to drag to the
  bookmarks bar, and the address-bar shortcut (`l <words>` →
  `/links?q=%s`).
- **From Drop:** *Save link* on any link.
- **Terminal:** `tools save <url> [-n note] [-t tag,tag]`, `tools find <words>`,
  `tools import-bookmarks` (Chrome's bookmarks; folders become tags,
  original dates kept).

Saving the same URL again (tracking params ignored) merges the note and
tags. Pages behind logins or bot walls save without text. The server only
fetches public addresses: every hop, redirects included, is checked against
private and link-local ranges, so a saved URL can't reach lumina-1's own
network.

## Research

Working out where to buy something. Each thing you're buying is a folder on
the Research canvas (`/research`); open it and its sources sit on a canvas
of their own as cards: the page's picture, its total, what the offer is and
who added it (you or Claude). The cheapest gets a teal ring, and a summary
card shows the cheapest total, where, and the range. Drag the background to
pan, ⌘-scroll or pinch to zoom, drag cards to arrange them; arrow keys nudge
a focused card.

- **Sources are links.** Adding one saves the page in Links as usual, so its
  text is searchable; the price lives on the source, so one page can be
  priced in two folders. Deleting a folder leaves its links saved.
- **Prices are naira** (kept in kobo), with an extra for delivery, framing
  or customs. A foreign price is converted by whoever types it; the original
  can go in *What it is*. No exchange rates yet.
- **Bought or dropped** folders move to their own greyed row under the rest;
  *Reopen* puts them back.
- **Claude** fills folders through the connector (`research_add_source`).
  *Ask Claude to find more* opens a chat that starts the search.

Not yet: groups and notes on the canvas, the Kudi link and *Send cheapest to
Kudi*, exchange rates, a phone layout of its own, reading prices off pages.

## MCP (Claude)

`/mcp` exposes Links and Drop to Claude or any MCP client (Streamable HTTP,
stateless).

- **Claude apps (desktop, web, phone):** add `https://tools.otagera.xyz/mcp`
  as a custom connector. The app registers itself, opens a consent page
  (sign in with your passkey if needed), and you press *Allow*. Connected
  apps are listed in *Settings → Connected apps*, where you can disconnect
  them.
- **Claude Code:** the same URL works (it signs in the same way), or skip
  OAuth with a CLI token:

      claude mcp add -s user --transport http tools https://tools.otagera.xyz/mcp \
        --header "Authorization: Bearer tl_..."

Tools: `links_search`, `links_get` (with the saved page text, 25k characters
at a time), `links_save`, `drop_list`, `drop_get` (images up to 3 MB and
small text files come back inline), `drop_send_text` (notifies the phone), `research_list`,
`research_add_source` (a page and its naira price into a folder, by id or
name; marked as added by Claude).
Nothing deletes or pins, and files aren't uploaded this way: use
`tools push`.

OAuth details: dynamic client registration (public clients only), PKCE
S256 required, access tokens last an hour and open `/mcp` only, refresh
tokens rotate and last 60 days from last use. Clients that register but are
never approved are forgotten after a day.

## Develop

```sh
npm install
npm run dev              # http://localhost:3000, auth off without TOOLS_SETUP_CODE
npm test && npm run typecheck && npm run check
```

## Deploy

```sh
cp .env.example .env.production   # fill in TOOLS_SETUP_CODE etc.
new-app create Otagera/tools --env .env.production --compose docker-compose.yml
git push
```

Then on lumina-1: `mkdir -p /mnt/HC_Volume_106816620/tools`. If the repo is
private, the host also needs a GHCR login for the image (see workflows' README).
After deploying, check `curl -s -o /dev/null -w '%{http_code}' https://tools.otagera.xyz/api/items`
returns **401**.

Maintenance CLI in the container: `node src/server/cli.ts status | maintenance |
backup <file> | passkeys list|reset | token <name>`.

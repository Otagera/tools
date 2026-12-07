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

# Tools for Mac

Drop in the menu bar, and a box that finds or saves links (⌃⌥Space).
`tools-client` talks to Tools and has no UI;
`tools-app` is the app, built with [Rune](https://github.com/anomalyco/rune).

```sh
./install.sh            # build, sign, put in ~/Applications, open
cargo test              # quick tests
./test-real-server.sh   # the client against a private copy of Tools
```

- **Signing** uses a self-signed certificate called "Tools Local Signing" in
  the login keychain (or `TOOLS_SIGNING_IDENTITY`). Signing with the same one
  each time is what lets macOS keep the app's permissions.
- **Notifications** don't work from a temporary folder, so run it from
  `~/Applications`.
- **The token** is in the keychain as `xyz.otagera.tools`, separate from the
  `tools` command's. Make one in Tools under Settings → Mac command line.
- **Another server:** set `TOOLS_URL`, `TOOLS_TOKEN` and `TOOLS_APP_DATA`
  (a folder) and run the program directly.
- **Checking the layout** without opening a window:
  `cargo run -p tools-app --features snapshots -- --snap out.png --scene sending --theme light`.
  Scenes are in `tools-app/src/snapshots.rs`. Glass shows as flat grey.
- **Rune is pre-release**, so it's pinned to one commit in
  `tools-app/Cargo.toml`.

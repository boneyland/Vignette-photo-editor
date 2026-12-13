# Driving Vignette from an AI agent

Vignette's editing tools can be used by any AI agent that supports MCP or WebMCP. The editor runs in your browser
as usual, and you can watch each edit happen and undo it from History.

```
Claude Code / any MCP client ── stdio ── webmcp-local-relay ── WebSocket (127.0.0.1:9333) ── editor tab (WebMCP tools)
```

This only switches on when the page is served from `localhost`. The copy on claude.ai is unchanged.

## Set up once

Requirements: Node 18 or later, and Firefox, Chrome, Edge, Opera or another Chromium browser.

1. Start the local server. It shares one photos folder (read only) and one exports folder (write only, never overwrites):

   ```
   node serve.mjs --photos ~/Pictures/to-edit --exports ~/Pictures/edited
   ```

   Without the flags it uses `./photos` and `./exports` in this folder.

   The editor's Library lists the photos folder too (in the Folders sidebar). Photos you add to it appear when you
   come back to the tab, or press Rescan, and photos you delete from it leave the Library.

2. Open <http://localhost:8080/> and keep the tab open. It can sit in the background.

3. Add the relay to your agent. For Claude Code, run this in this folder (`--scope project` writes `.mcp.json`
   here so it travels with the repo; leave it out to keep it to yourself):

   ```
   claude mcp add --scope project vignette -- npx -y @mcp-b/webmcp-local-relay@7.0.0 --widget-origin http://localhost:8080,http://127.0.0.1:8080
   ```

   Other MCP clients take the same command and arguments in their own config.

4. Ask, for example: "List my photos, open the first one, give it a warm late-afternoon grade, show me a preview, then export it."

## Tools

| Tool | What it does |
| --- | --- |
| `list_photos` | Lists the photos in the shared photos folder |
| `open_photo` | Opens one of them (RAW files are developed) |
| `get_preview` | Returns the current edit as a JPEG the agent can see |
| `get_photo_state` | Settings, masks and tonal statistics of the render |
| `set_adjustments`, `set_tone_curve`, `set_color_mixer`, `set_color_grading`, `apply_look` | Global edits |
| `add_mask`, `select_region`, `update_mask` | Local edits (sky, subject, gradients, a selected object), including local noise and moiré removal |
| `set_geometry` | Crop aspect and straighten |
| `remove_impulse_noise` | Removes salt-and-pepper specks, dead and hot pixels (median + MAD detector; only outliers are replaced) |
| `remove_moire` | Removes colour moiré (rainbow waves on fabric, screens): colour is refitted to follow lightness, lightness is untouched. For one area, use a mask with `moire` in its adjustments |
| `remove_stripe_noise` | Removes horizontal and/or vertical stripes and banding (row and column offsets) in dark, brightened high-ISO or long-exposure shots |
| `remove_halftone` | Descreens a scan of a printed picture (magazine, book, newspaper): finds the halftone dot screen from its regular peaks in the frequency domain and removes it, and the moiré it makes, only where the screen is, so type stays sharp. Photo prints and ordinary photos have no screen and are left alone. Auto and Fix it turn it on when they find a screen |
| `export_photo` | Full-quality JPEG, PNG or WebP into the exports folder |

The relay also adds `webmcp_list_sources`, `webmcp_list_tools`, `webmcp_call_tool` and `webmcp_open_page`.

## Safety

- The server and the relay listen on 127.0.0.1 only. The server rejects requests whose Host is not localhost, which blocks DNS rebinding.
- Agents can read only the photos folder and write only to the exports folder, and only through the editor page.
- The relay accepts tools only from pages on `http://localhost:8080` (`--widget-origin`). If you change the port, change it in both places.
- The page loads its WebMCP scripts from `lib/webmcp/`, which are pinned copies of `@mcp-b/global@7.0.0` and `@mcp-b/webmcp-local-relay@7.0.0` (MIT). If you upgrade the relay CLI, replace these at the same version.

## Files

There is no build step. `index.html` holds the markup, `css/vignette.css` the styles, `js/vignette.js` the editor, `agent/vignette-webmcp.js` the WebMCP tools, and `samples/` the five sample photos (loaded by URL, so the page needs to be served, not opened as a file).

## Notes

- One editor tab at a time works best. With two tabs open, the relay adds a suffix to the tool names.
- Steps are labelled "Claude: ..." in History, because the in-app tools use the same code.
- Browsers with native WebMCP (Opera AI, Chrome with WebMCP on) can use the same tools directly, without the relay.
- Different port: `node serve.mjs --port 9000`, then open `http://localhost:9000/?relay=9333` and update `--widget-origin`.

## Test

```
npm install
npm run browsers   # once: Playwright's Chromium and Firefox
npm test
```

This runs the editor in headless Chromium and then headless Firefox (Playwright), connects an MCP client through the relay, and checks every tool in each, including that preview images come through and that an unedited full-size render keeps every pixel. `npm run test:chromium` or `npm run test:firefox` runs one browser.

`npm run test:library` checks that the Library lists the shared photos folder and picks up added and removed photos.

`npm run test:impulse` checks the impulse noise filter alone (quality and speed, no browser), and that in workers, also with one that fails, it gives the same result as in one piece.

`npm run test:descreen` checks descreen alone on synthetic scans (no browser): it finds one- and four-colour screens (also undersampled ones and a picture on a page of type), finds none on photo prints, type, tables and textures, removes the dots and leaves the type beside them as it was, and gives the same result in workers as in one piece, also with a thin last strip or a worker that fails.

`npm run test:auto` checks Auto's detectors, and that on a print Whites and Blacks put the paper on white and the ink on black, or Auto does not say so when the ink is too grey to reach it.

The suite also measures moiré and stripe removal on synthetic photos with a known clean version (colour error on the fabric, row and column stripe energy, PSNR), checks that both leave a clean photo essentially untouched, and that Before shows the untouched original whatever clean-ups are on.

- `CHROME=/path/to/chrome` or `FIREFOX=/path/to/firefox` uses an installed browser instead of Playwright's (an installed Firefox is driven over WebDriver BiDi).
- Headless Firefox needs a GPU for WebGL2. On a machine without one (CI, containers), run the browsers headed in a virtual display: `HEADED=1 xvfb-run -a npm test`. `HEADED=1` on its own shows the browser windows.

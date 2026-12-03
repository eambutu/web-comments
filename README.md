# Web Comments

Web Comments lets you save a webpage or PDF, comment on any passage, and get replies from the AI assistant you already use. The saved page fills the screen and comments live on it, in the web library and in the Chrome extension alike. Claude, ChatGPT and Gemini (the app or Gemini CLI) can connect at the same time, read a saved page with its discussion, and reply under each comment.

| Start here | What you can do |
|---|---|
| [Web library](https://web-comments-rysl.onrender.com/library) | Import public URLs and PDFs, then comment on the saved copy. |
| [Playground](https://web-comments-rysl.onrender.com/playground) | Try commenting on a sample article, and browse every shared UI component. |
| [Chrome download](https://web-comments-rysl.onrender.com/downloads/chrome-extension.zip) | Comment on the page you are viewing, including pages you can access in your signed-in browser. |

## Save a document and comment on it

1. Open the library and sign in with your Web Comments email and password. For a new account, enter the six-digit code from your confirmation email on the signup page.
2. Click or point at **My Pages** in the top left to open your pages, each shown with its site's icon. A green dot on **My Pages** means another page has a new AI reply. Click **Import a link**, paste a public article or direct PDF URL, and press Enter. The new document appears at the top with a spinner while it saves, then opens. Articles open in their saved layout, edge to edge. PDFs open with selectable text when the PDF contains a text layer.
3. Select a passage and click **Comment**, or press **C**. Type and press Enter. The passage stays highlighted with a small marker beside it. Click the marker or the highlight to reopen the thread.
4. Every comment asks for an AI reply by default, shown as **AI will reply here next time** under the last message. Click × to skip it for that thread, or **Ask AI to reply** to ask again. When an assistant replies, its name and mark appear on the reply, with **Open chat** when it shared a link to its conversation.
5. Click **Resolve** on the first message, or press **E**, to close a thread and remove its highlight. Esc or clicking away closes the card.

The top-right **Live page** opens the original URL, and **Share** copies the saved page's link. The bottom-right pill shows how many threads the page has and steps through them.

Group pages into folders with the folder button next to **Import a link**. Drag a page onto a folder, or use **Move to…** in its ⋯ menu. Folders can hold folders. Click a folder to open or close it; a closed folder shows the most urgent status inside it. Removing a folder keeps what it held and moves it up a level.

Each document in the drawer shows at most one status, with no numbers:

| Status | Meaning |
|---|---|
| Red dot | Part of the page didn't save. **Save a fresh copy** retries. |
| Gray spinner | The document is saving. |
| Green dot, bold title | An AI reply you haven't opened yet. |
| Yellow dot | A comment is waiting for an AI reply. |
| Yellow spinner | An assistant has picked up the comments and is writing. |

Hover a document and click ⋯, or right-click it, for **Open live page**, **Copy share link**, **Rename**, **Save a fresh copy** and **Remove from library**. Removing asks first. Importing the same URL again brings its comments back. Save a fresh copy re-captures the page and keeps its threads.

The library saves a private copy of each article’s layout, with the publisher’s markup, styles, fonts, images, and supported MP4 videos, or a private copy of the PDF. If the layout cannot be shown, the library shows the article’s saved text, and comments stay attached. Press play or seek using the video’s native controls. The Library loads its private copy when you scroll near the player. A figure that the publisher draws on a canvas with an inline script plays in the saved layout: the library runs only that figure's script in a separate sandboxed frame with no network access, laid over the figure. Other canvases show a placeholder that links to the original. Embedded players and streaming playlists still need the original page. Import an older source again to capture newly supported media. Public import can fail when a site requires a browser login, loads the article with JavaScript, or restricts automated downloads.

### Comment on your own text

To comment on text that isn't on the web, such as an answer from ChatGPT, Claude or Gemini, open **My Pages** and click **New text**. Write or paste Markdown on the left and check the page on the right; headings, lists, task lists, tables, code, links and math all render. The title follows the first heading until you type your own. Click **Save** (or press ⌘↵) and the text opens as a page you can select, comment on, summarize and send to your AI assistant like any import. **Edit text** at the top reopens the editor; saving makes a new version, and threads stay on the passages they quote. Linked images show their description, since a saved page keeps no outside files.

## Try the playground

Click **Select a sample passage**, then **Comment** or C. Post a comment, then click **Preview replies** to see a sample reply from Claude. Sample comments clear on reload.

Below the sample, **Components** shows every shared UI component in every state. Run `npm run test:playground` to exercise the comment flow in Chromium and compare each component with its saved screenshot in `tests/fixtures/gallery/`. Set `CHROMIUM_PATH` to use an installed browser and `PLAYGROUND_SCREENSHOTS` to save screenshots and any changed components. After an intended visual change, run `UPDATE_GALLERY=1 npm run test:playground` and commit the new screenshots. The saved screenshots come from the cloud Chromium build, so font rendering on another machine can differ.

## Annotate in Chrome

1. Download and extract the ZIP. In Chrome 120 or later, open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**, and select the folder containing `manifest.json`.
2. Open Web Comments from the toolbar. Choose **Sign up** or **Sign in in browser**. The extension opens a regular browser tab that supports password-manager autofill. When sign-in completes, return to your original tab and open the panel.
3. Select text and use the same comment controls as the library. For a PDF, choose **Open as PDF**. The viewer supports fetching the source, opening a downloaded copy for that source URL, or loading the latest saved binary. Local PDFs opened directly from a file tab require **Allow access to file URLs**. The viewer’s file picker can open a downloaded copy.

Managed Chrome installations may block unpacked extensions. The web library works without extension permissions. To update an unpacked build, replace its files, click **Reload** in `chrome://extensions`, and refresh tabs that were already open.

### Comment directly on a webpage

Right-click the extension’s toolbar icon and choose **Use in-page comments**. Select a passage and click **Comment**, or press C. The thread card is the same one the library uses, and it opens beside the passage. Click a highlight or its marker to read and reply.

Clicking the toolbar icon toggles annotations on the current tab. The toolbar menu remembers your choice of interface. **Alt+Shift+C** toggles in-page comments directly. Chrome lets you change this shortcut at `chrome://extensions/shortcuts`. Both interfaces share your account and discussions for the same URL.

This mode works on selectable text in the top-level webpage. Use the Chrome side panel and PDF viewer for PDFs. Embedded documents, canvas text and browser-internal pages have different selection or extension-access rules.

## Ask an AI assistant to reply

1. Comment as usual. Each comment waits for an AI reply unless you skipped it.
2. In Claude, ChatGPT or Gemini with Web Comments connected, paste the page's share link, or just ask it to reply to your Web Comments. Without a link, the assistant lists the pages with waiting comments.
3. The assistant reads the saved page and, the first time, writes a summary of it. The summary appears in the **Summary** tab at the top of the page, where you can select text and comment on it like on the page. **Ask for a new summary** asks for another next time. The prompt it follows (key points, anecdotes and proof points, plus background only if needed) is folded away under **Edit summary prompt** and applies to all your pages.
4. The assistant then reads the threads, marks the threads it is answering (the drawer shows a yellow spinner), and posts its replies together. Each reply shows the assistant's name.

### Draw on a canvas with your assistant

Canvases are drawings that sit in **My Pages** next to your saved pages. Click **New canvas** in the drawer, draw with the tldraw tools at the bottom, and it saves as you go. To have an assistant draw, click **Copy link for AI** at the top, paste the link to Claude, ChatGPT or Gemini, and ask for what you want, such as "turn these notes into a flowchart". The assistant reads the shapes and a picture of the canvas, then adds, moves, restyles or removes shapes. Its changes appear on your open canvas within a few seconds, and the drawer shows a green dot on a canvas an assistant changed since you last opened it. An assistant can also start a new canvas when you ask for a diagram without a link.

To let Claude draw without asking each time, set **edit_canvas** and **create_canvas** to **Always allow** too.

The server lets any app that registers with the Supabase OAuth server connect, after you approve it on a consent page that names the app. The [setup guide](docs/setup.md#connect-ai-assistants) covers the server side.

### Connect Claude

1. In Claude, open **Customize > Connectors** and choose **Add custom connector**.
2. Enter `https://web-comments-rysl.onrender.com/mcp` and keep the default, which registers automatically.
3. Sign in to Web Comments on the consent page and click **Allow**.

Free plans allow one custom connector. On Team and Enterprise, an Owner adds it. To stop Claude asking before each write, open the connector's tools and set **post_summary**, **acknowledge_threads** and **post_replies** to **Always allow**.

### Connect ChatGPT

1. Open **Settings > Apps > Advanced settings** and turn on **Developer mode**. On Business, Enterprise and Edu, a workspace admin enables Developer mode first, and only admins and owners can add apps on Business.
2. Click **Create app**, enter `https://web-comments-rysl.onrender.com/mcp` as the MCP server URL, and choose OAuth authentication.
3. Sign in to Web Comments on the consent page and click **Allow**.
4. In a chat, choose **Developer mode** from the **+** menu and select Web Comments.

ChatGPT asks before every write and can remember the approval for the current conversation only. A review takes about two approvals: one to mark the threads, one to post all replies.

### Connect Gemini

The Gemini app connects custom MCP servers as custom Connected Apps. You need a personal Google Account, to be 18 or over and in the US, to use Gemini in English, and to have Gemini History turned on.

1. On a computer, go to [gemini.google.com](https://gemini.google.com). Custom apps can only be added in the web app.
2. Click **Settings**, then **Connected Apps**. If you don't see **Connected Apps**, click **Personal Intelligence** first, then **Connected Apps**.
3. Under **Custom apps**, click **Add a custom app**.
4. Enter `https://web-comments-rysl.onrender.com/mcp` and click **Next**. Leave **Advanced features** alone: Web Comments supports Dynamic Client Registration, so no client ID or secret is needed.
5. Sign in to Web Comments on the consent page and click **Allow**.

Once connected, the app also works in the Gemini mobile app. Type **@** in a chat and pick Web Comments to make sure Gemini uses it. Gemini asks you to confirm each write.

### Connect Gemini CLI

Add the server to `~/.gemini/settings.json`:

```json
{
  "mcpServers": {
    "web-comments": {
      "httpUrl": "https://web-comments-rysl.onrender.com/mcp",
      "trust": true
    }
  }
}
```

Run `/mcp auth web-comments` and approve the consent page. `"trust": true` skips the confirmation before each tool call. Leave it out to confirm every call.

These steps follow each provider's documentation as of December 2, 2026: [Claude](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp), [ChatGPT](https://developers.openai.com/api/docs/guides/developer-mode), [Gemini](https://support.google.com/gemini/answer/17209137?co=GENIE.Platform%3DDesktop) and Gemini CLI. They have not yet been run end to end against the hosted app. `npm run mcp:check` confirms that the hosted server and Supabase advertise what these clients need.

## Build and validate

Use Node.js 22 or later and npm.

```sh
npm ci --include=dev
npm run check
npm test
```

`npm test` builds the service, website, and extension before running the local tests. The tests require no hosted accounts. See the setup guide to run the sample playground, connect a development Supabase project, or configure a hosted deployment.

- [Setup and operations](docs/setup.md) covers local development, Supabase Auth and Storage, Render, AI assistant connections, and smoke tests.
- [Architecture](docs/architecture.md) maps code entry points, snapshot storage, account boundaries, and MCP tool behavior.
- [Agent handoff](AGENTS.md) gives the first steps and verification checklist for the next agent working in this repo.

## Preview article imports locally

Generate standalone saved-layout pages and a report using the Library's importer and saved frame. The preview command needs no account or database.

```sh
npm run import:preview -- https://example.org/article https://example.org/another
npm run import:preview -- --screenshot --browser /path/to/chromium --focus 'figure:has(img)' https://example.org/article
```

Open `dist/import-previews/index.html` for the pages, screenshots, and measurements. Choose a separate directory with `--out` to keep screenshots from earlier runs. To replay a fixed capture offline, pass `--source captured.html --assets directory` with the original URL. Organize captured resources as `directory/hostname/path/to/file`. The older `--images directory` option also accepts a flat folder of same-site images.

Run `npm run test:archive` for the browser integration test. Set `CHROMIUM_PATH` to Chrome or a Chromium build with H.264 playback. The test starts the built library with local account and Storage fixtures, imports from the documents drawer, plays and seeks a saved MP4, posts a passage comment, and checks the video and highlight after reopening. It also opens a version saved by the retired Reader and checks that its comments still highlight in the saved layout, then groups documents into nested folders by menu and by drag, and renames and removes documents from the drawer by mouse, touch and keyboard.

Run `npm run test:figures` to check a script-drawn canvas figure in the saved layout. Pass `-- --archive bundle.json --screenshot figure.png --selector '#figure-id'` to check a saved bundle.

Run `npm run test:distill` to open a reduced Transformer Circuits article in the saved layout. It checks the Distill template grid, KaTeX, numbered citations and footnotes, figure SVGs with embedded images, and that citation boxes open on hover. Pass `-- --screenshot distill.png` to save one.

Run `npm run test:frame` to check publisher markup in the saved-layout frame: ids that share a name with a document property (such as `#method`), video posters, buttons, and muted autoplay loops that start playing.

### Compare saved layouts with the originals

`npm run test:visual` imports every [default case](tests/import-asset-sites.json) that has a `visual` list, opens the original page and the saved layout side by side in Chromium at 1280 × 900, scrolls both to each listed anchor, and compares the two screenshots. The score is the share of pixels in 160-pixel-wide grayscale thumbnails whose brightness differs by more than 32 of 255. A section fails above its `maxDiff` (default 0.08). Matching sections score near 0. Lost stylesheets, unrendered math, missing figures or shifted layout score well above the limit. Review the original, the difference, and the saved layout in `dist/visual/index.html`, or pass `--out directory` and URLs to run a subset. Set `CHROMIUM_PATH` when the bundled Playwright cannot find Chromium.

Each anchor is `{"selector": "#id"}`, with an optional `index` for the nth match. `hideOriginal` hides selectors on the original only, such as a cookie banner. Use `"reference": "static"` for publishers that serve automated browsers a challenge page: the reference is then the server HTML rendered with its own stylesheets and images, without scripts. Script-driven state, such as a header that shrinks on scroll or a table of contents that tracks the reader, can differ slightly.

To reproduce the standalone canvas experiment, save the [tested revision of Jiaxin Wen’s article](https://raw.githubusercontent.com/jiaxin-wen/jiaxin-wen.github.io/bb158fe7fc16273cd823f435b1a8f9b4e1af6da0/blog/reward-hacking-propensity.html) as `article.html` and run `npm run test:canvas -- --source article.html`. It writes a portable HTML demo and screenshot to `dist/canvas-preview/`. The test runs the original figure script in an isolated iframe, blocks network requests, and checks that the rollout count and canvas pixels change. The Library uses its own scriptless frame for articles and comments.

For importer changes, keep a set of representative captures. Compare the report and screenshots for each change, and add a regression assertion when a specific structure is lost. The screenshot run checks that the browser decoded every embedded image and that every saved MP4 plays.

### Find missing article assets

The default suite saves each URL’s layout and writes a report for every source, including any publisher that blocks the importer. It covers Jiaxin Wen’s reward-hacking article, OpenAI’s *An Alien Mind*, Goodfire’s *Neurons as an Interpretable Basis* and *Discovering Neuron Communities*, the persona-neurons post, and the Transformer Circuits methods paper. To run just the two research papers with screenshots, use the second command.

```sh
npm run test:assets
npm run test:assets -- --screenshot \
  'https://www.goodfire.com/research/neurons-as-an-interpretable-basis?utm_source=chatgpt.com' \
  'https://transformer-circuits.pub/2025/attribution-graphs/methods.html'
```

Open **Asset report** beside each source in `dist/import-previews/index.html`. Each row identifies the image, stylesheet, font, or media item by URL and figure, alt text, or CSS location. Expand **missing** for download errors, rejected formats, and size or time limits. **Omitted** includes canvases whose drawing script cannot be replayed. The tool inventories assets visible in the downloaded HTML and processed CSS. A publisher script can create additional content when the original page runs.

The same results appear in `report.json` for comparisons. A failed page fetch is reported once before either layout runs. Each case checks article headings. Jiaxin Wen’s case also requires Figure 2, four archived MP4s, typeset KaTeX math and margin notes. Cases can list `selectors` with a minimum count of rendered elements. Goodfire’s checks the saved SwiGLU neuron diagram by its alt text, and Transformer Circuits checks the link to its companion paper. Pasted URLs with UTM tags use the same expectations as the canonical URL. With `--screenshot`, Chromium blocks publisher requests during playback, plays each saved video, seeks to its midpoint, and reports its duration and any playback errors. Use `--focus '#vid-explainer'` with Jiaxin Wen’s article for a screenshot of the player. Screenshots also report images hidden by CSS. A missing expectation, failed layout, or browser error makes the command exit nonzero. Add `--fail-on-missing` to fail on an individual missing asset. Change the [default cases](tests/import-asset-sites.json) or use `--sites your-cases.json` to supply your own expectations.

To reproduce a browser visit, open Chrome DevTools **Network**, reload the page, scroll through its images, and export a HAR with response content. Replay it locally with the original URL. Query strings, redirects, response types, and HTTP status codes are preserved. The report distinguishes an HTTP error from a response body omitted by the recorder.

```sh
npm run test:assets -- --har visit.har https://openai.com/index/an-alien-mind/
```

You can also pass `--source captured.html --assets directory` with one original URL. The report marks missing local files as **not in capture**. Replays use the importer's file, count, and byte limits without imposing a live network deadline. The automated tests exercise failures with local fixtures. Live checks require network access to the publisher and its asset hosts.

The **Article import assets** GitHub Actions workflow runs the live cases when their list changes. Once the workflow is on the default branch, **Run workflow** accepts a single URL or the default cases. Download the `article-import-assets` artifact and open `index.html` for the reports, pages, and screenshots from that run.

## Evaluate in-page comments

The browser suite loads the unpacked extension into Chromium. It replays pinned copies of Jiaxin Wen’s reward-hacking article, PEP 8 and RFC 6266, then opens a test page with duplicate passages and a nested scroll area. It exercises posting, replying, reopening, resolving, layout changes and navigation with the shared thread card. Each case produces a full-size screenshot and a narrow-viewport screenshot.

```sh
npx --no-install playwright-core install chromium
npm run eval:inline
```

Open `dist/inline-evals/index.html` to compare the screenshots. The same directory contains `report.json` with the checks for each site. Use `--out` for a different gallery, `--browser` for an existing Chromium executable that allows unpacked extensions, and `--offline` to replay a previously populated resource cache. The In-page comments GitHub Actions workflow also publishes the gallery and an unpacked extension build.

To add a site, copy an entry from [the site list](tests/inline-sites.json). Supply the page URL, a pinned source revision, the HTML and layout assets under that revision, a selector and an exact passage. An optional comment and reply make the screenshots easier to review. Pass a separate list with `npm run eval:inline -- --sites path/to/sites.json`. Replays load only the listed assets and skip publisher scripts.

To try a live site with its own scripts and styles, use `npm run eval:inline -- --live --sites path/to/sites.json`. Each live entry needs only `name`, `url`, `selector` and `quote`. The browser starts with a fresh profile and sends test comments to the evaluation backend.

The default run uses a disposable HTTP fixture. To exercise real Auth, Postgres and RLS, set `INLINE_EVAL_SUPABASE_URL` and `INLINE_EVAL_PUBLISHABLE_KEY` for a local Supabase instance with the repository migrations and locally auto-confirmed email signups. The runner creates a fresh account per run and accepts only loopback database URLs.

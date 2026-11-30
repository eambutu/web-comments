# Web Comments

Web Comments lets you save a webpage or PDF, annotate a passage, and keep the discussion beside the document. Use the web library in an ordinary browser or capture a page from the Chrome side panel. A connected ChatGPT app can review a saved document and write replies under its pending `@AI` questions.

| Start here | What you can do |
|---|---|
| [Web library](https://web-comments-rysl.onrender.com/library) | Import public URLs, reopen private snapshots, and annotate in the browser. |
| [Playground](https://web-comments-rysl.onrender.com/playground) | Try passage comments on a sample article, compare the side panel, or sign in to save comments. |
| [Chrome download](https://web-comments-rysl.onrender.com/downloads/chrome-extension.zip) | Annotate the page you are currently viewing, including pages you can access in your signed-in browser. |

## Save a document and start a thread

1. Open the library and sign in with your Web Comments email and password. For a new account, enter the six-digit code from your confirmation email on the signup page.
2. Paste a public article or direct PDF URL into **Import a link** and click **Import**. Your saved documents appear on the left. Articles open in their saved layout. PDFs open with selectable text when the PDF contains a text layer.
3. Select a passage in the middle and click **Comment on selection** on the right. Write a comment and click **Post comment**. Click a thread’s quotation to jump to its passage. Use **Reply** to continue the discussion or **Resolve** to close the thread.
4. Use **Copy link** for the saved Web Comments page or **Copy ID** for its identifier. Both actions save the displayed document version. Page links and IDs require access to the account’s data.

To remove a source, right-click its entry under **Your documents**, touch and hold it on a phone, or choose **Remove** beside its title. Confirm **Remove source**. Importing the same URL again brings its comments back.

The library saves a private copy of each article’s layout, with the publisher’s markup, styles, fonts, images, and supported MP4 videos, or a private copy of the PDF. If the layout cannot be shown, the library shows the article’s saved text, and comments stay attached. Press play or seek using the video’s native controls. The Library loads its private copy when you scroll near the player. A figure that the publisher draws on a canvas with an inline script plays in the saved layout: the library runs only that figure's script in a separate sandboxed frame with no network access, laid over the figure. Other canvases show a placeholder that links to the original. Embedded players and streaming playlists still need the original page. Import an older source again to capture newly supported media. Public import can fail when a site requires a browser login, loads the article with JavaScript, or restricts automated downloads.

## Try the playground

The sample article opens with **In-page** comments. Select text or click **Select a sample passage**, then **+ Comment**. Click a highlight or a numbered marker to open its thread. **Comments** lists all threads, including resolved ones. Add `@AI` to a comment and click **Preview replies** to see a sample answer.

Choose **Side panel** to compare the same discussion in the other layout. **Open as PDF** opens the sample PDF with its own discussion. Sample comments clear on reload. **My account** saves comments for your account across visits.

Run `npm run test:playground` to exercise both layouts, sample replies, PDF switching, and signed-in persistence in Chromium. Set `CHROMIUM_PATH` to use an installed browser and `PLAYGROUND_SCREENSHOTS` to save desktop and narrow screenshots. The default account backend is a local fixture. Set `INLINE_EVAL_SUPABASE_URL` and `INLINE_EVAL_PUBLISHABLE_KEY` to test against a migrated local Supabase with auto-confirmed email signups.

## Annotate in Chrome

1. Download and extract the ZIP. In Chrome 120 or later, open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**, and select the folder containing `manifest.json`.
2. Open Web Comments from the toolbar. Choose **Sign up** or **Sign in in browser**. The extension opens a regular browser tab that supports password-manager autofill. When sign-in completes, return to your original tab and open the panel.
3. Select text and use the same comment controls as the library. For a PDF, choose **Open as PDF**. The viewer supports fetching the source, opening a downloaded copy for that source URL, or loading the latest saved binary. Local PDFs opened directly from a file tab require **Allow access to file URLs**. The viewer’s file picker can open a downloaded copy.

Managed Chrome installations may block unpacked extensions. The web library works without extension permissions. To update an unpacked build, replace its files, click **Reload** in `chrome://extensions`, and refresh tabs that were already open.

### Comment directly on a webpage

With extension 1.6 or later, right-click the extension’s toolbar icon and choose **Use in-page comments**. Select a passage and click **+ Comment**. Posting opens the thread beside the passage. Click a highlight or its numbered marker to read and reply. **Comments** opens the page’s thread list, including resolved threads and passages the site has since removed.

Clicking the toolbar icon toggles annotations on the current tab. The toolbar menu remembers your choice of interface. **Alt+Shift+C** toggles in-page comments directly. Chrome lets you change this shortcut at `chrome://extensions/shortcuts`. Both interfaces share your account and discussions for the same URL.

This mode works on selectable text in the top-level webpage. Use the Chrome side panel and PDF viewer for PDFs. Embedded documents, canvas text and browser-internal pages have different selection or extension-access rules.

Screenshots from the reward-hacking article show the thread in the margin on a wide screen and below the quote on a narrow screen. [Desktop screenshot](docs/in-page-comments/reward-desktop.png) · [Narrow screenshot](docs/in-page-comments/reward-narrow.png)

## Ask ChatGPT to review a saved page

1. Post a comment containing `@AI`, for example `@AI How does this section connect to the conclusion?`. The panel marks it **Awaiting AI**.
2. Click **Copy link**. In a ChatGPT conversation with the Web Comments app enabled, paste the link. The MCP instructions treat a bare Web Comments link as a request to read the full saved document and discussion and reply to pending questions. Add a message to narrow the request. Clients that expose MCP prompts can choose **Review Web Comments**.
3. If ChatGPT asks to approve the write, approve it. The answer appears as **AI reply** beneath its question in the original thread.

ChatGPT requires the [OAuth setup](docs/setup.md#connect-chatgpt) and a client with permission to use custom MCP apps and write tools. Posting `@AI` marks a pending question. Sending the link in ChatGPT starts the review.

## Build and validate

Use Node.js 22 or later and npm.

```sh
npm ci --include=dev
npm run check
npm test
```

`npm test` builds the service, website, and extension before running the local tests. The tests require no hosted accounts. See the setup guide to run the sample playground, connect a development Supabase project, or configure a hosted deployment.

- [Setup and operations](docs/setup.md) covers local development, Supabase Auth and Storage, Render, ChatGPT, and smoke tests.
- [Architecture](docs/architecture.md) maps code entry points, snapshot storage, account boundaries, and MCP tool behavior.
- [Agent handoff](AGENTS.md) gives the first steps and verification checklist for the next agent working in this repo.

## Preview article imports locally

Generate standalone saved-layout pages and a report using the Library's importer and saved frame. The preview command needs no account or database.

```sh
npm run import:preview -- https://example.org/article https://example.org/another
npm run import:preview -- --screenshot --browser /path/to/chromium --focus 'figure:has(img)' https://example.org/article
```

Open `dist/import-previews/index.html` for the pages, screenshots, and measurements. Choose a separate directory with `--out` to keep screenshots from earlier runs. To replay a fixed capture offline, pass `--source captured.html --assets directory` with the original URL. Organize captured resources as `directory/hostname/path/to/file`. The older `--images directory` option also accepts a flat folder of same-site images.

Run `npm run test:archive` for the browser integration test. Set `CHROMIUM_PATH` to Chrome or a Chromium build with H.264 playback. The test starts the built library with local account and Storage fixtures, plays and seeks a saved MP4, posts a passage comment, and checks the video and highlight after reopening. It also opens a version saved by the retired Reader and checks that its comments still highlight in the saved layout.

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

The browser suite loads the unpacked extension into Chromium. It replays pinned copies of Jiaxin Wen’s reward-hacking article, PEP 8 and RFC 6266, then opens a test page with duplicate passages and a nested scroll area. It exercises posting, replying, reopening, resolving, layout changes and navigation. Each case produces a full-size screenshot and a narrow-viewport screenshot.

```sh
npx --no-install playwright-core install chromium
npm run eval:inline
```

Open `dist/inline-evals/index.html` to compare the screenshots. The same directory contains `report.json` with the checks for each site. Use `--out` for a different gallery, `--browser` for an existing Chromium executable that allows unpacked extensions, and `--offline` to replay a previously populated resource cache. The In-page comments GitHub Actions workflow also publishes the gallery and an unpacked extension build.

To add a site, copy an entry from [the site list](tests/inline-sites.json). Supply the page URL, a pinned source revision, the HTML and layout assets under that revision, a selector and an exact passage. An optional comment and reply make the screenshots easier to review. Pass a separate list with `npm run eval:inline -- --sites path/to/sites.json`. Replays load only the listed assets and skip publisher scripts.

To try a live site with its own scripts and styles, use `npm run eval:inline -- --live --sites path/to/sites.json`. Each live entry needs only `name`, `url`, `selector` and `quote`. The browser starts with a fresh profile and sends test comments to the evaluation backend.

The default run uses a disposable HTTP fixture. To exercise real Auth, Postgres and RLS, set `INLINE_EVAL_SUPABASE_URL` and `INLINE_EVAL_PUBLISHABLE_KEY` for a local Supabase instance with the repository migrations and locally auto-confirmed email signups. The runner creates a fresh account per run and accepts only loopback database URLs.

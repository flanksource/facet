# Installed rendering runtimes

The renderer uses Vite 8 with Rolldown and Oxc for template builds. TypeScript data scripts run through the installed `@oxc-node/core/importer` API, including in standalone executables. Source commands use `oxnode`; `facet doctor` checks the installed runner. JSX lint analysis loads Rolldown from the CLI's normal dependencies.

Run `pnpm run typecheck` for components and `pnpm --dir cli run typecheck` for the CLI. Both use pinned tsrs with upstream defaults. TypeScript remains a development dependency for declaration generation and is excluded from the rendering payload.

Facet distributes one prebuilt dependency graph for Node SSR and browser rendering, alongside the compiler, CSS and data tools, and Sharp. The graph uses Clicky UI and Facet's published browser imports plus the additional runtime exports. The archive excludes editors, source maps, declarations, cached package tarballs, duplicated CLI bundles and PDF inspection dependencies. Bundled libraries retain their license metadata. Rolldown and Lightning CSS are pinned across the rendering toolchain so each native binding ships once.

npm installations select an optional `@flanksource/facet-runtime-<platform>-<arch>[-<libc>]` package pinned to the CLI version. Local npm packages include the matching archive directly; standalone executables embed it. Docker renders with the embedded runtime.

PDF.js, native canvas, Sharp, Rolldown and oxlint are normal dependencies of `@flanksource/facet-cli` for inspection and static lint. These commands do not extract a rendering archive. Sharp also remains in the rendering archive for PNG cropping and Office figure export. `lint --diagrams` uses the renderer and therefore requires the rendering runtime. Use the npm CLI for inspection/lint, or install their normal dependencies beside a standalone executable; they are resolved relative to the CLI, never from the rendering archive.

Install optional dependencies normally. Omitting them removes the rendering runtime and causes an explicit error. Supported release targets are macOS arm64 and Linux x64/arm64 with glibc or musl. Chrome is supplied separately. Other platforms, including Windows x64, have no released runtime package: the npm CLI installs there for inspection and static lint, but rendering fails with an explicit "Rendering is not supported" error unless a runtime is built from a source checkout.

```sh
npm install --global @flanksource/facet-cli
facet doctor
facet html Report.tsx --skip-modules --output report.html
```

`facet doctor` reports the size, build time and Git revision of the bundled and registered runtimes. A clean distribution built at an exact Git tag is `dist-git`. Other prebuilt runtimes are `dist-local`. A registration created with `runtime install --link` is `src-local` and shows the current Git state of each linked checkout. Git revisions use the exact tag or abbreviated commit with `-dirty` for local changes.

Sizes refer to the compressed bundled archive or the registered runtime directory. Use `facet doctor --json` for full commits, exact byte counts, and the measurement basis.

The first render verifies the archive SHA-256, checks its Facet version and platform, then extracts it atomically. Later renders reuse that directory. A default render never runs pnpm, npm or corepack. Custom dependencies are resolved from the consumer manifest and any manifest next to the template. Workspace/catalog references and local overrides are resolved before selecting the dependency environment.

The shared cache defaults to `$XDG_CACHE_HOME/facet`, or `~/.cache/facet` when `XDG_CACHE_HOME` is unset. `FACET_CACHE_DIR` explicitly replaces this root for all runtime, server and compilation state. Consumers should inherit these settings rather than assign a project-local cache:

```sh
FACET_CACHE_DIR="$PWD/.tmp/facet-cache" facet html Report.tsx --output report.html
facet html Report.tsx --clear-cache --output report.html
```

`runtimes/` holds shipped archives after extraction; `defaults/` holds one cache default per library; `graphs/` holds the composed graph of each runtime chain; `environments/` holds custom dependency installations; `compiled/` holds reusable Node and browser dependency modules; `compilations/` holds generated Vite scaffolds and compiled templates. `servers/` holds source snapshots and server artifacts. Dependency credentials exist only during preparation and are removed before publication. Failed preparation never publishes a ready environment.

A dependency environment holds only the template's dependencies that no runtime in the chain provides, without their peers, and is keyed on those dependencies alone. A new Facet or Clicky UI build therefore reuses it, and renders compose it above the chain like a project runtime. The peer ranges of the template's own dependencies are checked against the render's chain on every lookup, including when the environment is already installed, and a lookup fails naming any mandatory peer of those dependencies that neither the template's dependencies nor the chain provide; add it to the template's `dependencies`. Only the packages the template lists are checked: a package that one of them installs is not, so a mandatory peer that only a transitive dependency requires is not reported. Renders never evict anything automatically, so an active renderer never loses its modules. Remove what no render will use again with `facet runtime prune`:

```sh
facet runtime prune --dry-run        # list entries and apparent sizes
facet runtime prune --unused-days 14
```

It removes superseded named builds that no process holds, extracted runtimes of other CLI builds (each CLI re-extracts its own on demand), graphs whose runtimes are gone, environments of an earlier layout or unused for `--unused-days` (default 30), and directories of removed features. A running CLI keeps a lease in `.leases/` on the extracted runtime and on each environment it renders with, so prune skips those, and any extraction still in progress, until the process exits. A render takes its lease while holding the lock of that runtime or environment, and prune checks for leases and deletes while holding the same lock, so an entry is never deleted between a render finding it and leasing it. Prune waits for an install or extraction that holds the lock, and reclaims the lock of one that exited. Sizes are apparent sizes: on APFS and other copy-on-write filesystems, pnpm clones and hard links share blocks, so `du` and `prune` overstate what is freed.

## Chrome

Rendering needs an installed Chrome or Chromium, run in Chrome's own [headless mode](https://developer.chrome.com/docs/automation-and-testing/headless). Facet uses, in order:

1. `PUPPETEER_EXECUTABLE_PATH`, then `CHROME_PATH`. A variable naming a missing file is an error.
2. The newest [Chrome for Testing](https://googlechromelabs.github.io/chrome-for-testing/) installed with `facet install chrome`.
3. The system install: `/Applications/Google Chrome.app` on macOS, `/usr/bin/chromium` and similar on Linux.

The Docker image installs Chromium and sets `PUPPETEER_EXECUTABLE_PATH`. Facet only downloads a browser when you run `facet install chrome`:

```sh
facet install chrome@latest          # the Stable channel
facet install chrome@beta            # or dev, canary
facet install chrome@159.0.8154.59   # an exact version
```

Versions resolve from the Chrome for Testing version lists (`last-known-good-versions-with-downloads.json` for channels, `known-good-versions-with-downloads.json` for exact versions) and unpack into `<cache>/chrome/<version>/`. The install checks that the binary reports the requested version. The version lists publish no checksums, so the download is trusted over HTTPS from Google's storage. Prefer Chrome for Testing on macOS: unlike Google Chrome it makes no code-sign clones.

One-shot renders (`pdf`, `png`, `docx`, `pptx`, `html --inline` and `lint --diagrams`) share a pool of headless Chrome instances across CLI invocations instead of starting Chrome per command. Each render gets its own browser context and releases it when done, leaving Chrome running for the next command. An instance takes no new renders after an hour and closes once its last render finishes; the next render starts a fresh one. Every shutdown is a clean CDP close. On macOS this matters: Google Chrome clones its signed app bundle into `$TMPDIR/../X/com.google.Chrome.code_sign_clone` on each launch and leaves the clone behind when it is killed, so launching and killing Chrome per render filled that directory. Clones that are already there can be deleted after quitting Chrome.

Instance state, profiles and leases live in `<cache>/browsers/`, one pool per Chrome build and sandbox mode, so a Chrome update starts a new pool. `facet serve` keeps its own in-process browser pool.

```sh
facet browsers list           # pid, age, renders in progress, DevTools endpoint
facet browsers stop           # close idle instances
facet browsers stop --all     # close every instance once its renders finish
FACET_BROWSER_POOL=off facet pdf Report.tsx   # a private Chrome for this command only
```

Each render logs which Chrome it uses, for example `Browser: Chrome/158.0.8127.108 (/Applications/Google Chrome.app/…), pooled pid 72246, reused, up 20m`; a new instance says `started`. `facet doctor` probes every pooled instance without taking a lease, under "Pooled browsers": its Chrome version, age, leases, open pages and DevTools socket. It warns when a process has exited, its pid now belongs to another process, the DevTools socket does not answer or answers as another browser, a render exited without releasing its lease, or a retired instance is still running with no render holding it. `facet browsers stop --all` closes such instances.

## Cache defaults

A render takes Facet and Clicky UI each from one runtime, and composes their import maps when it loads them. By default both come from the runtime shipped with the CLI. A cache default replaces it for one library, whatever its Facet or Clicky UI version, as long as it was built for the same runtime contract, platform and Node ABI as the CLI. A CLI installed from npm therefore renders with a newer or locally built library without being reinstalled.

```sh
facet runtime default facet@0.1.81       # pin a runtime already in the cache
facet runtime default ~/src/facet --link # follow every later build of a checkout
facet runtime default ~/src/facet        # copy the checkout's current build into the cache
facet runtime default                    # show what the next render will use
facet runtime default --clear facet
```

For each library the CLI picks, in order:

1. The cache default, when it is compatible. For Clicky UI it must also satisfy the Facet peer range of the selected Facet.
2. Otherwise the highest version among compatible runtimes of that name in the cache and the shipped runtime. The shipped runtime wins a tie, so an older cached runtime never replaces it.
3. Otherwise the render fails and lists every runtime it considered.

A default that cannot be used prints one notice naming the reason and the `--clear` command, and the render continues with the next choice. A default that is older than the shipped runtime is still used, since a checkout may deliberately be behind, but every render, `facet runtime resolve` and `facet doctor` (as a warning) print a notice naming both versions, the `--clear` command, and rebuilding or re-linking the checkout. `facet doctor` shows the active runtime for each library, the contract, platform and ABI it was matched on, and the reason for any skipped or older default. `facet runtime resolve --json` prints the same chain for tools such as Gavel. `facet runtime list` shows each default after the shared store's runtimes: its library, installed or linked mode, `name@version` and resolved build, plus the checkout store a linked default follows. A default that cannot be read or opened is an error line naming `facet runtime default --clear <library>`, and sets exit code 1.

A checkout makes a runtime available to `--link` and to a plain `facet runtime default <checkout>` by publishing its build into `<checkout>/.tmp/facet-runtime`. A linked default resolves the newest build there on each render. An installed default is pinned to one build and is unaffected by later builds.

Each library publishes only its own runtime: its package, plus the third-party files its import map lists, copied from the checkout's installed dependencies. Runtimes import each other by name at render time, so a facet build never contains clicky-ui and the reverse. Both checkouts do this as part of their build:

```bash
pnpm run build link      # publish, link the cache default, and re-publish on every later plain build
pnpm run build install   # publish and copy this build into the cache as the default; stops a previous link
pnpm run build           # build only, or publish again if the checkout was last built with link
facet runtime publish . [--link | --install]   # what those builds run, through the package's runtime:link / runtime:install script
```

Publishing removes the earlier builds of that checkout that no render or editor session is reading. gavel previews with the same chain: its `facet` runtime selector runs `facet runtime resolve --json` and loads each library from the root that owns it.

The composed graph and `node_modules` for each chain are written once to `graphs/<chain id>/` in the shared cache and reused. Every runtime in a chain is an immutable build, so a new build, a changed default or a different shipped runtime produces a new chain id; the render cache of `facet serve` is keyed on it too. Tools such as Vite, Tailwind and the dependency compiler always come from the shipped runtime, because they belong to the CLI rather than to a library version.

The runtime contract is a number shared by CLIs and runtimes. Runtimes built before contracts existed have none, and must be rebuilt or reinstalled.

## Named runtimes

Register the runtime shipped with the CLI under the Facet or Clicky UI package version. Both names use the same precompiled Facet and Clicky UI libraries. For example, use `facet` when rendering reports and `clicky-ui` for a Gavel editor session.

```sh
facet runtime install facet
facet runtime install clicky-ui
facet runtime list --selectors
facet html Report.tsx --runtime facet --inline -o report.html
gavel edit Report.tsx --facet-runtime clicky-ui
```

`facet runtime install` defaults to `facet`. The command uses the CLI's bundled or optional platform package and prints the registered runtime folder. It does not invoke a package manager or download a different library version. Use `name@version` from the list to pin a specific installed version.

### Project runtimes

Build a project runtime from a project’s `package.json`. It is named and versioned by that `package.json`, so `@acme/report-kit` at `1.2.0` registers `@acme/report-kit@1.2.0` (stored as `named-runtimes/@acme+report-kit/`). `--version` overrides the version.

A project runtime holds only the dependencies that the Facet, Clicky UI and shipped runtimes do not already provide, and the project package itself: the packages, the browser files of the exports they add, and their non-peer dependencies. Peers such as React, Facet and Clicky UI are not installed; they resolve from the chain. At render time the project runtime is composed above whichever Facet and Clicky UI runtimes the chain resolves, so a new library build, a cache default or `--runtime facet@<version>` uses it without a rebuild. The project's Facet and Clicky UI ranges, from `peerDependencies` or `dependencies`, together with the Facet and Clicky UI peer ranges its installed dependencies declare, are recorded as `requires` in `facet-runtime.json` (several ranges for one library are intersected), and a render whose chain is outside them fails with the versions it found. Dependencies are installed without their peers, so the build fails naming any mandatory peer of a package the project lists in `dependencies` that neither the project's dependencies nor the chain provides; add it to the project's `dependencies`. That check, like the `requires` ranges above, covers the packages the project lists and not the packages they install, so a mandatory peer that only a transitive dependency requires is not reported. A build fails when the ranges declared for one library have no version in common. A Facet or Clicky UI checkout is not a project; publish it with `facet runtime publish`.

```sh
facet runtime build ./report-project
facet runtime list
facet html Report.tsx --runtime @acme/report-kit -o report.html
facet png Report.tsx --runtime @acme/report-kit@latest --runtime facet@0.1.81 -o report.png
gavel edit Report.tsx --facet-runtime @acme/report-kit@1.2.0
facet runtime delete @acme/report-kit@1.2.0
```

A template does not have to name the runtime. When its `package.json` depends on a package that has a registered project runtime whose version satisfies the requested range (as in npm, a prerelease such as `1.2.3-beta.1` satisfies only a range that itself names a prerelease of that version, like `^1.2.3-beta.0`, never `^1.0.0`), the render adds the newest such runtime to the chain instead of installing the package; the runtime holds the project package itself, as `pnpm pack` publishes it (so build it first, and list what it publishes in `files`), beside its dependencies, with its browser exports, and records its name and version for this. A template can therefore import the project package by name from the runtime. Only dependencies that no runtime provides are installed into a dependency environment.

### Register a local runtime

Use the folder printed by `facet runtime build` or a copy of that folder from a compatible machine. The folder contains `facet-runtime.json`, which supplies the runtime's name and version. Installing registers those values in the shared cache and prints the new directory.

```sh
facet runtime install ./report-runtime
facet html Report.tsx --runtime ./report-runtime --inline -o report.html
```

The first command copies the runtime, so the registered runtime remains usable if you remove the original folder. The second command selects the folder directly without registering it.

### Register a linked checkout

`--link` registers a Facet checkout and the Clicky UI checkout linked at `node_modules/@flanksource/clicky-ui`. Live HTML exports that select this runtime can load source directly from those checkouts. The Playground's Browser preview reads the published browser package snapshot. Use a Facet checkout with local Clicky UI and page-runtime checkouts linked into its `node_modules`.

Build both libraries and generate the Clicky UI icons first. The command fails with the exact command to run when an artifact is missing.

```sh
pnpm --dir ~/src/clicky-ui/packages/ui run build:artifacts
pnpm --dir ~/src/facet run build:artifacts
facet runtime install ~/src/facet --link
```

Installing builds the Clicky UI link, then the Facet link on top of Clicky UI's runtime fragment, writing `dist/runtime/link.json` in each checkout. Link entries are derived from each `package.json` `exports` map: every browser JavaScript export under `dist` is mapped to the same path under `src`. Exports without source, such as generated style bundles, stay on the checkout's `dist` and are reported on stderr. Clicky UI's `__CLICKY_COMMIT__`, `__CLICKY_TAG__`, `__CLICKY_DATE__` and `__CLICKY_DIRTY__` constants come from its Git checkout.

The runtime is named `<package>-link` (`facet-link`) at the checkout's package version. It snapshots the shipped runtime's browser packages and the Facet checkout's built stylesheet. Its `facet-runtime.json` records the linked checkouts, base library first:

```json
"links": [
  { "id": "clicky-ui", "library": "@flanksource/clicky-ui", "checkout": "/abs/path/clicky-ui/packages/ui", "build": "dist/runtime/link.json" },
  { "id": "facet", "library": "@flanksource/facet", "checkout": "/abs/path/facet", "build": "dist/runtime/link.json" }
]
```

`checkout` is an absolute real path and `build` is relative to it. Rerun `facet runtime install <checkout> --link` when an edit adds imports, changes exports or changes dependencies; edits within the existing import graph need no rebuild.

`facet runtime list` shows each `name@version` selector, the time it was built or installed in UTC, and the source project’s Git commit and clean or dirty state when available. Linked runtimes add one `link` line per checkout. Cache defaults follow the list (see [Cache defaults](#cache-defaults)). Use `--selectors` for one copyable selector per line of the shared store (the defaults go to stderr) or `--json` for `{ runtimes, defaults }`: structured metadata including the runtime path, full commit and `links` when available, and each default's library, mode, selector, root and, when linked, checkout store `cache`. With no runtimes and no defaults, the list shows install and build hints on stderr, or `{ "runtimes": [], "defaults": [] }` with `--json`. Runtime builds show completed stages, pnpm package counts, and browser file verification on stderr, with color on supported terminals. The published runtime folder goes to stdout.

A bare name or `name@latest` selects the most recently registered build for that name. To select a built directory use an absolute path or a relative path such as `./report-runtime`. `--runtime` is available on the local HTML, PNG, PDF, DOCX, and PPTX commands and can be repeated. A selected runtime that provides Facet or Clicky UI pins each library it provides; any other runtime is added as a project runtime. With `--runtime`, a render uses only the runtimes' packages: the template's `package.json` dependencies are not installed. The templates and their data are still processed on every render. Adding a runtime dependency requires an explicit rebuild, and `--clear-cache` refreshes the template compilation for the selected build.

Building or installing replaces the same `name@version` for future invocations while active renders and editor sessions retain their build. Each publication removes the builds of that name it supersedes once no render or editor session holds them; a publication holds its own new build until it returns, so a concurrent publication cannot remove it first. Delete accepts a cached name or `name@version` and reports if that version is still in use.

Source, data and package description/script edits do not reinstall dependencies. Dependency or override changes select a different environment. Local library source and built-module edits invalidate compilation independently. `--clear-cache` publishes a new custom environment generation while preserving old generations for active readers. Clearing a default render only invalidates compilation.

Build the installed runtime after building component/runtime artifacts:

```sh
pnpm run build
pnpm --dir cli run build:bundle
node cli/scripts/pack-npm-cli.cjs 0.1.74 .tmp/facet-cli
```

Use the checkout's version instead of `0.1.74` after a version bump. `make build` additionally builds the standalone executable and requires an official, statically linked Node distribution with SEA support. Release CI creates each runtime on its target platform, publishes runtime packages before the library/CLI, and embeds the target payload in the matching executable.

The tracked verification fixture covers cache identity and concurrency, independent projects, live-request isolation, packaged default rendering with package managers disabled, lint and the release build:

```sh
gavel fixtures cli/test/runtime-cache.fixture.yaml
```

Node SSR and browser rendering share the installed dependency graph. Node resolves scoped imports to the same files the browser runtime serves. Templates can import public Clicky UI and Facet components and browser-compatible exports such as `@flanksource/icons/mi` without declaring them. Clicky UI supplies the version when both libraries expose a package. Use `--skip-modules` to render with the selected runtime while ignoring project dependencies. An explicit `--runtime` pins the selection. Otherwise Facet resolves compatible cache entries and the shipped runtime. With ordinary rendering, declare new packages in the project’s `package.json` so Facet can install them. Named runtimes also expose their template imports to `gavel edit --facet-runtime`.

Custom compiled generations include the resolved lockfile, compiler implementation, target, ABI, requested exports and library inputs in their identity and validation. Changed library code publishes a new generation while existing readers retain the old one. Named runtime builds index each layer against its installed dependency graph before publication.

The compiled builder is packaged as `@flanksource/page-runtime-build` by the shared page-runtime project in clicky-ui. It contains JavaScript, declarations and its required build dependencies. The parent clicky-ui repository's main-branch Release workflow builds, tests, versions and publishes that package from `packages/page-runtime/dist/build`; pull-request CI uploads its tarball for inspection. Update Facet's dependency and lockfile after that CI release succeeds. The browser host's unpublished workspace dependencies are excluded from the compiler distribution.

For a local browser inspection of a template using the installed runtime:

```sh
pnpm exec oxnode cli/scripts/preview-runtime.ts examples/office/LiveDiagram.tsx
```

Open the printed URL and interrupt the command to stop the preview.

To render with unpublished local Facet and Clicky UI sources, register the checkout as a linked runtime (see [Register a linked checkout](#register-a-linked-checkout)) and either make it the cache default or select it per command:

```sh
facet runtime default ~/src/facet --link        # every render follows the checkout's builds
facet runtime install ~/src/facet --link        # or register facet-link@<version> ...
facet html Report.tsx --runtime facet-link@<version> --output report.html
```

There is no separate development mode: `FACET_PACKAGE_PATH`, `FACET_DEV_ROOT` and `--dev` were removed, and the CLI ignores both variables.

## HTML exports

`facet html` exports a live document by default. With a clean npm runtime, the HTML contains the template source, its local imports and assets, and the input data. When the recipient opens the file, the versioned page runtime from unpkg resolves the declared packages, compiles the embedded files in the browser, and renders the document. Share live exports only with recipients who should have access to the source and input data.

```sh
facet html Report.tsx --data report.json -o report.html
facet html Report.tsx --data report.json --inline -o snapshot.html
facet html Report.tsx --data report.json --bundle -o report.html
```

`--inline` renders a static snapshot with inline styles. Use it with `--allow` to redact fields. `--bundle` emits live HTML and a sibling `report.js` containing the template and page runtime. Distribute both files together. Any external fonts or images the template itself references still need to be reachable.

Facet automatically bundles live exports when the default runtime or the runtime selected by `--runtime` is local, linked, dirty, or lacks a published browser document runtime. This includes linked runtimes. With a clean npm runtime, use `--runtime-origin` to link from another Facet server running the same package versions. Recipients must be able to reach that server.

```sh
facet html Report.tsx --runtime facet-link@<version> --data report.json -o report.html
facet html Report.tsx --runtime facet --data report.json -o report.html
```

With `--facet-url`, the server prepares the export. Direct API calls with `format: html` produce a snapshot by default. Set `htmlMode: linked` for a live document, or `htmlMode: bundle` on `/render` to get `{html, script}` and write the script beside the HTML using the matching basename.

## Server PDF runtime

`facet serve` defaults to the Node PDF renderer. Enable browser template execution on a host with a working Chromium sandbox:

```sh
facet serve --templates-dir ./reports --pdf-renderer page-runtime
```

The setting applies to PDF jobs on `/render` and `/render/stream`. Both endpoints accept server templates, inline code, project archives, and remote template references. The page runtime lays out each Facet `Page` at its print width, including named presets and custom dimensions. Set `pageSizeOverride` to use one size for the whole PDF or `pdfOptions.landscape` to turn portrait sheets sideways. Use browser-compatible imports and dependencies. Project-local package links, Node APIs, and project package overrides are unavailable in this renderer; requests that need them fail with the error code `BROWSER_UNSUPPORTED`. Compile and asset errors identify the source file and phase. Other server output formats continue to use the Node renderer. `facet pdf` uses this renderer through a local socket server; see [Local render server](#local-render-server).

Each worker keeps the installed or selected named runtime warm. Operator-installed templates with matching resolved package locks share a frame. Each job mounts a new document, while a new lock opens a fresh frame in that worker. Inline, archive, and remote templates run in separate browser contexts. Facet takes a snapshot after fonts, images, and diagrams are ready. The trusted browser host sanitizes it outside the template frame before handing it to the PDF pipeline for pagination, page sizes, headers and footers, and PDF security.

Compare cold and warm jobs with the `Server-Timing` response header or the streaming result's `timings` field. Vary the data to measure rendering independently of final-PDF cache hits. The timing phases include queue time, frame boot when needed, dependency resolution, module loading and compilation, readiness, snapshot, and PDF generation. Restart with `--pdf-renderer node` to switch back.

The local integration benchmark uses one worker and changes the document data for each request:

```sh
FACET_TEST_PAGE_RUNTIME=1 FACET_BENCH_PAGE_RUNTIME=1 pnpm --dir cli exec vitest run test/page-runtime-pdf.test.ts
```

Set `PUPPETEER_EXECUTABLE_PATH` if Chromium is installed outside the system paths. Worker RSS is available on Linux.

## Local render server

`facet pdf` renders through a background `facet serve` that runs the [page runtime](#server-pdf-runtime). The server keeps Facet and Clicky UI loaded in a warm browser frame, so a render compiles only the template instead of loading every library module through a Vite dev server. The first `facet pdf` starts the server and takes about as long as a local render. Later renders reuse it. For the diagram vocabulary example, a warm render takes about 2.7s against 10s in-process, and a repeat with unchanged template and data is served from the render cache in under a second.

The server listens only on an owner-only Unix socket in `<cache>/local-servers/<key>/`, beside its `server.json` record and `server.log`. It serves only `/healthz`, `/render`, `/render/stream` and `/results/<id>`, and reads your project in place instead of uploading it. A server runs per Facet build, runtime chain and set of installed theme packages, so a rebuilt CLI or a changed [cache default](#cache-defaults) gets a server of its own. Each server stops after 15 minutes without a render request; health probes do not count as requests.

Choose the renderer with `--renderer` or `FACET_RENDERER`:

| Value | Behaviour |
|---|---|
| `auto` (default) | Render through the local server. If the server cannot start (for example, no working Chromium sandbox) or answers `BROWSER_UNSUPPORTED`, warn `Rendering locally: <reason>` and render in-process. Other errors from the server are reported, naming `--renderer local`. |
| `page-runtime` | Render through the local server and never fall back. |
| `local` | Always render in-process with Vite. |

The page runtime cannot run templates that import Node APIs or packages outside the runtime's library set, link project-local packages (`file:` or `link:` dependencies), or declare package overrides of their own. `auto` renders those templates in-process. Overrides declared by an enclosing pnpm workspace do not count, because the server reads only the template's project folder. `--skip-modules`, `--sandbox`, `--debug` and `--runtime` always render in-process, and `--facet-url` renders on that remote server instead.

```sh
facet server list           # pid, Facet version, age, idle time, socket
facet server stop           # stop every local server cleanly; clears records of servers that exited
facet pdf Report.tsx --renderer local
```

`facet doctor` reports each server under "Local render servers", with its version, age and idle time, and warns when one exited without removing its socket or does not answer. `facet server stop` stops servers that answer. It leaves a live process whose socket does not answer alone, because that pid may now belong to another program.

Run a socket server yourself with `facet serve --socket <path>`, with an optional `--idle-timeout <ms>` (default 900000; 0 never stops). The socket replaces the TCP listener, so it cannot be combined with `--port`, `--api-key`, `--themes-dir` or the S3 options. Socket requests may name a project on the server's disk as `{"path": {"root": "/abs/project", "entryFile": "Report.tsx"}}`; TCP requests may not.

## Playground runtimes

The playground served by `facet serve` has a Runtime selector. Server supports all output formats. For HTML, Browser (Clicky UI / WASM) sends TSX, Markdown or MDX source, JSON data and declared dependencies to `@flanksource/page-runtime`'s isolated frame. Its service worker compiles and links the page using the WASM import lexer, Sucrase for TSX and the native MDX compiler for Markdown/MDX.

Browser mode renders automatically when selected with an empty preview. After a render, edits keep the current preview visible and show a **Refresh preview** button above it. A failed refresh shows the error above the previous result. For Browser HTML, a refresh reuses the runtime frame when possible, and data changes preserve the page's React state. Dependency changes reopen the page to install a new import map.

The CSS tab accepts plain CSS overrides for both runtimes, including HTML download and PDF output. Render or refresh to apply CSS changes. CSS remains in the editor when switching runtime or example. API callers can pass the same text as `css` in a JSON render request or multipart options. The field participates in render caching.

**Download HTML** in Browser mode saves a snapshot with styles and image assets inlined. In either mode, **Render PDF** sends the template and PDF options to the server and displays the generated file in a PDF iframe. The server uses the configured `--pdf-renderer`, including `page-runtime` when selected. The preview includes the same pagination, headers and footers as the downloaded file.

On localhost, leaving Runtime origin empty starts a separate loopback runtime origin automatically. Browser worker/frame assets ship in the CLI's playground assets archive (`playground-assets.tgz`), which is unpacked once into the shared cache (keyed by its hash) and served from disk. Browser mode serves the published package catalog and files from the resolved runtime chain or the runtime selected with `--runtime`. A `facet-link` runtime can serve packages from its shipped snapshot. Additional dependencies can resolve through npm/unpkg. To test live Facet and Clicky UI checkout sources, export live HTML with `facet html Report.tsx --runtime facet-link@<version> --output report.html`.

Build the linked page-runtime's browser assets before building this playground from source:

```sh
pnpm --dir ../clicky-ui/packages/page-runtime run build --dev
pnpm run build:playground
pnpm exec oxnode cli/src/cli.ts serve --templates-dir examples
```

The linked libraries must already have successful build publications (`pnpm run build` in each owning checkout); `build:artifacts` alone does not publish a local generation. These are local filesystem publications, not npm releases. Installed page-runtime packages must include their built `static/*` exports.

For a deployed playground, enter a separately hosted HTTPS Runtime origin whose profile permits the playground origin in `embedders` and the needed dependencies. Automatic loopback hosting is restricted to local access. Runtime choice, hosted origin, example and format persist in the playground URL; each tab has independent page state. Hosted runtimes must include the layout, incremental source updates and data-readiness bridge support used by this playground.

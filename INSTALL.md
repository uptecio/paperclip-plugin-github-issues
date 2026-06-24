# Install config — GitHub Issues Sync for `uptecio/UptecConnect`

This plugin is ported to `@paperclipai/plugin-sdk` **2026.609.0**. The steps below
are the **exact** install config for the canonical repo `uptecio/UptecConnect`.

> The live install + smoke test are **board-gated** (plugin install + secret
> creation require elevated permissions). Everything here is ready to run once the
> board provides the GitHub token secret.

## Source of truth

- **Fork:** `uptecio/paperclip-plugin-github-issues`
- **Branch:** `port/sdk-2026.609.0`
- **Plugin key / id:** `paperclip-plugin-github-issues`
- **Version:** `0.2.0`

## 1. Create the GitHub token secret (board)

Create a Paperclip Secret holding a GitHub Personal Access Token (classic or
fine-grained) scoped to `uptecio/UptecConnect` with `repo` (issues read/write)
permission. Copy the secret's **UUID** — it goes into `githubTokenRef` below.
The raw token is never stored in plugin config.

## 2. Build the plugin from source

The CLI installs from a local path or an npm package (not a git URL directly),
so clone + build first:

```bash
gh repo clone uptecio/paperclip-plugin-github-issues -- -b port/sdk-2026.609.0
cd paperclip-plugin-github-issues
npm install
npm run build      # tsc -> dist/ (manifest.js, worker.js)
```

## 3. Install the plugin

```bash
paperclipai plugin install ./paperclip-plugin-github-issues --local
```

## 4. Apply the instance config

Replace `<GITHUB_TOKEN_SECRET_UUID>` with the secret UUID from step 1.

```bash
paperclipai plugin config:set paperclip-plugin-github-issues --payload-json '{
  "githubTokenRef": "<GITHUB_TOKEN_SECRET_UUID>",
  "defaultRepo": "uptecio/UptecConnect",
  "syncComments": true,
  "syncDirection": "bidirectional"
}'
```

Config field reference (from the plugin manifest `instanceConfigSchema`):

| Field            | Required | Value for UptecConnect          | Notes |
|------------------|----------|---------------------------------|-------|
| `githubTokenRef` | yes      | `<GITHUB_TOKEN_SECRET_UUID>`    | Secret UUID, never the raw token |
| `defaultRepo`    | no       | `uptecio/UptecConnect`          | `owner/repo` format |
| `syncComments`   | no       | `true`                          | Mirror comments both ways; set `false` to disable |
| `syncDirection`  | no       | `bidirectional`                 | or `github-to-paperclip` / `paperclip-to-github` |

## 5. Validate config

```bash
paperclipai plugin config:test paperclip-plugin-github-issues
paperclipai plugin health paperclip-plugin-github-issues
```

## 6. Configure the GitHub webhook (board)

Point a repository webhook on `uptecio/UptecConnect` at the plugin's webhook
endpoint so issue/comment changes flow into Paperclip in real time:

- **Payload URL:** `<PAPERCLIP_API_BASE>/api/plugins/paperclip-plugin-github-issues/webhooks/github-events`
- **Content type:** `application/json`
- **Events:** Issues, Issue comments

Polling (every 15 min, `periodic-sync` job) backstops any missed webhooks.

## 7. Smoke test (board-gated)

1. From an agent run, call the `link` tool with `ghIssueUrl` (e.g.
   `uptecio/UptecConnect#123`) and `paperclipIssueId` set to the current issue.
2. Close/reopen the GitHub issue → the linked Paperclip issue status should
   follow (`done` / `in_progress`).
3. With `syncComments: true`, add a comment on each side and confirm it mirrors
   (the `[synced from Paperclip]` / `[GitHub]` markers prevent echo loops).

## Known caveat — UI bundle

The manifest declares `ui` slots (`detailTab`, `settingsPage`) and
`entrypoints.ui`, but this fork has **no `src/ui` source**, so no UI bundle is
produced. The core sync engine (tools, events, webhooks, polling) does **not**
depend on the UI. Before/at live install, either:

- build a UI bundle for `dist/ui` (exports `GitHubIssueTab`, `GitHubSettingsPage`), or
- drop the `ui` block from the manifest for a headless install.

This gap is pre-existing in the upstream fork, not introduced by the SDK port.

## Verification performed during the port

- `npm install` — ok
- `npm run build` — 0 errors (was ~20 SDK-drift errors before the port)
- `npm run typecheck` — 0 errors
- Compiled manifest validates against the SDK's own `pluginManifestV1Schema`

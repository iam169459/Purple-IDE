# Purple IDE

A modern, lightweight IDE and multi-agent coding tool in one desktop app — built with **Electron + React + TypeScript + Vite**, powered by a **Monaco** editor, an integrated terminal, and a built-in **AI agent system** with **11 specialized roles**, a **13-provider model router** (cloud, free, and local), a self-updating **`.purple/purple.md` project context** injected into every agent, project memory, and a skills loader.

> **Design:** the "Modern Violet" design system — layered violet-navy surfaces, a violet→fuchsia accent gradient for chrome highlights, generous rounding, and zero `backdrop-filter` blurs for maximum rendering performance. Pick between three **design styles** (Modern, Classic, Neon) on top of four themes.

---

## Highlights

| Area | What you get |
| --- | --- |
| **Editor** | Monaco editor with syntax highlighting for 40+ languages, multi-cursor, find/replace, folding, bracket colorization, breadcrumbs, minimap, sticky scroll |
| **Workbench** | File explorer, global search, source control (Git), quick open (`Ctrl/Cmd+P`), command palette (`Ctrl/Cmd+Shift+P`), dockable bottom panel (Problems / Output / Terminal / Changes) |
| **Terminal** | Real PTY terminal (xterm + node-pty), multiple terminals, code runner for C/C++/Python/JS/TS/Go/Rust/Ruby/Shell/Java |
| **AI chat** | Streaming chat with tool use, diff-based edits, approval gates, vibe mode, inline chat |
| **Agent teams** | Orchestrated sub-agent swarms with 11 roles: planner, architect, frontend, backend, database, debugger, tester, reviewer, security, devops, docs — plus 7 ready-made team presets, native model tool-calling, crash-resumable runs, a self-review loop, and token budgeting |
| **Model router** | One interface across 13 providers: Gemini, Groq, OpenRouter, Ollama, OpenAI, Anthropic (Claude), Mistral, DeepSeek, Together, xAI, LM Studio, llama.cpp, vLLM — with automatic failover down the chain and native tool-calling for OpenAI- and Anthropic-protocol providers |
| **purple.md context** | A hidden `.purple/purple.md` file is created in every opened project: full structure, detected stack, key files, and a rolling activity log. Every sub-agent reads it before planning or editing, and the IDE refreshes it automatically after every task and file change |
| **Security manager** | Workspace secret scanning (cloud keys, tokens, private keys, hardcoded passwords — with placeholder filtering), dangerous-command blocking for AI-run shell commands, secret redaction of model output, `.env`/key-file protection, and a security audit log |
| **AI engine** | Central runtime that assembles one canonical context (project structure + memory + security guard rails) for every role, sanitizes responses, and keeps a per-role token ledger visible in Settings |
| **Memory** | Per-project memories with manual add/remove and auto-capture, injected into every session |
| **Skills** | Drop `.md` skill files into a folder and they become available to the agent |
| **MCP server** | Optional Express MCP sidecar (`/health`, `/mcp/context`, `/mcp/query`) to feed external context into the IDE |
| **Updates** | Built-in auto-updater: background downloads every 6h, in-app status-bar chip + Settings update controls, policy-driven critical installs |
| **Themes** | Purple Dark, Dark Modern, Light Modern, High Contrast — all driven by a single token file |
| **Design styles** | Modern (gradients + depth), Classic (flat, squared, minimal), Neon (cyan→fuchsia glow) — switchable in Settings without restarting |

---

## Install

Grab the latest installer from [Releases](https://github.com/iam169459/Purple-IDE/releases/latest):

| Platform | Files |
| --- | --- |
| macOS (Intel + Apple Silicon) | `.dmg` installer, `.zip` (update payload) |
| Windows x64 | NSIS setup `.exe`, portable `.exe` |
| Linux x64 | `.AppImage`, `.deb` |

Builds are unsigned: macOS may require right-click → **Open** on first launch, and Windows shows a SmartScreen prompt. Requires **Node.js 20+** to develop.

---

## Getting started

1. **Open a folder** from the welcome screen or `File → Open Folder…`.
2. **Pick a theme and design style** in `Settings → Appearance` (gear icon in the status bar, or the command palette). Themes recolor; the design style changes the overall look: **Modern** (default), **Classic** (flat and squared), **Neon** (glowy cyan→fuchsia).
3. **Connect a model** — open the AI panel (sparkle icon in the title bar) and choose an endpoint:
   - **Ollama (local & free):** install [Ollama](https://ollama.com), pull a model (`ollama pull llama3.1`), pick "Ollama".
   - **Free cloud:** no API key needed — pick "Free cloud" (Gemini / Groq / OpenRouter free tiers).
   - **OpenAI-compatible / custom:** paste the base URL and API key.
4. **Chat or run agents** — type in the AI input, or open the **Agents** view in the activity bar and pick a team preset.

### AI endpoints

| Endpoint | Needs key | Notes |
| --- | --- | --- |
| OpenAI | Yes | Any OpenAI-compatible `/chat/completions` server |
| Anthropic (Claude) | Yes | Claude Messages API (`claude-sonnet-4`, `claude-3-7-sonnet`, `claude-3-5-haiku`…) |
| Free cloud | No | Rotating free providers via the model router (Gemini, Groq, OpenRouter free tiers) |
| Ollama | No | Local models, auto-detected from `localhost:11434` |
| Local server | No | Any local HTTP endpoint (LM Studio, llama.cpp, vLLM…) |
| Custom | Optional | Full control over URL, headers and model id |
| MCP server | No | Connects to the bundled MCP sidecar |

### Agent teams

Teams live in the **Agents** side view. Each preset bundles role-specialized sub-agents that share the same model, tools and project memory. **11 roles** are available:

- **Planner** — decomposes a goal into concrete tasks
- **Architect** — designs structure, boundaries and interfaces
- **Frontend** — UI/components work
- **Backend** — services, APIs, business logic
- **Database** — schemas, migrations, queries
- **Debugger** — reproduces, isolates and fixes failures
- **Tester** — writes and runs tests
- **Reviewer** — correctness, style, security review (read-only tools)
- **Security** — vulnerability audits (read-only tools)
- **DevOps** — builds, CI, release automation
- **Docs** — documentation and READMEs

**7 team presets** ship out of the box:

| Preset | Agents |
| --- | --- |
| Full-Stack Build | architect → frontend → backend → tester → reviewer |
| Feature Squad | planner → coder → tester |
| Bug Hunt | debugger → fixer → tester |
| Docs & Polish | docs writer → reviewer |
| Security Hardening | security auditor → fixer → tester |
| Release Crew | devops → docs → reviewer |
| Greenfield Build | architect → planner → frontend → backend → database → tester |

Modes change how the swarm behaves: **vibe** (autonomous), **plan**, **ask**, **edit**, **review**, **debug**. The orchestrator routes each task to the right role, streams per-agent thoughts into the chat, and every file-changing tool call passes an approval gate before it touches disk. Failed tasks automatically re-route to the debugger role.

**Launching a team:** open the Agents view, pick a preset, hit *Launch team*, type your goal, and press Enter (or use the palette's *Agents* commands). The orchestrator plans a task DAG and starts executing immediately; progress streams into the AI chat.

#### Native tool calling

Providers that support function calling natively (OpenAI protocol, Anthropic Messages protocol) receive all 21 agent tools as real JSON-schema tool definitions instead of parsing them out of free text:

- **OpenAI-compatible providers** get `tools: [{ type: 'function', function: { name, description, parameters } }]` with `tool_choice: 'auto'`; streamed `delta.tool_calls` chunks are accumulated into complete calls.
- **Anthropic** gets `tools: [{ name, description, input_schema }]`; streamed `tool_use` blocks and `input_json_delta` fragments are assembled into complete calls.
- The orchestrator prefers native `toolCalls` from the response and falls back to text parsing for providers without the feature (Gemini, some local servers), so no capability is lost either way.
- Native calls are filtered through each role's tool allowlist, keeping read-only roles read-only regardless of what the model emits.

This makes agent runs dramatically more reliable on structured tool use — no more malformed JSON blocks or missed tool calls from strong function-calling models.

#### Resumable runs

Every agent run checkpoints itself into `.purple/run.json` (debounced, ~1.5 s after plan or task-state changes):

- The goal, mode, and full task list with statuses are saved; tasks that were mid-flight when the app closed are restored as `pending`.
- If the IDE exits during a run, reopening the project shows a **Resume** card in the Agents view with the goal and progress (`2/5 tasks done`); one click replays the same run with project context and memory intact.
- Runs whose tasks are all finished (done or failed) are cleared automatically — the checkpoint only ever describes something actually resumable.
- Invalid or missing roles in a restored checkpoint are coerced to `backend` so a run can always continue.

#### Self-review loop

When a run finishes, the orchestrator automatically re-reviews every file the run touched with the **reviewer** role (read-only, one-shot):

- The reviewer returns structured findings (`file`, `line`, `severity`, `issue`) or a clean verdict; the review event streams into the chat as reviewer thoughts.
- Actionable findings become **fix tasks** — routed to the right role by file extension (`.tsx`/`.css` → frontend, `.sql` → database, `.py`/`.go`/`.rs` → backend, `.yml` → devops, `.md` → docs, test files → tester) — and the scheduler runs again.
- The loop runs at most **2 review passes**; a clean review (or a failed fix) ends it. Fix tasks are checkpointed like any other task, so interrupted review loops resume too.

#### Token budget & estimates

- **Pre-launch estimate** — typing a goal in the Agents view shows an estimated cost (~tokens, model calls, task count) before you launch; a warning appears when the estimate exceeds your budget.
- **Live burn-down** — the agent strip in the AI chat shows tokens spent so far in the run (in + out, and against the budget when one is set), updated with every task event.
- **Budget guard** — set a per-run token limit in Settings → AI (**Run token budget**); when the run exceeds it, the orchestrator stops cleanly with an explanation instead of burning the rest of your quota. 0 = unlimited.

### Security manager

`src/main/securityManager.ts` guards both the IDE and the agents:

- **Secret scanning** — the workspace is scanned when a folder opens and on demand (`Settings → Security → Scan Workspace`, or the command palette's *Security: Scan Workspace*). Detects AWS/OpenAI/Anthropic/Google/Slack/GitHub credentials, private key blocks, JWTs and hardcoded `password = "…"`-style assignments; placeholder values (`your-…`, `<…>`, `${…}`, test fixtures) are ignored. Saving a file re-scans it in the background.
- **Command guard** — shell commands issued by AI tools (`run_code`) pass a verdict check: destructive commands (`rm -rf /`, `mkfs`, `dd of=/dev/…`, fork bombs, shutdown) and privilege escalation (`sudo`, piped remote scripts) are blocked outright; risky-but-legitimate ones (`git push --force`, `npm publish`) run with a warning. Everything lands in the audit log.
- **Write guard** — an AI tool cannot write a file containing critical credentials; the write is refused with an explanation pointing to environment variables.
- **Protected files** — `.env` (and variants), `.git-credentials`, `.npmrc`, `.netrc`, `id_rsa`/`id_ed25519`, `credentials.json`, and `*.pem`/`*.key`/`*.p12`/`*.pfx`/`*.keystore`/`*.jks` files are invisible to agent tools by default: `read_file` is refused, `write_file`/`edit_file`/`apply_patch`/`delete_file` are always refused (even with read access), and workspace search skips them. Reads can be selectively enabled with the *Allow AI to read .env files* toggle in `Settings → Security`; the choice persists per-project in `.purple/security-policy.json`.
- **Audit log** — last 100 security events, visible in `Settings → Security`.

### AI engine

`src/main/aiEngine.ts` is the runtime between the IDE and the models:

- **Canonical context assembly** — one `buildContext()` composes role identity → project context (`.purple/purple.md`) → workspace memory → security guard rails → relevant files, in that order, for the planner and every task role.
- **Output sanitization** — every model response is redacted for credential-shaped strings before it is parsed, applied, or displayed, so an echoed or hallucinated secret can never reach your workspace.
- **Usage ledger** — per-role token accounting (calls, tokens in/out), reported in `Settings → Security` alongside the audit log.

### `.purple/purple.md` — self-updating project context

Every project you open gets a hidden `.purple/` directory at its root (treated like `.vscode`/`.claude` — hidden from the explorer and file watcher). Inside, `purple.md` is generated and maintained by the IDE:

- **Project root and detected stack** (Electron, React, Python, Go, Rust, … from manifest files)
- **Full project tree** (depth-limited, respects ignores) and key file summaries
- **Rolling activity log** of agent plans, task completions and file changes (last 40 entries)

Every sub-agent — the planner and each task-running role — has this file injected into its prompt before doing anything, so agents always know the project they are standing in. The file is rebuilt automatically (debounced) whenever you open a folder, save a file, or an agent finishes a task, and the activity log carries across rebuilds. Commit it, git-ignore it, or edit it freely — it will be recreated as needed.

### Skills

Teach your agents project-specific rules with markdown files. Drop `.md` files into `<project>/.purple/skills/` (per project, shareable via git) or the app's `skills/` folder under user data (global) — each file's first heading becomes the skill name and the body its instructions:

```markdown
# Review Go code for error handling
Always check that errors are wrapped with %w and never discarded...
```

Skills are matched to tasks by keyword overlap between the task text (goal, description, expected files) and each skill's content; the best-matching skills (up to 2) are injected into the agent's prompt as a **Skills** block. The Agents view lists all loaded skills with a reload button.

### MCP server (optional sidecar)

```bash
cd mcp-server
npm install
npm run dev        # ts-node-dev on Express
npm run build && npm run start
```

Endpoints: `GET /health`, `POST /mcp/context`, `POST /mcp/query`.

---

## Keyboard shortcuts

All bindings live in one registry (`src/shared/commands.ts`) shared by the menu, the command palette and the window key handler. `Cmd` on macOS, `Ctrl` on Windows/Linux unless noted.

### File & edit

| Shortcut | Action |
| --- | --- |
| `Cmd/Ctrl+N` | New file |
| `Cmd/Ctrl+O` | Open file |
| `Cmd/Ctrl+Shift+O` | Open folder |
| `Cmd/Ctrl+S` | Save |
| `Cmd/Ctrl+Shift+S` | Save as |
| `Cmd/Ctrl+W` | Close editor |
| `F5` | Run active file |

### Navigation & views

| Shortcut | Action |
| --- | --- |
| `Cmd/Ctrl+P` | Quick open (files) |
| `Cmd/Ctrl+Shift+P` | Command palette |
| `Cmd/Ctrl+B` | Toggle sidebar |
| `Cmd/Ctrl+J` | Toggle bottom panel |
| `Ctrl+\`` | Toggle terminal |
| `Ctrl+Shift+\`` | New terminal |
| `Shift+Cmd/Ctrl+E` | Focus explorer |
| `Shift+Cmd/Ctrl+F` | Focus search |
| `Ctrl+Shift+G` | Focus source control |
| `Shift+Cmd/Ctrl+M` | Show problems |
| `Ctrl+-` / `Ctrl+Shift+-` | Navigate back / forward |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | Next / previous editor |

### AI & app

| Shortcut | Action |
| --- | --- |
| `Cmd/Ctrl+Alt+B` | Toggle AI chat panel |
| `Cmd/Ctrl+Alt+A` | Show agents view |
| `Cmd/Ctrl+,` | Open settings |
| `Shift+Cmd/Ctrl+/` | Keyboard shortcuts overlay |

In-editor: `Ctrl/Cmd+F` find & replace, multi-cursor and folding follow standard Monaco bindings.

---

## Development

```bash
npm install
npm run start        # build + launch the desktop app
npm run dev          # same as start
npm run build        # build renderer (Vite) + main process (tsc)
npm run build:react  # renderer only
npm run build:electron  # main process + preload copy
npm run pack         # package for current platform (electron-builder --dir)
npm run dist         # build distributable for current platform
npm run generate-icons  # regenerate app icons into build/
```

Preload must be `.cjs` (CommonJS) — the Electron sandbox rejects ESM imports there. The app loads via `loadFile()`; there is no Vite dev server.

### Project layout

```
src/
  main/                 Electron main process
    index.ts            BrowserWindow, IPC handlers, app menu
    preload.cjs         contextBridge API (90+ methods)
    agents/             Orchestrator, roles, model router, patch engine, memory
    toolExecutor.ts     Tool dispatch + approval gates
  renderer/
    components/         Workbench, TitleBar, ActivityBar, AIAgent, Panel, …
    workbench/          Layout state, commands, AI session, editor session
    styles/
      tokens.css        THE design system — all colors/gradients/radii live here
      shell.css         Workbench chrome (wb-*) styles
      app.css           Feature styles (AI panel, quick open, markdown, …)
    skills/             Markdown skill loader
    monacoTheme.ts      Per-theme Monaco color definitions
mcp-server/             Optional Express MCP sidecar
scripts/                Launchers, icon generator, version manifest
docs/screenshots/       UI screenshots
```

**Design tokens:** `src/renderer/styles/tokens.css` is the only file that defines color. Both stylesheets consume its semantic variables (`--wb-*`); themes are classes (`theme-purple-dark`, …) applied to `<html>`, and design styles are a `data-design` attribute (`modern` | `classic` | `neon`) on the same element — the attribute blocks re-map tokens (radii, gradients, shadows) on top of any theme.

---

## Settings

Open via the gear in the status bar, the title bar, or the command palette.

| Category | Options |
| --- | --- |
| **Appearance** | Theme (4), Design style (Modern / Classic / Neon), UI font size |
| **Editor** | Font size, word wrap, minimap |
| **AI** | Model picker, temperature, tools enabled |
| **Security** | Workspace secret scan, findings by severity, audit log, AI engine token ledger |
| **About** | App/Electron/Chrome/Node versions, platform, check for updates / restart to update |

Settings persist to `localStorage` (`purple-settings-v2`).

---

## Updates (built-in updater)

Purple IDE ships a full auto-updater (electron-updater on a GitHub Releases feed):

- **Automatic checks** on launch and every 6 hours afterwards; updates download in the background and install on quit by default
- **In-app UI**: a status-bar chip appears while an update is available/downloading/ready (click it to open details), and `Settings → About` shows live status with **Check for Updates** and **Restart to Update** buttons
- **Required (critical) updates** — flagged via `version.json` (`critical: true` or `minimumVersion`) — install automatically after a short countdown, held back while any editor has unsaved changes
- **Works on macOS, Windows and Linux**; unsigned macOS builds install on quit instead of silently
- The feed repository comes from `build.publish` in `package.json` (or the `PURPLE_UPDATE_REPO=owner/repo` override)

## Releasing an update

The git tag is the single source of truth for the version. `package.json` is the only place a version is written; the release manifest is generated from it at build time.

1. Adjust release policy in `update-policy.json` if needed (`critical`, `minimumVersion`, `notes`). It deliberately contains no version.
2. Cut the release and push the tag:

```bash
npm version patch        # or minor / major
git push --follow-tags
```

3. CI (`.github/workflows/release.yml`) builds all installers, generates `version.json`, and publishes the GitHub release for `v<version>`.

`version.json` is served from the newest release (`releases/latest/download/version.json`) so the policy a client reads always belongs to a real, downloadable release. A tag that disagrees with `package.json` fails the release job.

### Update behavior

Installed builds check for updates on launch, every 6 hours, from **Help → Check for Updates…**, the command palette (**Check for Updates**), and **Settings → About**.

- **Normal update:** a dialog offers **Install Now** or **Later**; choosing Later installs it when the app quits.
- **Critical update** (`critical: true` in `update-policy.json`, or a running version below `minimumVersion`): no prompt. It installs silently once no editor has unsaved changes (5-second grace period), or when the app quits otherwise.

Silent updates on macOS require a signed and notarized build; unsigned builds can download but may be blocked from applying.

The target repository is configured in `package.json` under `build.publish`, and can be overridden with `PURPLE_UPDATE_REPO="owner/repo"`.

---

## Screenshots

**Purple Dark** (Modern design style)

![Purple Dark](docs/screenshots/after-purple-dark.png)

Design styles on the same theme: [Neon](docs/screenshots/design-neon.png) · [Classic](docs/screenshots/design-classic.png)

More themes: [Dark Modern](docs/screenshots/after-dark-modern.png) · [Light Modern](docs/screenshots/after-light-modern.png) · [High Contrast](docs/screenshots/after-high-contrast.png)

---

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| macOS: "app can't be opened" | Right-click → **Open**, or allow it in System Settings → Privacy & Security |
| Terminal panel empty on Linux | Ensure `bash` exists; the PTY spawns your default shell |
| Ollama models not listed | Confirm `curl localhost:11434/api/tags` responds |
| Update never installs silently on macOS | Expected on unsigned builds — updates install on quit instead |
| Renderer shows wrong theme on first paint | Purple Dark is the default; clear `localStorage` to reset |

## License

MIT

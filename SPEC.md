# Comitiva — Specification

> **Comitiva — agentic chat for your whole team.**
>
> This document is the source of truth for what the product is and how it is organized. Technical detail (classes, commands, data model, flows) lives in `docs/design.md`. The roadmap by phase is in section 6; the current state is in `docs/STATUS.md`.

### 1. Vision

An open source desktop application where users register **connections** to LLMs (APIs or command-line harnesses such as Claude Code and Codex), create **agents** with a role and a set of **tools** (local folders, Google Drive, any MCP server), and talk to all of them in a **Slack-style chat** interface, with many conversations running in parallel. Later, a **hub** in Laravel lets teams share agents and conversations, and a **web interface** reaches the hub without the desktop. The hub comes in two editions: an open source **community edition** teams host themselves, and the **official hosted hub** at `app.comitiva.dev`, billed by usage, which adds a closed enterprise layer (ADR 0015). **Guidelines** written once (or imported from an `AGENTS.md`) give each agent only the instructions that apply to it. Agents can then ask one another for help (`@Agent`), and an agent on a hub can be shared as a **contact**: a link another person's AI uses to talk to it.

What it is not: a coding tool. Nothing in the core assumes Git, repositories or a terminal. Those can come in as an MCP server like any other tool.

### 2. Principles

1. **Generic by default.** Agents can research, write, review, organize files. Code is just one case.
2. **The runner is the product.** All execution logic (adapters, tool loop, MCP, streaming, cancellation, usage) lives in an independent Node process with its own protocol. Electron is a client of it. Any other shell (NativePHP, CLI, server) can be too.
3. **Local-first.** Without the hub, everything works offline with SQLite. The hub is optional and syncs.
4. **Secrets never in plain text.** API keys and OAuth tokens go through Electron's `safeStorage`, outside SQLite.
5. **The user sees and controls what the agent does with files.** Reading inside the roots is free; writing asks for approval; outside the roots is denied.
6. **Shared contract, not shared code.** Desktop (TS) and hub (PHP) share the JSON schemas for messages, blocks, events and entities, published in `packages/contract`. Each side implements them as best fits its world. The hub lives in its own repository and pins a release of the contract (ADR 0015).

### 3. Domain concepts

```
Connection ──1:N──▶ Agent ──1:N──▶ Conversation ──1:N──▶ Message
                      │                                      │
                      ├── N:M ── ToolServer               UsageRecord
                      ├── N:M ── Guideline (also by scope: all, tags)
                      └── roots[] (directories + mode)
```

**Connection** — a way to reach an LLM.
`id`, `name`, `kind` (`api` | `cli`), `provider` (`anthropic`, `openai-compatible`, `google`, `ollama`, `claude-code`, `codex`, `gemini-cli`, …), `config` (JSON per provider), `secretRef`, `enabled`, `createdAt`. Action: test connection.

**ToolServer** — an MCP server.
`id`, `name`, `transport` (`stdio` | `http`), `command`, `args`, `env` (sensitive values via `secretRef`), `url`, `headers`, `builtin` (bool), `enabled`. Built-ins in v1: `filesystem` and `google-drive`. The user can register any other.

**Agent** — a persistent persona.
`id`, `name`, `avatar` (`{ color, emoji? }`: a palette color and an optional emoji, else initials), `connectionId`, `model` (optional; else the connection's default), `role` (system prompt), `params`, `toolServerIds[]`, `roots[]` (`{ path, mode: 'read' | 'readwrite' }`), `permissionPolicy` (`ask` | `allow-writes` | `read-only`), `fallbackConnectionIds[]` (Phase 10), `tags`, `guidelineIds[]`.

**Guideline** — a named block of Markdown (instructions, rules or reference data) added to the system prompt of the agents it reaches, after their role (ADR 0020).
`id`, `name`, `content`, `scope` (`all` | `tags` | `agents`), `agentTags[]`, `position`. It reaches every agent (`all`), the agents with any of its tags (`tags`), and any agent that picks it (`guidelineIds`); `agents` means picks only. Each agent gets only the guidelines that reach it, in `position` order. They come in from an `AGENTS.md` or `CLAUDE.md` (one per `##` section) and go out as one. Personal only until Phase 9.

**Conversation** — `id`, `agentId`, `title`, `status` (`idle` | `running` | `awaiting-approval` | `error`), `harnessSessionId`, `archived`, `lastActivityAt`.

**Message** — `id`, `conversationId`, `role` (`user` | `assistant` | `tool`), `content: Block[]`, `status` (`streaming` | `complete` | `cancelled` | `error`), `createdAt`.
Blocks follow the Anthropic Messages API format as canonical: `text`, `image`, `document`, `tool_use`, `tool_result`. Adapters translate to the provider's format.

**ToolApproval** — approval record: `id`, `conversationId`, `toolUseId`, `toolServerId`, `toolName`, `input`, `decision` (`allow` | `deny` | `allow-always`), `decidedAt`.

**UsageRecord** — `id`, `connectionId`, `agentId`, `conversationId`, `messageId`, `provider`, `model`, `inputTokens`, `outputTokens`, `cacheReadTokens`, `cacheWriteTokens`, `estimated` (bool), `estimatedCostUsd`, `costSource` (`table` | `override` | `harness`), `costEstimated` (bool), `latencyMs`, `createdAt`.
`inputTokens` is always net of `cacheReadTokens`; adapters normalize, because providers disagree. Cost is computed when the row is written, from the versioned table in `packages/runner` plus the user's corrections, and a cost a CLI harness reported itself wins (ADR 0011).

**Hub workspaces** (Phase 8, ADR 0017) — a **Workspace** on a hub has **members** (`owner` | `admin` | `member`), joined by **invitation** links. It holds **shared agents** (the agent without its connection, folders and local tools: a provider and model instead), **workspace tool servers** (`http` only; secret header values stay on each desktop), and their conversations, messages and reported usage. Each member **links** a shared agent to one of their own connections (plus, optionally, their own folders and local tools); the link stays on their desktop. Whoever sends a message runs the turn on their desktop and publishes it to the hub. Everything else (connections and keys, Personal agents and conversations, stdio servers, harness sessions) stays on the machine: the window shows either **Personal** or one workspace at a time.

### 4. Architecture

```
repo/
├── packages/
│   ├── contract/     # zod schemas + generated JSON Schema: entities, blocks, events, runner protocol
│   ├── runner/       # Node process: adapters, MCP, tool loop, engine, usage. No Electron.
│   └── mcp-servers/  # built-in MCP servers: filesystem (with roots), google-drive, documents (future)
├── apps/
│   ├── desktop/      # Electron: main (runner client, SQLite, secrets, IPC) + React renderer
│   └── web/          # Phase 9: React served by the hub, reuses desktop components
├── docs/
├── SPEC.md
└── CLAUDE.md
```

Sibling repositories under `comitiva-dev` (ADR 0015): `hub` (Phase 8, the Laravel hub, community edition, Apache-2.0), `hub-enterprise` (private: the enterprise package and the deployment of the hosted hub) and `comitiva.dev` (the static site).

**Desktop stack:** Electron + electron-vite, React 19, TypeScript strict, Tailwind, Zustand, SQLite via better-sqlite3 with Drizzle migrations (ADR 0003), zod-typed IPC, vitest, Playwright.

**Runner stack:** Node 22+, TypeScript, `@modelcontextprotocol/sdk`, official Anthropic SDK, OpenAI-compatible client, Gemini client, fetch for Ollama. No dependency on Electron or a database: the runner is stateless with respect to persistence; it receives the history and returns events. The shell persists. The desktop runs it with the Electron binary in Node mode (`ELECTRON_RUN_AS_NODE`, ADR 0002); any Node ≥ 22 can run it standalone.

**Hub stack:** Laravel 13, Reverb, Sanctum, Postgres, Pest, in its own repository (`comitiva-dev/hub`, Apache-2.0). Implements the `contract` in PHP (validation via generated JSON Schema, copied from a pinned release). Billing, plans, usage policies, identity and audit sit behind interfaces with community defaults; the private enterprise package rebinds them for the hosted hub (ADR 0015).

#### 4.1 Runner protocol

Child process of the shell, JSON lines on stdin/stdout, one line per message. The shell may restart it; the runner keeps no state across restarts other than open MCP sessions.

Requests (shell → runner):

```ts
type RunnerRequest =
  | { id; type: 'ping' }                                         // → { version, protocolVersion }
  | { id; type: 'connection.test'; connection; secret? }
  | { id; type: 'connection.listModels'; connection; secret? }
  | { id; type: 'toolServer.start'; toolServer: ToolServerLaunch; roots? }  // opens (or reuses) the MCP client, returns tool list
  | { id; type: 'toolServer.stop'; toolServerId }
  | { id; type: 'run.start'; runId; conversationId; agent; connection; secret?; messages: Message[]; harnessSessionId?; alwaysAllowed?; toolServers?: ToolServerLaunch[] }
  | { id; type: 'run.cancel'; runId }
  | { id; type: 'run.approval'; runId; toolUseId; decision: 'allow' | 'deny' | 'allow-always' }
  | { id; type: 'shutdown' }
```

Events (runner → shell), always with `runId` when they belong to a run. Run events also carry `ts` (emission time, epoch ms) for latency measurement:

```ts
type RunnerEvent =
  | { type: 'response'; id; ok: true; result } | { type: 'response'; id; ok: false; error }
  | { type: 'run.session'; runId; harnessSessionId }
  | { type: 'run.text_delta'; runId; text }
  | { type: 'run.block'; runId; block: Block }                   // complete block (image, tool_use...)
  | { type: 'run.tool_call'; runId; toolUseId; toolServerId; toolName; input; requiresApproval: boolean }
  | { type: 'run.tool_result'; runId; toolUseId; output; isError; durationMs }
  | { type: 'run.usage'; runId; inputTokens; outputTokens; cacheReadTokens?; cacheWriteTokens?; estimated }
  | { type: 'run.done'; runId; stopReason }                      // stopReason 'cancelled' after run.cancel
  | { type: 'run.error'; runId; code; message; retryable }       // code = stable AppError code
  | { type: 'log'; level; message }
```

A `ToolServerLaunch` is a ToolServer with its secrets resolved by the shell (plain env and header values, per request, never persisted by the runner).

Every run ends with exactly one terminal event (`run.done` or `run.error`). Cancelling is not an error: it ends with the usage known so far (estimated if the provider had not reported it) and `run.done { stopReason: 'cancelled' }`. If the runner process dies, the shell reports `run.error { code: 'runner_crashed', retryable: true }` for its active runs. The full protocol reference is in `docs/architecture.md`.

#### 4.2 Connection adapters

```ts
interface ProviderAdapter {
  id: string; kind: 'api' | 'cli';
  capabilities: { streaming; tools; resume; listModels; usage; images };
  testConnection(config, secret?): Promise<TestResult>;
  listModels?(config, secret?): Promise<ModelInfo[]>;
  run(input: RunInput, ctx: RunContext, signal: AbortSignal): AsyncIterable<AdapterEvent>;
}
```

`RunContext` gives the adapter `tools` (definitions aggregated from the agent's MCP servers) and `callTool(toolUseId, name, input)`, which already goes through the permission policy and returns the result or a denial.

- **API** (`anthropic`, `openai-compatible`, `google`, `ollama`): the runner controls the loop. Streaming → `tool_use` → `ctx.callTool` → `tool_result` → new call, until a `stopReason` without tools, with a configurable iteration limit.
- **CLI** (`claude-code`, `codex`; `gemini-cli` later): the runner starts the binary once per turn in non-interactive mode with streaming JSON output, the prompt on stdin, and translates lines into `AdapterEvent` (ADR 0007). The working directory is the agent's first `readwrite` root (Phase 5), else the connection's working directory, else `<userData>/workspaces/<conversationId>`. The harness keeps the conversation history and is resumed by `harnessSessionId`; without one, or when the harness lost it, the history is replayed into a new session. The harness runs isolated from the user's own CLI settings and MCP servers, with only its own login. Tools (Phase 5, ADR 0009): the runner writes a temporary MCP configuration whose only server is its own proxy (`mcp-proxy.cjs`) and passes it to the binary (Claude Code `--mcp-config`; Codex `-c mcp_servers.comitiva.…`). The proxy forwards the harness's tool calls to the runner over a local socket, so they go through the same permission gate and approvals as API runs, and the runner stays the only MCP client of the agent's servers. When the agent has the built-in `filesystem` server, the harness's native file tools are turned off (Claude Code: `--tools WebSearch,WebFetch`) or, when that is not possible (Codex's `apply_patch`), confined by a read-only sandbox, so every write goes through the built-in server. Codex streams one message at a time (its `exec --json` has no token deltas).

#### 4.3 Tools and permissions

- The runner keeps one MCP client per enabled `ToolServer` (per set of roots for the built-in `filesystem` server), started on demand, reused across runs and restarted after a crash. It is the only MCP client of every server, for API and CLI runs alike (ADR 0009).
- Every tool call goes through the runner's permission gate: read-only tools run; others emit `run.tool_call` with `requiresApproval` and wait for `run.approval`, unless `allow-always` is recorded for that agent and tool or the policy is `allow-writes`; under `read-only` they are not offered at all.
- Built-in **`filesystem`** server: receives the agent's roots and modes as arguments; exposes `list_dir`, `read_file`, `search`, `write_file`, `create_dir`, `move`, `delete`. Any path outside the roots is rejected in the server, not only in the UI, symlink escapes included. It exposes its write tools only when started by the runner, which asks before every write (`--gated-by-client`).
- Built-in **`google-drive`** server (our own, ADR 0010): OAuth done by the desktop (loopback + PKCE) with the user's own OAuth client, tokens in `safeStorage`, and a fresh access token injected via env each time the server starts (refreshed by the desktop). One Google account per app. Exposes `search`, `read` (Google Docs as Markdown, Sheets as CSV, Slides as text), `create`, `update`, `move`. Like the filesystem server, it registers write tools only when started by the runner, so writes follow the same approval policy.
- Third-party servers: tools classified by `readOnlyHint`/`destructiveHint` (MCP annotations) to decide whether they ask for approval; without annotations, they ask. The Tools screen tests a server (saved or not yet saved) and lists its tools with those annotations.
- In the UI: each tool call is a collapsible block with name, arguments, result and duration. An approval request is an inline card with **Allow**, **Deny**, **Always allow for this agent**. While waiting, the conversation is `awaiting-approval` and the sidebar flags it.

#### 4.4 Boundaries

- Renderer → `Backend` (interface): `LocalBackend` over IPC for Personal; `RemoteBackend` over the hub's REST API and WebSocket for a workspace (Phase 8), through a `HubTransport` that goes over IPC on the desktop (main holds the token and the socket) and will be fetch in the web UI. The UI knows nothing beyond `Backend`.
- Hub (Phase 8) → the source of truth for workspaces, with no offline merge. In this phase it runs nothing: a desktop takes a conversation's run lock, publishes its runner's events in numbered batches under a lease, and finishes with the final content and usage; the hub numbers every event with the conversation's `rev` and broadcasts it, so every member sees one ordered stream (ADR 0017). Its payloads are the contract's, copied at a pinned `contract-v*` tag (ADR 0016).
- Main → `RunnerClient`: the single point that talks to the runner process. Persists events, resolves secrets, handles restarts.
- Hub → runs only API connections and `http` MCP servers. `stdio` servers and CLI harnesses only exist on desktops. An online desktop can register as the **workspace runner** (Phase 9+) to execute those on behalf of the team.

### 5. User interface

Three columns, Slack style:

- **Sidebar**: agents with avatar, status (idle / responding / awaiting approval / error) and unread count. Shortcuts to Connections, Tools, Usage, Settings.
- **Center**: conversations of the selected agent and the open chat. Markdown, code with copy, collapsible tool blocks, approval cards, streaming cursor, cancel, retry.
- **Guidelines** screen: the list in prompt order (move up and down), each with its scope and how many agents it reaches; add, edit, delete; import and export an `AGENTS.md`. The agent form lists them with checkboxes, and shows which ones already reach the agent by scope or tag.
- **Right panel**: agent details with editable role, active roots and tools, conversation usage.
- **Composer**: Enter sends, Shift+Enter adds a line break, Esc stops, text and image attachments (button, drop, paste).
- **Quick switcher** (`Cmd/Ctrl+K`): agents, conversations and full-text search over messages.
- **Keyboard shortcuts** for every menu command, listed with `Cmd/Ctrl+/`; a native menu.
- **Settings**: language, the hub (address, sign in or create an account), updates, export and import of agents, shortcuts.
- **Workspace switcher** (top of the sidebar): Personal, the hub's workspaces, new workspace, join with a link; who is online. A **Workspace** screen for members, roles, invitations, leaving. A shared conversation shows who wrote each message and whose computer runs a reply; only that member answers its approvals.
- Light/dark theme (follows the system); i18n (en, pt-BR), chosen in Settings or from the system.

### 6. Roadmap

| Phase | Deliverable | Done when |
|---|---|---|
| 0 | Monorepo, docs, CI, **spike**: minimal runner with Anthropic adapter + Electron showing two conversations streaming in parallel with cancel | Spike works; architecture decision confirmed in an ADR |
| 1 | Complete API connections, secure secrets, connections screen | Four providers test and list models |
| 2 | CLI harnesses (Claude Code, Codex), session resume | A turn with streaming and cancellation in both |
| 3 | Agents: CRUD, role, model, avatar | Agent shows up in the sidebar |
| 4 | Full chat with parallelism, persistence, retry, auto-title | Two agents respond at the same time |
| 5 | Tools: `ToolServer`, MCP client in the runner, tool loop for APIs, `filesystem` server with roots and approvals, MCP passthrough to harnesses | Agent reads and creates a file in an allowed directory, a write asks for approval, outside the root is denied |
| 5b | Google Drive: OAuth, built-in server, registering third-party MCP servers in the UI | Agent reads a Google Doc and creates another one with approval |
| 6 | Usage: records, pricing, dashboard, export | Dashboard matches the records |
| 7 | Polish and v0.1.0: attachments, search, export/import, i18n, packaging, auto-update | Release published |
| 8 | Laravel hub in `comitiva-dev/hub`: auth, workspaces, sync of agents and conversations, Reverb, `RemoteBackend` in the desktop | Two desktops see the same conversation live |
| 8b | Guidelines: Markdown blocks for every agent, agents with a tag, or agents that pick them, added to the system prompt after the role; import and export as `AGENTS.md` (Personal) | An agent's run gets the role and then exactly the guidelines that reach it, in order, after importing them from an `AGENTS.md` |
| 8c | Agents asking agents (Personal, ADR 0021): each agent has a short description and a list of the agents it may ask; it asks one through a built-in tool, shown as `@Agent` in the chat, on its own or because the user mentioned it; the asked agent answers in a linked conversation with its own tools, approvals and usage; depth, cycle and call limits | An agent asks another agent and uses its answer, and the asked agent's approval shows up in the caller's conversation |
| 9 | Web: same UI, built here and served by the hub, API and `http` MCP execution in the hub, team keys; desktop as workspace runner; workspace guidelines | A user without the desktop talks to a team API agent |
| 10 | Usage policies: limits, concurrency, fallback and connection switching | Agent switches connection when it hits a limit |
| 11 | Agents asking agents in a workspace: Phase 8c for shared agents, with linked conversations on the hub | A shared agent asks another shared agent, and every member sees both conversations live |
| 12 | Agent contacts: share an agent as a link; the hub serves it as a remote MCP server with an A2A Agent Card, so another person's AI (Comitiva, Claude, ChatGPT) can talk to it; a token per contact, revocation, Phase 10 limits, no write tools by default, the owner sees the conversations | Another person's Comitiva adds the link as a tool server, and its agent gets an answer from the shared agent run by the hub |

### 7. Decisions

Resolved in Phase 0 (see `docs/adr/`): name **Comitiva** and license **Apache-2.0** (ADR 0001); the runner runs as **Electron in Node mode via `ELECTRON_RUN_AS_NODE`** (ADR 0002); desktop ORM **Drizzle** (ADR 0003); canonical blocks in the Anthropic format (ADR 0004); JSON Schema generated with zod 4 (ADR 0005).

Resolved in Phase 1: on Linux without a keyring (Chromium's `basic_text` backend), Comitiva **refuses** to store API keys and explains how to get a keyring; connections without a key (Ollama, LM Studio) keep working. Obfuscated storage is only for tests and CI (`COMITIVA_ALLOW_WEAK_SECRET_STORAGE=1`).

Resolved in Phase 5: tool approvals go through the runner for API and CLI runs alike; CLI harnesses reach the agent's tools through the runner's MCP proxy, and their native file tools are turned off or sandboxed read-only when the agent has the `filesystem` server (ADR 0009).

Resolved in Phase 5b: the `google-drive` server is our own, not a community one; OAuth and token refresh live in the desktop, and the server gets a fresh access token via env per launch (ADR 0010).

Resolved in Phase 7: attachments are stored file blocks under the shell's data folder, resolved to base64 before each run, and providers without image support get a note instead of an error (ADR 0012); agents, connections and tool servers move between installs as a versioned portable bundle with no secrets (ADR 0013); installers for macOS, Windows and Linux update themselves from GitHub Releases, signing waits for certificates (ADR 0014).

Resolved in Phase 6: prices ship with the runner as one versioned JSON, cost is frozen into the row at write time rather than computed on read, and a CLI harness's cost is shown as an *equivalent* that a subscription may not bill (ADR 0011).

Resolved in Phase 8: the hub consumes the contract as a build-time copy of its JSON Schemas at a pinned `contract-v*` tag, with a drift check, not a Composer path repository (ADR 0016); the hub is the source of truth for workspaces with no offline merge, desktops execute turns with their own connections and publish them under a run lock and a lease, and only the executing member answers approvals (ADR 0017).

Resolved after v0.2.0: guidelines are named Markdown blocks with a scope (every agent, agents with a tag, or agents that pick them); the shell resolves which reach an agent and the runner appends them to the system prompt after the role; they move in and out as an `AGENTS.md`, and stay Personal until workspaces get their own in Phase 9 (ADR 0020).

Resolved after v0.3.0: agents ask other agents through a built-in tool shown as `@Agent`, only those on their own list; the asked agent answers in a linked conversation under the stricter of the two permission policies, and only its answer goes back; Personal first, workspaces in Phase 11 (ADR 0021).

Resolved after v0.1.0: the hub lives in its own repository as an AGPL-3.0 community edition with a CLA; a private Laravel package adds billing and the other enterprise features for the official hosted hub at `app.comitiva.dev`; the contract and the web UI stay in this repository, and the hub pins their releases (ADR 0015). The hub is licensed under Apache-2.0 like this repository, with no CLA, so anyone can build an enterprise layer on its extension points (ADR 0018).

---

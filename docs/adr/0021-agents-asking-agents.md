# 0021 — Agents asking agents: a tool call, a linked conversation, one answer back

- Status: Accepted
- Date: 2026-12-30

## Context

Users set up specialists (a developer, a copywriter, an analyst) and then
carry text between them by hand. What we want: the developer asks the
copywriter for a text, or the analyst for a review, and uses the answer.
Each agent keeps working in its own conversation, so one does not fill up
with the other's files, tool calls and drafts.

This was Phase 11. Nothing in it needs the web UI (Phase 9) or usage policies
(Phase 10) for Personal agents, so it moves up as Phase 8c. Workspaces stay
in Phase 11.

What others do: Kiro Crew (AWS, Apache-2.0) has named "bots" with a
description and free-text triggers. An agent reads that roster with a tool
(`select_crew`) and hands work over with another
(`spawn_run(crew="<name>")`), nested up to 4 levels by default. Its docs say
any bot can be delegated to by name; there is no switch to refuse. It
targets development work. We take the roster and the tool call, and add an
explicit list of who may ask whom.

## Decision

**A tool, shown as a mention.** An agent asks through a built-in tool,
`agents__ask { agent, message }`. The chat shows the call as `@Copy`, with
the request, the answer and a link to the other conversation. A plain `@Copy`
in an agent's text does nothing: parsing prose would start a run each time an
agent merely names another. A tool call also works the same for API providers
and CLI harnesses, which already reach the runner's tools through the proxy
(ADR 0009).

**The roster is in the system prompt.** `Agent` gets `description`, one short
line on what it is for (the role is a whole prompt, too long to share). After
the role and the guidelines, the runner adds `# Agents you can ask`, with the
name and description of each agent on this agent's list, and two rules: the
other agent sees only the message, so include what it needs; and when the
user writes `@Name`, ask that agent. With an empty list there is no section
and no tool, and the prompt is what it was before.

**Each agent lists the agents it may ask** (`Agent.callableAgentIds`), empty
by default. The list is the user's consent, so asking does not itself need an
approval.

**The user can mention too.** `@` in the composer completes the names on the
current agent's list. The current agent still receives the message and does
the asking; a mention does not redirect the message.

**The shell runs the asked agent; the runner only waits.** `run.start`
carries the resolved roster. On a call, the runner emits `run.agent_call` and
waits for a `run.agent_result` request. Main starts an ordinary turn through
`RunEngine`, with the asked agent's own connection, model, guidelines, tools
and folders. The runner never learns another agent's key from this run.

**One linked conversation per caller conversation and asked agent.** It holds
`parentConversationId`, and later calls continue it, so "make it shorter"
works. It is listed under the asked agent, marked with who asked, and the
user can open it and write in it. The request is a `user` message with
`askedBy` (the agent), so it is not shown as the user's words. If that
conversation is busy, the call returns `conversation_busy`.

**Only the final answer goes back:** the text after the asked agent's last
tool call, or all its text if there is none after it. A failed or cancelled
run comes back as an error result, and the caller carries on. The first
version passes text only, no attachments. A path in the message helps only if
the asked agent has that folder too.

**Permissions never widen through a call.**

- The asked agent runs under the stricter of its own policy and the caller's
  effective one (`read-only`, then `ask`, then `allow-writes`). A read-only
  agent cannot get a file written by asking another agent. Allow-always
  decisions recorded for the asked agent still apply under `ask`.
- Its approvals show in both conversations, naming the agent that wants to
  act. They are one approval: answering in either place settles it.
- A CLI harness's native tools are outside the gate (ADR 0007), so this rule
  does not reach them. The agent form says so when such an agent is added to
  a list.

**Limits, fixed in the first version:**

- No cycles: an agent already in the chain cannot be asked.
- At most 3 agents in a chain, the first included.
- At most 10 calls per user message, counted over the whole chain.
- A call ends with `timeout` after 25 minutes, below the 30-minute MCP
  timeout the harnesses get.
- Calls run one at a time, like every tool today.

Cancelling a turn cancels everything it asked for. Cancelling only the asked
agent returns an error to the caller.

**Usage belongs to who ran.** The asked agent's run writes its own
`UsageRecord`. The caller's conversation shows its own usage and, on a
separate line, that of the agents it asked.

**Personal only, for now.** Workspace runs get no roster. There, the other
agent may be linked to another member's connection, or to none, and the
linked conversation needs hub payloads and a run lock of its own.

## Consequences

- Contract: `Agent.description`, `Agent.callableAgentIds`,
  `Conversation.parentConversationId`, `Message.askedBy`,
  `RunStartRequest.agents`, the `run.agent_call` event and the
  `run.agent_result` request. New fields are optional or have defaults. No
  hub payload changes on purpose; check the generated schemas before
  deciding whether a `contract-v*` tag is needed.
- Desktop: one migration (the columns, plus a join table that cascades when
  either agent is deleted). `RunEngine` learns parent and child runs: cancel,
  delete and quit must settle a waiting caller exactly once.
- **The harness idle timeout has to change first.** `CliHarnessAdapter` kills
  a harness after 10 minutes without output, and a harness waiting on a tool
  call may print nothing. From reading the code, an approval left waiting for
  more than 10 minutes can already hit this, despite the 30-minute MCP
  timeout. The timer must pause while a call from that run is open.
- The caller's context stays small, but total tokens may go up: the asked
  agent has its own prompt and does its own work. We describe this as focused
  context, not as savings.
- An answer is model output that may repeat text from files or the web. It
  reaches the caller as a tool result, never as a user message, and the
  caller's own gate still applies to what it does next.
- The portable bundle (ADR 0013) carries `description` but not the lists,
  like guidelines.
- Rejected: parsing `@Name` in replies (above); one group conversation shared
  by all agents, because each would pay for and be distracted by everyone's
  context; letting every agent ask every other by default, because the roster
  would grow every prompt and permissions would be implicit.
- Later: parallel calls, attachments, configurable limits (Phase 10).

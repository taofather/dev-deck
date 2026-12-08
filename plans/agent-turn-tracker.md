# Plan: Agent turn tracker (request/response bullets)

Date: 2026-12-07. Scope: `src/Sessions.jsx`, `src/styles.css`, plus two small props in `src/main.jsx` and `src/Note.jsx`.
Workflow: ponytail (laziest correct diff). No commits: leave changes in the working tree.

## Goal

In the agent chat, group the flat log into turns (one request + its response) and show them as a bullet index.
The index is visible in full screen panel mode. Each bullet is clickable (jump) and actionable (mark, re-ask, copy,
send to a note).

## Facts the implementer needs (verified 2026-12-07)

- `chat.log` is a flat array of `[role, text]`, role ∈ `user | agent | tool | error`. No ids, no timestamps.
  Live runs append in `useRunChat` (`Sessions.jsx` ~L177); history reloads from the bridge transcript
  (`loadHistory`, `src/agent-bridges/claude.mjs` L81), same order.
- `ChatLog` (`Sessions.jsx` ~L220) renders the log; shared by `Sessions` (panel) and `page-agent.jsx` (Hugo drawer).
- `Sessions` is mounted in two places:
  - `NoteAside` (`Note.jsx` L313): board notes. Full screen = `wide`, sessions in `.note-main` tab.
  - `Panel` (`main.jsx` ~L1356): any editable diagram node, under its `PageBody`.
- Storage helpers `loadChat` / `storeChat` (`Sessions.jsx` L31-42): localStorage, JSON, errors swallowed.
  `storeChat(key, falsy)` removes the key. Drafts already use `wip-draft:<nodeId>`.
- Full screen = `.layout.panel-max` (styles.css). `.session-log` gets a taller max-height there.
- Note bodies: `noteApi.saveBody(id, body)` (`main.jsx` ~L1767) → bridge `PUT /wip/body`. Current body is
  `pages[id].body` (passed to the panel as `node` / `note`).
- New note: `edit.addChild(parent, pos)` (`main.jsx` ~L1732) uses `ops.add(raw, pageId, 'NOTE', pos)` → `{ raw, id }`,
  links it with a `FROM` relation, then navigates to it. It does not return the id.

## Design

```
chat.log (flat) ──turnsOf()──▶ [{ n, ask, replies: [i…], tools, error, start }]
                                   │
                ┌──────────────────┴───────────────────┐
         TurnIndex (bullets)                  ChatLog blocks (id="turn-<n>")
                │ click → scrollIntoView           │
                │ actions → marks (localStorage `wip-turns`)
```

- Turn = a `user` entry + every entry after it until the next `user`. Entries before the first `user` form turn 0
  (no ask). Turn id = its index `n` (stable: transcripts only append).
- Bullets are computed when rendered, never stored. Only user marks are stored.

## Steps

### 1. `turnsOf(log)` (Sessions.jsx, pure)

Returns `[{ n, ask, start, end, agentText, tools, error }]`:
- `ask`: the user text (or `null` for turn 0).
- `start`/`end`: log indices, for rendering blocks.
- `agentText`: agent replies joined with `\n\n` (copy / send-to-note payload).
- `tools`: count of `tool` entries. `error`: true if any `error` entry.

Leave one runnable check: `src/turns.check.mjs` (plain `node`, `assert`) covering: empty log, leading agent entry
(turn 0), two turns, tool/error counting. If `turnsOf` needs to be importable without React, put it in its own
module `src/turns.js` and import it from Sessions.jsx.

### 2. Turn blocks in `ChatLog`

- Render `turnsOf(chat.log)` as `<div className="turn" id={`turn-${key}-${n}`}>` around each turn's messages
  (reuse the current per-message markup unchanged inside). `key` = `chat.session ?? 'new'`, so ids stay unique
  when two chats are on the page (drawer + panel).
- Highlight class `turn.flash` for 1.5s after a jump (CSS keyframe or a timed class).
- Keep the existing autoscroll/pinned behaviour working (it keys on `chat.log.length`, unaffected).

### 3. `TurnIndex` (bullets) inside `ChatLog`

- A `<ol className="turn-index">` rendered inside `.session-chat`, before the log.
- Bullet content: mark icon, first ~60 chars of `ask` (title attr = full ask), then `✓` (has agent text),
  `✗` (error), `🔧N` (tools). The running turn (last, `chat.run` set) shows `…`.
- Visibility: CSS only. Hidden by default; in `.layout.panel-max .session-chat` turn the chat into a 2-column grid
  (`grid-template-columns: 280px minmax(0, 1fr)`), index on the left spanning the rows, everything else on the
  right. This works for both NoteAside wide and Panel full screen with no prop plumbing.
  The Hugo drawer (`page-agent.jsx`) never has `.panel-max`, so it stays as today.
- Click on bullet text → `document.getElementById(...).scrollIntoView({ block: 'start', behavior: 'smooth' })`
  inside `.session-log`, then flash.

### 4. Actions per bullet (small icon buttons, shown on hover / focus)

| Action | Behaviour |
|---|---|
| Mark | Cycles `open → done → follow-up → (none)`. Icons: none `•`, `○` open, `✓` done, `⚑` follow-up. |
| Re-ask | `setInput(ask)` and focus the textarea. Disabled while `chat.run`. Needs `setInput` (already a ChatLog prop); hide when `onSend` is absent. |
| Copy | `navigator.clipboard.writeText(agentText)`; brief "Copied" state (same pattern as `copy` in Sessions). |
| → Note | See step 6. Only rendered when the caller passes `onToNote`. |

### 5. Marks storage + caps

- Key `wip-turns` → `{ [sessionId]: { at: epochMs, marks: { [n]: 'open'|'done'|'follow' } } }`.
  Only sessions with an id (not a new, unnamed session). Only non-default marks are stored; clearing the last
  mark of a session deletes its entry.
- Cap: keep the 40 most recent sessions by `at` (same number as the recent list in `rememberSession`). Prune on
  every write.
- Size estimate: ~20 B per mark → 40 sessions × 50 marks ≈ 40 KB. Negligible vs the ~5 MB origin quota.
- Also trim `wip-chat`: in `useRunChat`'s `setChat`, store `{ ...value, log: value.log.slice(-50) }` when the
  chat has a `session` (history reloads from the bridge on open). Keep the in-memory log complete. A new session
  without an id is not trimmed (nothing to reload from).
  Check: the reload-on-open effect (`Sessions.jsx` ~L140) must still replace the trimmed log with the transcript.

### 6. Answer → Note (two targets)

My view of how this should work: the answer goes where the work is tracked, without leaving the conversation.
So both targets keep you on the current chat; neither navigates.

**6a. Append to this node's body (do first: smallest, works for every node with a page)**
- New optional `Sessions` prop `onAppend(text)`; pass it down to `ChatLog` as `onToNote`.
- Callers:
  - `Note.jsx` L313: `onAppend={(t) => onSaveBody(note.id, join(note.body, t))}`.
  - `main.jsx` Panel: `onAppend={(t) => api.saveBody(entity, join(node?.body, t))}`.
  - `join(body, t)` = `${(body ?? '').trimEnd()}\n\n${t}\n` (body empty → just `t`).
- Appended block format (Markdown), so the origin is traceable:
  ```
  > 🤖 <first 80 chars of ask> · session <short id> · turn <n>

  <agentText>
  ```
- After success: set the turn's mark to `done` and show "Added to note" on the bullet for 1.5s. On failure show
  the error the same way `Sessions` already shows `error`.

**6b. New child note from an answer (second, optional)**
- Change `edit.addChild(parent, pos, { title, stay })`: when `stay` is true, do not `go()` to the new note; return
  the new id. Title = first 60 chars of the ask.
- Position: the panel has no React Flow instance. Use the parent's stored layout position from `doc.raw` for the
  current page plus a fixed offset (`y + 200`), or let `ops.add` default if it accepts no `pos` (check
  `diagram.js` L114 before choosing).
- Then `saveBody(newId, agentText)` with the same header block as 6a.
- Only on board pages (`page.board`), where child notes exist; do not render the action elsewhere.
- Mark the turn `done`; bullet shows `→ NOTE-xxx` as a link (`go(doc.id, page.id, id)`).

## Out of scope

- Shared marks (in the diagram or note file): only if other people need to see them. That needs a bridge route.
- Changing the bridge transcript format (ids, timestamps).
- Showing the index outside full screen. Add later as a collapsible `<details>` if wanted.

## Acceptance

1. Full screen panel, a session with ≥ 3 turns: left column lists one bullet per request, in order.
2. Click a bullet: the log scrolls to that turn and flashes it.
3. Marks survive reload and switching notes; a 41st session evicts the oldest marks.
4. Re-ask fills the input (and the draft persists, existing `wip-draft` behaviour).
5. Copy puts the answer Markdown on the clipboard.
6. → Note (6a) appends the header + answer to the node's body; the Note tab shows it; the turn becomes ✓.
7. Normal (not full screen) panel and Hugo drawer look exactly as today.
8. `node src/turns.check.mjs` passes; `npx vite build` passes.
9. Manual check with Playwright on `http://localhost:5180/diagrams/` (Hugo dev server, `npm run dev`).

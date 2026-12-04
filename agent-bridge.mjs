// Localhost bridge: diagram node and page chats POST here, this runs the agent CLI chosen by env AGENT
// (src/agent-bridges: claude | opencode) in the agent root (AGENTS.md applies) and streams its events back as SSE.
// Started by `npm run dev`.
// Every agent edit livereloads the page, so a run outlives its HTTP request: events are buffered per
// run and GET /stream?run=<id>&from=<n> replays them to the reloaded page.
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { LinearClient } from '@linear/sdk';
import { basename, dirname, relative, resolve, sep } from 'node:path';
import { addSession, boards, loadPages, movePage, noteContext, noteOf, readBoard, recordedSessions, renameNode, saveBody, saveReview, saveTags, saveTitle } from './note-pages.mjs';
import { ID, ops } from './src/diagram.js';
import { AGENT_ROOT, agent } from './src/agent-bridges/index.mjs';

const PORT = 5182;
// Any site open in the browser can reach 127.0.0.1; only the dev site may drive an agent that writes files.
const ORIGINS = ['http://localhost:5180', 'http://127.0.0.1:5180'];
const KEEP_MS = 10 * 60 * 1000;
// Linear personal API key (linear.app/mycompany/settings/account/security), from the env or the gitignored .env.
if (existsSync(`${import.meta.dirname}/.env`)) process.loadEnvFile(`${import.meta.dirname}/.env`);
const linear = process.env.LINEAR_API_KEY && new LinearClient({ apiKey: process.env.LINEAR_API_KEY });
// One raw query instead of the SDK's lazy models: those fetch state, cycle and labels one request per issue.
const CYCLE_ISSUES = `query {
  viewer {
    assignedIssues(first: 100, filter: { cycle: { isActive: { eq: true } } }) {
      nodes {
        identifier title url priority priorityLabel
        state { name type color position }
        cycle { number name startsAt endsAt }
        labels { nodes { name color } }
      }
    }
  }
}`;
const ISSUE = `query($id: String!) { issue(id: $id) { identifier title url state { name color } } }`;
const json = (res, data) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));

// Diagram data files edited from the React Flow app (src/content/index.js): docs/**/_sdd.json, docs/**/_ops.json,
// docs/<reign>/<folder>/<folder>.json and the WIP sub-boards docs/_WIP/board/<name>/<name>.json only.
const DOCS = resolve(import.meta.dirname, 'docs');
// _sdd.json: spec diagrams (.agents/sdd-convert-skill.md); _ops.json: operations decks (.agents/operations-deck-skill.md).
const DIAGRAM = /^_(sdd|ops)\.json$/;
const PINNED = resolve(DOCS, 'pinned.json');
const diagramPath = (file) => {
  const abs = typeof file === 'string' && resolve(import.meta.dirname, file);
  if (!abs || !abs.startsWith(DOCS + sep)) return null;
  const parts = abs.slice(DOCS.length + 1).split(sep);
  const board = parts.length === 4 && parts[0] === '_WIP' && parts[1] === 'board';
  const named = (parts.length === 3 || board) && parts.at(-1) === `${parts.at(-2)}.json`;
  return DIAGRAM.test(parts.at(-1)) || named ? abs : null;
};
// The diagram a /wip request names (body.file or ?file=), relative to the dev-deck: undefined when none is named
// (the WIP boards, as before diagram nodes had pages), null when it is not a diagram file.
const diagramOf = (f) => (f === undefined || f === null ? undefined : diagramPath(f) && relative(import.meta.dirname, diagramPath(f)));
// What an agent of a diagram is first told: its file, the spec folder and the skill that knows the format.
const diagramIntro = (d, file) => [
  `Its data: ${file}. The spec documents it was converted from are the Markdown files in the same folder.`,
  `Follow ${resolve(import.meta.dirname, '.agents', file.endsWith('_ops.json') ? 'operations-deck-skill.md' : 'sdd-convert-skill.md')} (load the unified-docs skill first).`,
  'Edit that file in place: give every new node a position in its kind column.',
  `The user watches it live at /diagrams/#/${d.id ?? ''}.`,
].join(' ');
const isDiagram = (d) => d && typeof d === 'object' && !Array.isArray(d) && typeof (d.entities ?? {}) === 'object'
  && Array.isArray(d.relations ?? []) && Array.isArray(d.pages ?? []);
const readDiagram = (file) => readFile(file, 'utf8').then((raw) => (raw.trim() ? JSON.parse(raw) : {}));
// Pretty JSON that stays hand-editable: short arrays ([from, to, label], short id lists) on one line.
// Checked by a round trip; a string the regex would touch falls back to plain indentation.
const diagramJson = (d) => {
  const plain = JSON.stringify(d, null, 2);
  const compact = plain.replace(/\[\s+([^[\]{}]*?)\s+\]/g, (all, inner) => {
    const line = `[${inner.replace(/\n\s*/g, ' ')}]`;
    return line.length <= 120 ? line : all;
  });
  return `${JSON.stringify(JSON.parse(compact)) === JSON.stringify(d) ? compact : plain}\n`;
};

// Hugo pages (src/page-agent.jsx): docs/**/*.md outside dot folders. Each page keeps one agent conversation,
// recorded in its front matter as `agent_session: { id: <uuid>, started: "<ISO>" }`. Diagram nodes have their own
// sessions (/wip/chat with the diagram file); a diagram's former `orchestrator` record is kept as history only.
const pagePath = (file) => {
  const abs = typeof file === 'string' && resolve(import.meta.dirname, file);
  if (!abs || !abs.startsWith(DOCS + sep) || !abs.endsWith('.md')) return null;
  return abs.slice(DOCS.length + 1).split(sep).some((p) => p.startsWith('.')) ? null : abs;
};
const FRONT = /^---\n([\s\S]*?)\n---\n?/;
const PAGE_SESSION = /^agent_session: \{ id: ([0-9a-f-]{36}), started: "([^"]+)" \}\n?/m;
async function pageOf(abs) {
  // A section without its _index.md yet (home, generated sections): empty until the first message writes it.
  const text = await readFile(abs, 'utf8').catch((e) => (e.code === 'ENOENT' && basename(abs) === '_index.md' ? '' : Promise.reject(e)));
  const fm = text.match(FRONT)?.[1] ?? '';
  const s = fm.match(PAGE_SESSION);
  const dir = dirname(abs);
  return {
    text,
    title: fm.match(/^title:[ \t]*(.+)$/m)?.[1].trim().replace(/^(["'])(.*)\1$/, '$2') ?? (basename(abs) === '_index.md' ? basename(dirname(abs)) : basename(abs, '.md')),
    session: s && { id: s[1], started: s[2] },
    diagrams: ['_sdd.json', '_ops.json'].filter((n) => existsSync(`${dir}/${n}`)).map((n) => relative(import.meta.dirname, `${dir}/${n}`)),
  };
}
const withPageSession = (text, line) => (FRONT.test(text)
  ? text.replace(FRONT, (all, fm) => `---\n${fm.replace(PAGE_SESSION, '').trimEnd()}\n${line}\n---\n`)
  : `---\n${line}\n---\n\n${text}`);

function readBody(req, done) {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    try {
      done(JSON.parse(body));
    } catch {
      done(undefined);
    }
  });
}

// ponytail: in-memory runs, lost on bridge restart; the panel reports it and starts over.
const runs = new Map();

// Runs the agent in cwd as run <id>, buffering its events for /stream.
// turn { prompt, session, isNew, title }: see src/agent-bridges/index.mjs.
// meta { label, href, prompt }: what GET /runs shows in the corner status (src/agent-status.js).
// onEnd(texts): awaited before `done` on a run without error; its { text } joins the chat (a saved review's link).
function start(id, turn, cwd, meta, onEnd) {
  const run = { ...meta, started: Date.now(), last: '', events: [], done: false, listeners: new Set() };
  runs.set(id, run);
  const emit = (ev) => {
    run.events.push(ev);
    if (ev.text) run.last = ev.text;
    if (ev.tool) run.last = `${ev.tool} ${ev.target}`;
    for (const res of run.listeners) res.write(`data: ${JSON.stringify(ev)}\n\n`);
  };
  const finish = async (error) => {
    if (run.done || run.ending) return;
    run.ending = true;
    if (!error && onEnd) {
      const ev = await onEnd(run.events.filter((e) => e.text).map((e) => e.text).join('\n')).catch((e) => ({ error: e.message }));
      if (ev) emit(ev);
    }
    emit({ done: true, error });
    run.done = true;
    run.error = error;
    for (const res of run.listeners) res.end();
    setTimeout(() => runs.delete(id), KEEP_MS);
  };

  const [bin, args] = agent.command(turn);
  const child = spawn(bin, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });

  let buf = '';
  child.stdout.on('data', (chunk) => {
    buf += chunk;
    const lines = buf.split('\n');
    buf = lines.pop();
    for (const line of lines) {
      let ev;
      try {
        ev = JSON.parse(line);
      } catch {
        continue;
      }
      agent.parse(ev, { emit, finish });
    }
  });
  let stderr = '';
  child.stderr.on('data', (c) => (stderr += c));
  child.on('error', (err) => finish(err.message));
  child.on('close', (code) => finish(code ? stderr.trim() || `${bin} exited with ${code}` : undefined));
  return emit;
}

createServer((req, res) => {
  const origin = req.headers.origin;
  if (!ORIGINS.includes(origin)) return res.writeHead(403).end();
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT');
  if (req.method === 'OPTIONS') return res.writeHead(204).end();
  const url = new URL(req.url, 'http://bridge');

  // href: where the run was started. A WIP note links to its node: #/<board.json id>/<page id>/<note id>, the board's selection route.
  // Every run still buffered (running, or finished less than KEEP_MS ago), newest first.
  if (req.method === 'GET' && url.pathname === '/runs') {
    return json(res, [...runs].reverse().map(([id, r]) => ({
      id, label: r.label, href: r.href, prompt: r.prompt, started: r.started, done: r.done, error: r.error, last: r.last,
    })));
  }

  if (req.method === 'GET' && url.pathname === '/stream') {
    const run = runs.get(url.searchParams.get('run'));
    if (!run) return res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    for (const ev of run.events.slice(Number(url.searchParams.get('from')) || 0)) res.write(`data: ${JSON.stringify(ev)}\n\n`);
    if (run.done) return res.end();
    run.listeners.add(res);
    return res.on('close', () => run.listeners.delete(res));
  }

  // The board itself (board.json) loads and saves through /diagram like any diagram; these routes are its note pages.
  // ?file=<diagram>: the pages of that diagram's nodes (its _nodes folder); without it, every WIP board's.
  if (url.pathname === '/wip/pages' && req.method === 'GET') {
    const file = diagramOf(url.searchParams.get('file') ?? undefined);
    if (file === null) return res.writeHead(400).end('not a diagram file');
    return loadPages(file).then((pages) => json(res, { pages })).catch((err) => res.writeHead(500).end(err.message));
  }
  // A note renamed on the board: its page title follows.
  if (url.pathname === '/wip/title' && req.method === 'PUT') {
    return readBody(req, (b) => {
      const file = diagramOf(b?.file);
      if (typeof b?.id !== 'string' || typeof b.title !== 'string' || file === null) return res.writeHead(400).end();
      saveTitle(b.id, b.title, file).then(() => res.writeHead(204).end()).catch((err) => res.writeHead(500).end(err.message));
    });
  }
  // One note's body, saved to its docs/_WIP/board page (the aside editor in src/Note.jsx).
  if (url.pathname === '/wip/body' && req.method === 'PUT') {
    return readBody(req, (b) => {
      const file = diagramOf(b?.file);
      if (typeof b?.id !== 'string' || typeof b.body !== 'string' || file === null) return res.writeHead(400).end();
      saveBody(b.id, b.body, file)
        .then((page) => (page ? json(res, { page }) : res.writeHead(404).end('no such note')))
        .catch((err) => res.writeHead(500).end(err.message));
    });
  }

  // A note's labels: the tags of its docs/_WIP/board page.
  if (url.pathname === '/wip/tags' && req.method === 'PUT') {
    return readBody(req, (b) => {
      const file = diagramOf(b?.file);
      if (typeof b?.id !== 'string' || !Array.isArray(b.tags) || !b.tags.every((t) => typeof t === 'string') || file === null) return res.writeHead(400).end();
      saveTags(b.id, b.tags, file)
        .then((tags) => (tags ? json(res, { tags }) : res.writeHead(404).end('no such note')))
        .catch((err) => res.writeHead(500).end(err.message));
    });
  }

  // A diagram node renamed (ops.rename, from → to): its page in _nodes follows. 204 also when it has no page.
  if (url.pathname === '/wip/rename' && req.method === 'PUT') {
    return readBody(req, (b) => {
      const file = diagramOf(b?.file);
      if (!file || typeof b.from !== 'string' || typeof b.to !== 'string' || !ID.test(b.to)) return res.writeHead(400).end();
      renameNode(file, b.from, b.to).then((page) => (page ? json(res, { page }) : res.writeHead(204).end()))
        .catch((err) => res.writeHead(500).end(err.message));
    });
  }

  // A note onto another WIP board (NoteAside "Move to board"): out of its board file with its relations (links
  // cannot cross files), into the target's board page right of its notes, and its page into the target's folder.
  if (url.pathname === '/wip/move' && req.method === 'POST') {
    return readBody(req, async (b) => {
      if (typeof b?.id !== 'string' || typeof b.to !== 'string') return res.writeHead(400).end();
      try {
        const note = await noteOf(b.id);
        const to = (await boards()).find((x) => x.file === b.to);
        if (!note || !to) return res.writeHead(404).end(note ? 'no such board' : 'no such note');
        const dst = await readBoard(to.file);
        const pageId = dst.pages?.find((p) => p.board)?.id;
        if (!pageId) return res.writeHead(409).end(`${to.file} has no board page`);
        if (to.file !== note.where.file) {
          const src = await readBoard(note.where.file);
          const xs = Object.values(dst.pages.find((p) => p.id === pageId).positions ?? {}).map((q) => q.x);
          const pos = { x: xs.length ? Math.max(...xs) + 360 : 0, y: 0 };
          // Target first: a failure in between leaves the note on both boards, never on none.
          await writeFile(resolve(import.meta.dirname, to.file), diagramJson(ops.put(dst, pageId, b.id, src.entities[b.id], pos)));
          await writeFile(resolve(import.meta.dirname, note.where.file), diagramJson(ops.remove(src, b.id)));
        }
        json(res, { board: dst.id, pageId, page: await movePage(b.id, to.dir) });
      } catch (err) {
        res.writeHead(500).end(err.message);
      }
    });
  }

  // A _sdd.json diagram: read on load and focus, written on every edit (src/diagram.js).
  if (url.pathname === '/diagram') {
    const file = diagramPath(url.searchParams.get('file'));
    if (!file) return res.writeHead(400).end('file must be docs/**/_sdd.json, docs/**/_ops.json or docs/<reign>/<folder>/<folder>.json');
    if (req.method === 'GET') {
      return readDiagram(file)
        .then((d) => json(res, d))
        .catch((err) => res.writeHead(err.code === 'ENOENT' ? 404 : 500).end(err.message));
    }
    if (req.method === 'PUT') {
      return readBody(req, async (d) => {
        if (!isDiagram(d)) return res.writeHead(400).end('not a diagram: { entities, relations, pages }');
        try {
          await writeFile(file, diagramJson(d));
          res.writeHead(204).end();
        } catch (err) {
          res.writeHead(500).end(err.message);
        }
      });
    }
  }

  // docs/pinned.json: [{ id: <node path>, pinned_at: <epoch ms> }]. PUT { id } pins it, or unpins it when already there.
  if (url.pathname === '/pinned') {
    const read = () => readFile(PINNED, 'utf8').then((t) => (t.trim() ? JSON.parse(t) : []), (e) => (e.code === 'ENOENT' ? [] : Promise.reject(e)));
    if (req.method === 'GET') return read().then((list) => json(res, list), (err) => res.writeHead(500).end(err.message));
    if (req.method === 'PUT') {
      return readBody(req, async (b) => {
        if (typeof b?.id !== 'string' || !b.id.startsWith('/')) return res.writeHead(400).end('id must be a path');
        try {
          const list = await read();
          const next = list.some((p) => p.id === b.id) ? list.filter((p) => p.id !== b.id) : [...list, { id: b.id, pinned_at: Date.now() }];
          await writeFile(PINNED, `${JSON.stringify(next, null, 2)}\n`);
          json(res, next);
        } catch (err) {
          res.writeHead(500).end(err.message);
        }
      });
    }
  }

  // A Hugo page's agent drawer (src/page-agent.jsx): its title and its own session.
  if (url.pathname === '/page' && req.method === 'GET') {
    const file = pagePath(url.searchParams.get('file'));
    if (!file) return res.writeHead(400).end('file must be docs/**/*.md');
    return pageOf(file)
      .then(({ text, ...page }) => json(res, page))
      .catch((err) => res.writeHead(err.code === 'ENOENT' ? 404 : 500).end(err.message));
  }
  // An existing agent session attached as the conversation of a Hugo page (front matter).
  if (url.pathname === '/page/chat/attach' && req.method === 'POST') {
    return readBody(req, async (b) => {
      const file = pagePath(b?.file);
      if (!file || !agent.isSessionId(b.id)) return res.writeHead(400).end();
      const record = { id: b.id, started: new Date().toISOString() };
      try {
        await writeFile(file, withPageSession((await pageOf(file)).text, `agent_session: { id: ${record.id}, started: "${record.started}" }`));
        json(res, record);
      } catch (err) {
        res.writeHead(err.code === 'ENOENT' ? 404 : 500).end(err.message);
      }
    });
  }

  if (url.pathname === '/page/chat' && req.method === 'POST') {
    return readBody(req, async (b) => {
      const file = pagePath(b?.file);
      if (!file || typeof b.message !== 'string' || !b.message.trim() || !/^[\w-]+$/.test(b.run ?? '') || runs.has(b.run)) {
        return res.writeHead(400).end();
      }
      try {
        const page = await pageOf(file);
        const href = typeof b.href === 'string' && b.href.startsWith('/') ? b.href : '';
        let turn;
        let created;
        if (agent.isSessionId(page.session?.id)) {
          turn = { prompt: b.message, session: page.session.id, isNew: false };
        } else {
          created = agent.newSessionId();
          await writeFile(file, withPageSession(page.text, `agent_session: { id: ${created}, started: "${new Date().toISOString()}" }`));
          const intro = [
            `[Agent of the dev-deck Hugo page "${page.title}". Its file: ${file}.`,
            'Load the unified-docs skill first. Keep the front matter line `agent_session` as is.',
            page.diagrams.length ? `Its folder's diagrams (each node with its own agent): ${page.diagrams.join(', ')}.` : '',
            href && `The user reads it live at http://localhost:5180${href}.`, ']',
          ].filter(Boolean).join(' ');
          turn = { prompt: `${intro}\n\n${b.message}`, session: created, isNew: true, title: `Page ${page.title}` };
        }
        const emit = start(b.run, turn, AGENT_ROOT, { label: `Page ${page.title}`, href, prompt: b.message });
        if (created) emit({ session: created });
        res.writeHead(202).end();
      } catch (err) {
        res.writeHead(err.code === 'ENOENT' ? 404 : 500).end(err.message);
      }
    });
  }

  // The viewer's issues in the active cycle, for the WIP board sidebar (src/Linear.jsx).
  if (url.pathname === '/linear/cycle' && req.method === 'GET') {
    if (!linear) return res.writeHead(503).end('LINEAR_API_KEY is not set (env or .env)');
    return linear.client.rawRequest(CYCLE_ISSUES)
      .then(({ data }) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        issues: data.viewer.assignedIssues.nodes.map(({ labels, ...i }) => ({ ...i, labels: labels.nodes })),
      })))
      .catch((err) => res.writeHead(502).end(err.message));
  }

  // One issue by identifier (C-13262), assigned to anyone: the WIP board's "+ Import".
  if (url.pathname === '/linear/issue' && req.method === 'GET') {
    if (!linear) return res.writeHead(503).end('LINEAR_API_KEY is not set (env or .env)');
    return linear.client.rawRequest(ISSUE, { id: url.searchParams.get('id') ?? '' })
      .then(({ data }) => (data.issue ? json(res, data.issue) : res.writeHead(404).end('Issue not found')))
      .catch((err) => res.writeHead(502).end(err.message));
  }

  // Agent sessions of WIP notes (src/Sessions.jsx): they run in AGENT_ROOT, so agent.resume works from there.
  // `agent` tells the UI which CLI runs and how to resume a session by hand.
  if (url.pathname === '/wip/sessions' && req.method === 'GET') {
    return agent.listSessions()
      .then((sessions) => json(res, { root: AGENT_ROOT, agent: { name: agent.name, label: agent.label, resume: agent.resume }, sessions }))
      .catch((err) => res.writeHead(500).end(err.message));
  }
  // Every session recorded in docs (note-pages.mjs recordedSessions), for the ‹ › timeline.
  if (url.pathname === '/sessions/recorded' && req.method === 'GET') {
    return recordedSessions().then((list) => json(res, list)).catch((err) => res.writeHead(500).end(err.message));
  }
  if (url.pathname === '/wip/session' && req.method === 'GET') {
    return agent.transcript(url.searchParams.get('id'))
      .then((log) => (log ? json(res, { log }) : res.writeHead(400).end()))
      .catch((err) => res.writeHead(500).end(err.message));
  }
  if (url.pathname === '/wip/session/attach' && req.method === 'POST') {
    return readBody(req, (b) => {
      const file = diagramOf(b?.file);
      if (typeof b?.note !== 'string' || !agent.isSessionId(b.id) || typeof b.name !== 'string' || file === null) return res.writeHead(400).end();
      addSession(b.note, { id: b.id, name: b.name, started: new Date().toISOString(), origin: 'attached' }, file)
        .then((page) => (page ? json(res, { page }) : res.writeHead(404).end('no such note')))
        .catch((err) => res.writeHead(500).end(err.message));
    });
  }
  // A note's agent, on a WIP board or (file: its diagram) on any diagram node.
  if (url.pathname === '/wip/chat' && req.method === 'POST') {
    return readBody(req, async (b) => {
      const file = diagramOf(b?.file);
      if (typeof b?.note !== 'string' || typeof b.message !== 'string' || !b.message.trim() || file === null
        || !/^[\w-]+$/.test(b.run ?? '') || runs.has(b.run) || (b.session && !agent.isSessionId(b.session))) {
        return res.writeHead(400).end();
      }
      try {
        const ctx = await noteContext(b.note, file);
        if (!ctx) return res.writeHead(404).end('no such note');
        let turn;
        if (b.session) {
          turn = { prompt: b.message, session: b.session, isNew: false };
        } else {
          // A new session: its id goes into the note before the agent starts, so it is tracked even if the run fails.
          const session = agent.newSessionId();
          await addSession(b.note, { id: session, name: ctx.note.title, started: new Date().toISOString(), origin: 'board' }, file);
          const { where, ...node } = ctx.note;
          const diagram = where.key === 'node' && await readDiagram(diagramPath(file));
          const intro = [
            diagram
              ? `[Agent of node ${b.note} in the dev-deck diagram "${diagram.title ?? file}". ${diagramIntro(diagram, diagramPath(file))} Your focus is this node: ${JSON.stringify(node)}.`
              : `[WIP note "${ctx.note.title}" from the dev-deck board.`,
            ctx.file ? `Its page, where its notes live: ${ctx.file}.` : 'It has no page yet.',
            ctx.note.linear ? `Linear ticket: ${ctx.note.linear.url}.` : '',
            ']', ctx.body ? `\nNote body:\n${ctx.body}\n` : '',
          ].filter(Boolean).join(' ');
          turn = { prompt: `${intro}\n\n${b.message}`, session, isNew: true, title: ctx.note.title };
          b.newSession = session;
        }
        // dev-deck outside AGENT_ROOT: each driver gives the agent access to it (claude: --add-dir).
        // href: the page the chat was started on when given (a node shows on several), else the note's own page.
        const href = typeof b.href === 'string' && b.href.startsWith('/') ? b.href : `/diagrams/#/${ctx.note.where.id}/${ctx.note.where.pageId}/${b.note}`;
        const emit = start(b.run, turn, AGENT_ROOT, { label: ctx.note.title, href, prompt: b.message },
          (text) => saveReview(b.note, text, file).then((url) => url && { text: `📄 Review saved: [${url}](${url})` }));
        if (b.newSession) emit({ session: b.newSession });
        res.writeHead(202).end();
      } catch (err) {
        res.writeHead(500).end(err.message);
      }
    });
  }

  res.writeHead(404).end();
}).listen(PORT, '0.0.0.0', () => console.log(`agent bridge on http://0.0.0.0:${PORT} (agent: ${agent.label}, root: ${AGENT_ROOT})`));

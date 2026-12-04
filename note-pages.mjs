// WIP note pages, used by agent-bridge.mjs. A note lives in two places:
// - docs/_WIP/board/board.json: a JSON diagram like any other (src/content/index.js), loaded and saved by the
//   browser through /diagram (src/diagram.js): one entity per note (title, linear, …), relations, positions and sides.
//   Read here only, for the title and Linear ticket a page needs.
// - docs/_WIP/board/*.md: the note body as a Hugo page, found by its `board: <note id>` front matter. Files can only
//   be written from Node, so this module owns them. Hugo renders them under /_wip/board/<file>/; editing one in an
//   editor or Obsidian shows on the board.
// More boards live in subfolders: docs/_WIP/board/<name>/<name>.json, their note pages in that folder. A note moves
// between boards with its page (moveNote); a page is found by its `board:` id wherever it sits.
// A node of any other diagram (_sdd.json, _ops.json, <folder>/<folder>.json) gets the same kind of page in the
// diagram's _nodes/ folder: <id>.md, found by its `node: <id>` front matter (ids are unique per file only).
// Every export takes the diagram `file` (relative to the dev-deck) after the id; without it, the WIP boards.
import { existsSync } from 'node:fs';
import { glob, mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { basename, dirname, relative, resolve } from 'node:path';

const ROOT = import.meta.dirname;
const DIR = `${ROOT}/docs/_WIP/board`;
export const BOARD_FILE = 'docs/_WIP/board/board.json';
const FM = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/;

// Write then rename: a crash mid-write never leaves a truncated file.
const writeAtomic = (file, text) => writeFile(`${file}.tmp`, text).then(() => rename(`${file}.tmp`, file));

// Every WIP board: board.json, then one per subfolder holding <name>/<name>.json. dir: its folder below DIR ('' for the root).
export async function boards() {
  const subs = (await readdir(DIR, { withFileTypes: true }).catch(() => []))
    .filter((d) => d.isDirectory() && existsSync(`${DIR}/${d.name}/${d.name}.json`)).map((d) => d.name).sort();
  return [{ dir: '', file: BOARD_FILE }, ...subs.map((s) => ({ dir: s, file: `docs/_WIP/board/${s}/${s}.json` }))];
}
export const readBoard = (file) => readFile(`${ROOT}/${file}`, 'utf8').then((t) => (t.trim() ? JSON.parse(t) : {}));

const isBoard = (file) => !file || file.startsWith('docs/_WIP/board/');
// Where the pages of a diagram's notes live: pages (absolute folder) and key (the front matter naming the note).
const nodesOf = (file) => ({ file, pages: resolve(ROOT, dirname(file), '_nodes'), key: 'node' });

// The note as its diagram declares it: { id, title, linear, where }, or null when it has none.
// where: { dir, file, id, pageId, pages, key }, the diagram holding it (pageId: its `board: true` page, else its first).
// A diagram node without a title (all but NOTE-) is titled by its id.
async function noteOf(id, file) {
  if (!isBoard(file)) {
    const doc = await readBoard(file).catch(() => ({}));
    const e = doc.entities?.[id];
    if (e === undefined) return null;
    const page = doc.pages?.find((p) => p.entities === '*' || (Array.isArray(p.entities) && p.entities.includes(id))) ?? doc.pages?.[0];
    const where = { ...nodesOf(file), id: doc.id, pageId: page?.id ?? 'overview' };
    const v = typeof e === 'object' ? e : { text: e };
    return { id, ...v, title: v.title ?? id, where };
  }
  for (const b of await boards()) {
    const doc = await readBoard(b.file).catch(() => ({}));
    const e = doc.entities?.[id];
    if (e === undefined) continue;
    const where = { ...b, id: doc.id, pageId: doc.pages?.find((p) => p.board)?.id ?? 'board', pages: resolve(DIR, b.dir), key: 'board' };
    return { id, ...(typeof e === 'string' ? { title: e } : e), where };
  }
  return null;
}

const fmValue = (fm, key) => {
  const v = fm.match(new RegExp(`^${key}:[ \\t]*(.*)$`, 'm'))?.[1].trim();
  if (v?.startsWith('"')) {
    try {
      return JSON.parse(v);
    } catch {}
  }
  return v;
};

// note id → { file, fm, title, body } for every note page of a diagram (all WIP boards without one); file is absolute.
async function scan(file) {
  const pages = new Map();
  // A board note's page may sit anywhere under docs/_WIP (e.g. next to its ticket's _ops.json), not only in a board folder.
  const { key, dir, recursive } = isBoard(file)
    ? { key: 'board', dir: `${ROOT}/docs/_WIP`, recursive: true }
    : { key: 'node', dir: nodesOf(file).pages, recursive: false };
  const names = await readdir(dir, { recursive }).catch((err) => (err.code === 'ENOENT' ? [] : Promise.reject(err)));
  const files = names.filter((f) => f.endsWith('.md') && basename(f) !== '_index.md' && !f.split('/').includes('_nodes'))
    .map((f) => resolve(dir, f));
  for (const abs of files) {
    const m = (await readFile(abs, 'utf8')).match(FM);
    const id = m && fmValue(m[1], key);
    if (id) pages.set(id, { file: abs, fm: m[1], title: fmValue(m[1], 'title'), body: m[2].replace(/^\n/, '').replace(/\n$/, '') });
  }
  return pages;
}

// Hugo serves docs/ at the site root, lowercased: docs/_WIP/board/x.md → /_wip/board/x/.
export const pageUrl = (abs) => `/${relative(`${ROOT}/docs`, abs).replace(/\.md$/, '').toLowerCase()}/`;

// AGENTS.md file naming: YYYYMMDD, the ticket code when there is one, then a slug of the title. In the note's board folder.
// A diagram node's page is <id>.md in its _nodes folder. Absolute.
function newFileName(note) {
  if (note.where.key === 'node') return resolve(note.where.pages, `${note.id}.md`);
  const dir = `${note.where.pages}/`;
  const day = new Date().toISOString().slice(0, 10).replaceAll('-', '');
  const slug = (note.title ?? '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50);
  const base = [day, note.linear?.id, slug || note.id.slice(0, 8)].filter(Boolean).join('-');
  // Two notes with the same title on the same day must not share a page.
  for (let i = 1; ; i++) {
    const file = `${dir}${base}${i > 1 ? `-${i}` : ''}.md`;
    if (!existsSync(file)) return file;
  }
}

// tags front matter, a flow list (`tags: [wip, idea]`) or a block list (`tags:` then `  - idea` lines).
// The board shows them as sticky labels on the note; `wip` is every note's own tag and is not shown there.
const TAGS = /^tags:[ \t]*(\[.*\])?[ \t]*\n?((?:[ \t]+- .*\n?)*)/m;
const unquote = (v) => (v.startsWith('"') ? JSON.parse(v) : v.replace(/^'|'$/g, ''));
function tagsOf(fm) {
  const m = fm.match(TAGS);
  if (!m) return [];
  const items = m[1] ? m[1].slice(1, -1).split(',') : m[2].split('\n').map((l) => l.replace(/^[ \t]+- /, ''));
  return items.map((t) => t.trim()).filter(Boolean).map(unquote);
}
const yamlItem = (t) => (/^[\w./-]+$/.test(t) ? t : JSON.stringify(t));
const withTags = (fm, tags) => {
  const line = `tags: [${tags.map(yamlItem).join(', ')}]`;
  return TAGS.test(fm) ? fm.replace(TAGS, `${line}\n`).replace(/\n$/, '') : `${fm}\n${line}`;
};

// claude_sessions front matter, one flow mapping per line so it stays greppable and hand-editable:
//   - { id: <uuid>, name: "<note title>", started: "<ISO time>", origin: board | attached }
const SESSION_LINE = /^ {2}- \{ id: ([0-9a-f-]{36}), name: ("(?:[^"\\]|\\.)*"), started: "?([^",}\s]+)"?, origin: (\w+) \}$/gm;
const sessionsOf = (fm) => [...fm.matchAll(SESSION_LINE)].map(([, id, name, started, origin]) => ({ id, name: JSON.parse(name), started, origin }));
const withSessions = (fm, sessions) => [
  fm.replace(/^claude_sessions:.*\n?(?: {2}- .*\n?)*/m, '').trimEnd(),
  'claude_sessions:',
  ...sessions.map((s) => `  - { id: ${s.id}, name: ${JSON.stringify(s.name)}, started: "${s.started}", origin: ${s.origin} }`),
].join('\n');

// Writes the note's page: keeps any extra front matter of an existing page, refreshes its title.
// edit: optional front matter transform (tags, claude_sessions). note.where: from noteOf (a page title only needs { id, title }).
async function writePage(note, body, page, edit = (fm) => fm) {
  const title = `title: ${JSON.stringify(note.title ?? 'Untitled')}`;
  const board = note.where?.key !== 'node';
  const fm = edit(page
    ? (/^title:.*$/m.test(page.fm) ? page.fm.replace(/^title:.*$/m, title) : `${title}\n${page.fm}`)
    : [title, `${note.where.key}: ${note.id}`, note.linear && `linear: ${note.linear.url}`, board && 'tags: [wip]'].filter(Boolean).join('\n'));
  const file = page?.file ?? newFileName(note);
  await mkdir(dirname(file), { recursive: true });
  await writeAtomic(file, `---\n${fm}\n---\n\n${(body ?? page?.body ?? '').trimEnd()}\n`);
  return file;
}

// GET /wip/pages: note id → { body, page, sessions, tags } for every note page of a diagram (every WIP board without one).
export async function loadPages(file) {
  const pages = await scan(file);
  return Object.fromEntries([...pages].map(([id, p]) => [id, { body: p.body, page: pageUrl(p.file), sessions: sessionsOf(p.fm), tags: tagsOf(p.fm) }]));
}

// PUT /wip/title: a note renamed on the board carries its title to its page, when it has one.
export async function saveTitle(id, title, file) {
  const page = (await scan(file)).get(id);
  if (page && page.title !== title) await writePage({ id, title }, undefined, page);
}

// PUT /wip/body: writes one note's body to its page, creating the page on first save.
export async function saveBody(id, body, file) {
  const note = await noteOf(id, file);
  if (!note) return null;
  return pageUrl(await writePage(note, body, (await scan(file)).get(id)));
}

// PUT /wip/tags: the note page's tags (page created if needed). `wip` stays first on board pages: every one carries it.
export async function saveTags(id, tags, file) {
  const note = await noteOf(id, file);
  if (!note) return null;
  const own = [...new Set(tags.map((t) => String(t).trim()).filter((t) => t && t !== 'wip'))];
  const clean = note.where.key === 'board' ? ['wip', ...own] : own;
  await writePage(note, undefined, (await scan(file)).get(id), (fm) => withTags(fm, clean));
  return clean;
}

// Records a Claude session on the note's page (created if needed); an id already listed is left as is.
export async function addSession(id, session, file) {
  const note = await noteOf(id, file);
  if (!note) return null;
  const page = (await scan(file)).get(id);
  const sessions = page ? sessionsOf(page.fm) : [];
  if (sessions.some((s) => s.id === session.id)) return pageUrl(page.file);
  return pageUrl(await writePage(note, undefined, page, (fm) => withSessions(fm, [...sessions, session])));
}

// What a new session is told about its note: title, page file, Linear ticket and body.
export async function noteContext(id, file) {
  const note = await noteOf(id, file);
  const page = note && (await scan(file)).get(id);
  return note && { note, file: page?.file, body: page?.body ?? '' };
}

// A diagram node renamed (ops.rename): its page follows, front matter and file name (<id>.md). Board notes keep
// their UUID, so this is for diagram nodes only. Returns the page url, or null when the node has no page.
export async function renameNode(file, from, to) {
  const page = !isBoard(file) && (await scan(file)).get(from);
  if (!page) return null;
  const fm = page.fm.replace(/^node:.*$/m, `node: ${to}`).replace(/^title:.*$/m, `title: ${JSON.stringify(to)}`);
  const dst = basename(page.file) === `${from}.md` && !existsSync(resolve(dirname(page.file), `${to}.md`))
    ? resolve(dirname(page.file), `${to}.md`) : page.file;
  await writeAtomic(page.file, `---\n${fm}\n---\n\n${page.body.trimEnd()}\n`);
  if (dst !== page.file) await rename(page.file, dst);
  return pageUrl(dst);
}

// A `<unified-review slug="…">` block in an agent reply (.dev-deck/skills/unified-review) becomes a page in the
// note's board folder: <YYYYMMDD>-<slug>.md, -2, -3… when taken. The block holds the whole file, front matter
// included; a `board:` key is dropped, it would make the review a note page. Returns its url, or null without a block.
const REVIEW = /^<unified-review slug="([\w-]+)">\n([\s\S]*?)\n<\/unified-review>$/m;
export async function saveReview(id, text, diagram) {
  const m = text.match(REVIEW);
  const note = m && (await noteOf(id, diagram));
  if (!note) return null;
  const base = `${note.where.pages}/${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-${m[1].slice(0, 60)}`;
  let file = `${base}.md`;
  for (let i = 2; existsSync(file); i++) file = `${base}-${i}.md`;
  const body = m[2].trim().replace(FM, (all, fm, rest) => `---\n${fm.replace(/^(board|node):.*\n?/m, '')}\n---\n${rest}`);
  await mkdir(dirname(file), { recursive: true });
  await writeAtomic(file, `${FM.test(body) ? body : `---\ntitle: ${JSON.stringify(m[1])}\ntags: [wip, review]\n---\n\n${body}`}\n`);
  return pageUrl(file);
}

export { noteOf };

// A note moved to another board: its page goes to that board's folder (no page, nothing to move). A name already
// taken there gets a -2, -3… suffix. Returns the page url, or null when the note has no page.
export async function movePage(id, dir) {
  const page = (await scan()).get(id);
  if (!page) return null;
  const name = basename(page.file, '.md');
  let file;
  for (let i = 1; ; i++) {
    file = resolve(DIR, dir, `${name}${i > 1 ? `-${i}` : ''}.md`);
    if (file === page.file || !existsSync(file)) break;
  }
  if (file !== page.file) await rename(page.file, file);
  return pageUrl(file);
}

// The diagram holding a node page's node: a diagram file next to its _nodes folder whose entities have the id.
async function diagramOfNode(abs, id) {
  const dir = dirname(dirname(abs));
  for (const name of ['_sdd.json', '_ops.json', `${basename(dir)}.json`]) {
    const file = relative(ROOT, resolve(dir, name));
    if ((await readBoard(file).catch(() => ({}))).entities?.[id] !== undefined) return file;
  }
}

// Every agent session recorded in docs, for the timeline (src/Sessions.jsx useTimeline), as the panels name them:
// claude_sessions of node and board-note pages ({ file: `wip:<id>`, diagram }), agent_session of Hugo pages
// ({ file: <the .md> }) and the former `orchestrator` of diagrams ({ file: <the json> }). Node conversations first,
// so a session recorded in several places is shown as one.
const AGENT_SESSION = /^agent_session: \{ id: ([0-9a-f-]{36}), started: "([^"]+)" \}$/m;
export async function recordedSessions() {
  const docs = `${ROOT}/docs`;
  const out = [];
  const skip = (p) => basename(p).startsWith('.') || basename(p) === 'node_modules';
  for await (const rel of glob('**/*.{md,json}', { cwd: docs, exclude: skip })) {
    const abs = resolve(docs, rel);
    const file = `docs/${rel}`;
    const text = await readFile(abs, 'utf8').catch(() => '');
    if (rel.endsWith('.json')) {
      if (!text.includes('"orchestrator"')) continue;
      try {
        const d = JSON.parse(text);
        if (d.orchestrator?.id) out.push({ session: d.orchestrator.id, file, title: `${d.title ?? rel} · former orchestrator`, href: `/diagrams/#/${d.id ?? ''}`, at: d.orchestrator.started });
      } catch {}
      continue;
    }
    const fm = text.match(FM)?.[1];
    if (!fm) continue;
    const page = fm.match(AGENT_SESSION);
    if (page) out.push({ session: page[1], file, title: fmValue(fm, 'title') ?? basename(rel, '.md'), href: pageUrl(abs), at: page[2] });
    const sessions = sessionsOf(fm);
    const key = fmValue(fm, 'node') ? 'node' : 'board';
    const id = fmValue(fm, key);
    if (!sessions.length || !id) continue;
    const diagram = key === 'node' ? await diagramOfNode(abs, id) : undefined;
    const note = await noteOf(id, diagram);
    const href = note ? `/diagrams/#/${note.where.id}/${note.where.pageId}/${id}` : pageUrl(abs);
    for (const s of sessions) out.push({ session: s.id, file: `wip:${id}`, diagram, title: s.name, href, at: s.started });
  }
  const rank = (e) => (e.file.startsWith('wip:') ? 0 : e.file.endsWith('.md') ? 1 : 2);
  return out.sort((a, b) => rank(a) - rank(b));
}

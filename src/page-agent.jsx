// Agent drawer on every page of `hugo server` (layouts/_partials/custom/head-end.html), opened from the navbar's 🤖.
// Tabs: 🕘 History (the timeline of Sessions.jsx useTimeline: nodes visited and every conversation), the page's own .md
// (<meta name="page-agent-file">, /page/chat, recorded in its front matter), and the conversation opened from the
// history: another page's, or a diagram node's (NodeChat).
// ‹ › step through it, as the full-screen panel's ‹ › do (main.jsx): each entry goes back to its place.
// The drawer state lives in localStorage, so it stays open across pages, reloads and tabs.
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { BRIDGE, ChatLog, forgetSession, keyOf, openEntry, resumeCommand, short, useRunChat, useTimeline, when } from './Sessions.jsx';

const KEY = 'page-agent';
const LIST = 'sessions';
const load = () => {
  try {
    return JSON.parse(localStorage.getItem(KEY)) ?? {};
  } catch {
    return {};
  }
};
const save = (ui) => {
  try {
    localStorage.setItem(KEY, JSON.stringify(ui));
  } catch {}
};
const get = (path) => fetch(`${BRIDGE}${path}`).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`bridge answered ${r.status}`))));
// A timeline entry (Sessions.jsx useTimeline): a node visit has no file.
const icon = (file) => (!file ? '🔎' : file.startsWith('wip:') ? '📝' : file.endsWith('.json') ? '🧭' : '📄');
const label = (file) => (!file ? 'Visit' : file.startsWith('wip:') ? 'Node' : file.endsWith('.json') ? 'Former orchestrator' : 'Page');
const NODE = 'node';

// The page's one conversation: its id lives in the page's front matter (`agent_session`), written by the bridge on the
// first message (POST /page/chat), so every browser and the agent's resume command find the same conversation.
function PageChat({ file, page, onReload }) {
  const record = page.session;
  const { chat, setChat, send: post, loadHistory } = useRunChat(`/page/chat:${file}`, file, (ev) => (ev.session || ev.done) && onReload(),
    { file, title: page.title });
  const [input, setInput] = useState('');
  const [catalog, setCatalog] = useState(null); // { root, agent, sessions } from GET /wip/sessions
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState(null);
  const [picking, setPicking] = useState(false);

  useEffect(() => {
    get('/wip/sessions').then(setCatalog).catch(() => setError('Bridge not running: npm run dev.'));
  }, []);
  // Open on the recorded conversation, with its history; kept as is while a run goes or when it already shows it.
  useEffect(() => {
    if (chat && (chat.run || chat.session === (record?.id ?? null))) return;
    setChat({ note: file, session: record?.id ?? null, log: [], run: null });
    if (record?.id) loadHistory(record.id).catch((e) => setError(e.message));
  }, [file, record?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const send = () => {
    const message = input.trim();
    if (!message || !chat || chat.run) return;
    setInput('');
    post('/page/chat', { file, href: location.pathname }, message);
  };
  // An existing session becomes this conversation (replacing the recorded one, after a confirm).
  const attach = (s) => {
    if (record && !confirm(`Replace session ${short(record.id)} with ${short(s.id)}?`)) return;
    fetch(`${BRIDGE}/page/chat/attach`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ file, id: s.id }) })
      .then((r) => (r.ok ? onReload() : Promise.reject(new Error(`attach failed: ${r.status}`))))
      .then(() => setPicking(false))
      .catch((e) => setError(e.message));
  };
  const resumeCmd = record && resumeCommand(catalog, record.id);
  const copy = () => navigator.clipboard.writeText(resumeCmd).then(() => {
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  });

  return (
    <section className="sessions">
      <h2>Page agent</h2>
      <p className="muted">One conversation for the page <strong>{page.title}</strong>. It edits <code>{file}</code>; the page reloads with each edit.</p>
      {record ? (
        <div className="note-editor-bar">
          <span className="muted">Session {short(record.id)} · started {when(record.started)}</span>
          <button className="focus-toggle" title={resumeCmd} onClick={copy}>{copied ? '✓ Copied' : '📋 Resume cmd'}</button>
        </div>
      ) : <p className="muted">No conversation yet: the first message starts it and records its id in the page.</p>}
      <div className="note-editor-bar">
        <button className="focus-toggle" disabled={!!chat?.run} onClick={() => setPicking(!picking)}>{picking ? 'Close' : '🔗 Attach session'}</button>
      </div>
      {picking && (
        <ul className="session-picker">
          {catalog?.sessions.filter((s) => s.id !== record?.id).map((s) => (
            <li key={s.id}>
              <a onClick={() => attach(s)}>{s.title}</a>
              <span className="muted"> · {short(s.id)} · {when(s.updated)}</span>
            </li>
          )) ?? <li className="muted">Loading…</li>}
        </ul>
      )}
      {error && <p className="board-error">{error}</p>}
      {chat && <ChatLog chat={chat} input={input} setInput={setInput} onSend={send} name={catalog?.sessions.find((s) => s.id === chat.session)?.title}
        emptyHint={`Runs in ${catalog?.root ?? 'AGENT_ROOT'} with ${catalog?.agent?.label ?? 'the agent'}.`} />}
    </section>
  );
}

// A diagram node's conversation (a WIP note or any node with a page), shown in the drawer: the same open chat
// ('wip-chat') as the node's own panel, posting to /wip/chat with the node's diagram.
function NodeChat({ entry }) {
  const id = entry.file.slice(4);
  const { chat, setChat, send: post, loadHistory } = useRunChat('wip-chat', id, null, { file: entry.file, diagram: entry.diagram, title: entry.title });
  const [input, setInput] = useState('');
  const [error, setError] = useState(null);
  useEffect(() => {
    if (chat?.run || chat?.session === entry.session) return;
    setChat({ note: id, session: entry.session, log: [], run: null });
    loadHistory(entry.session).catch((e) => setError(e.message));
  }, [id, entry.session]); // eslint-disable-line react-hooks/exhaustive-deps
  const send = () => {
    const message = input.trim();
    if (!message || !chat || chat.run) return;
    setInput('');
    post('/wip/chat', { note: id, session: chat.session ?? undefined, file: entry.diagram, href: entry.href }, message);
  };
  return (
    <section className="sessions">
      <h2>{entry.title}</h2>
      <p className="muted">Node <code>{id}</code>{entry.diagram && <> of <code>{entry.diagram}</code></>} · <a onClick={() => openEntry(entry)}>↗ Open the node</a></p>
      {error && <p className="board-error">{error}</p>}
      {chat && <ChatLog chat={chat} input={input} setInput={setInput} onSend={send} />}
    </section>
  );
}

// A diagram's former orchestrator conversation: no route chats with it any more (agent-bridge.mjs keeps the record as
// history), so its transcript shows read-only. Attach it to a node (its panel's "Attach existing") to continue it.
function FormerChat({ entry }) {
  const { chat, setChat, loadHistory } = useRunChat(`former:${entry.session}`, entry.session, null);
  const [error, setError] = useState(null);
  useEffect(() => {
    setChat({ note: entry.session, session: entry.session, log: [], run: null });
    loadHistory(entry.session).catch((e) => setError(e.message));
  }, [entry.session]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <section className="sessions">
      <h2>{entry.title}</h2>
      <p className="muted">Former orchestrator of <code>{entry.file}</code>, read-only: attach it to a node to continue it.
        {' '}<a onClick={() => openEntry(entry)}>↗ Open the diagram</a></p>
      {error && <p className="board-error">{error}</p>}
      {chat && <ChatLog chat={chat} />}
    </section>
  );
}

function PageAgent({ file, navbar }) {
  const [ui, setUiState] = useState(() => ({ open: false, tab: file ?? LIST, ...load() }));
  const setUi = (next) => {
    save(next);
    setUiState(next);
  };
  // Open, the drawer takes its width from the Hugo body (padding on <body>) instead of covering it; wide: half the window.
  useEffect(() => {
    const html = document.documentElement;
    html.classList.toggle('page-agent-open', ui.open);
    html.classList.toggle('page-agent-wide', ui.open && !!ui.wide);
  }, [ui.open, ui.wide]);
  const { list, at, entryAt } = useTimeline();
  const [data, setData] = useState({}); // file → GET /page
  const [error, setError] = useState(null);
  const loadFile = (f) => get(`/page?file=${encodeURIComponent(f)}`)
    .then((d) => setData((x) => ({ ...x, [f]: d })))
    .catch((e) => setError(`${f}: ${e.message}. The agent needs the local bridge: npm run dev.`));

  // This page's file, and another page's whose conversation was opened from the list.
  const files = [...new Set([file, ui.tab?.endsWith('.md') && ui.tab].filter(Boolean))];
  useEffect(() => {
    if (ui.open) files.filter((f) => !data[f]).forEach(loadFile);
  }, [ui.open, files.join()]); // eslint-disable-line react-hooks/exhaustive-deps

  const tab = files.includes(ui.tab) || (ui.tab === NODE && ui.entry) ? ui.tab : LIST;
  const d = data[tab];
  // A conversation shows here, in its tab; a visit or a former orchestrator only has its place to go to.
  const show = (e, more) => {
    if (e.file?.startsWith('wip:') || (e.file?.endsWith('.json') && e.session)) return setUi({ ...ui, ...more, tab: NODE, entry: e });
    if (e.file?.endsWith('.md')) return setUi({ ...ui, ...more, tab: e.file });
    more && setUi({ ...ui, ...more });
    openEntry(e);
  };
  // ‹ ›: back to the entry's place, its conversation open in the drawer.
  const step = (by) => {
    const e = entryAt(by);
    if (!e) return;
    show(e, { open: true });
    if (e.file?.startsWith('wip:') || e.file?.endsWith('.json') || e.file?.endsWith('.md')) openEntry(e); // show() went there for the others
  };

  const toggle = <button className="page-agent-toggle" title="Agent sessions" onClick={() => setUi({ ...ui, open: !ui.open })}>🤖 Agent</button>;
  return (
    <>
      {navbar ? createPortal(toggle, navbar) : toggle}
      {ui.open && (
        <aside className="page-agent-drawer">
          <div className="menu panel-menu">
            <button title="Older" disabled={!list.length || at === list.length - 1} onClick={() => step(1)}>‹</button>
            <button title="Newer" disabled={!list.length || at === 0} onClick={() => step(-1)}>›</button>
            <button className={tab === LIST ? 'on' : ''} onClick={() => setUi({ ...ui, tab: LIST })}>🕘 History</button>
            {files.map((f) => (
              <button key={f} className={tab === f ? 'on' : ''} title={f} onClick={() => setUi({ ...ui, tab: f })}>
                📄 {f === file ? 'Page' : data[f]?.title ?? 'Page'}
              </button>
            ))}
            {ui.entry && <button className={tab === NODE ? 'on' : ''} title={ui.entry.file} onClick={() => setUi({ ...ui, tab: NODE })}>{ui.entry.file?.endsWith('.json') ? '🧭 Former' : '📝 Node'}</button>}
            <button className="page-agent-close" title={ui.wide ? 'Narrow' : 'Expand'} onClick={() => setUi({ ...ui, wide: !ui.wide })}>{ui.wide ? '⇥' : '⇤'}</button>
            <button title="Close" onClick={() => setUi({ ...ui, open: false })}>✕</button>
          </div>
          {error && <p className="board-error">{error}</p>}
          {tab === LIST && (
            <section className="sessions">
              <h2>History</h2>
              <p className="muted">Nodes visited and agent conversations, newest first; then the ones recorded in docs. ‹ › step through it.</p>
              {list.length ? (
                <ul className="session-list">
                  {list.map((e, i) => (
                    <li key={keyOf(e)} className={i === at ? 'current' : ''}>
                      <div className="session-name"><a onClick={() => show(e)}>{icon(e.file)} {e.title}</a>
                        {e.session && <a title="Go to its place" onClick={() => openEntry(e)}> ↗</a>}
                        <button className="page-agent-close" title="Forget this entry (the session itself stays)" onClick={() => forgetSession(e)}>✕</button></div>
                      <div className="muted session-when">{label(e.file)}{e.session && ` · ${short(e.session)}`} · {when(e.at)} · {e.href}</div>
                    </li>
                  ))}
                </ul>
              ) : <p className="muted">Nothing yet. Nodes and conversations appear here once opened.</p>}
            </section>
          )}
          {d && tab !== LIST && tab !== NODE && <PageChat key={tab} file={tab} page={d} onReload={() => loadFile(tab)} />}
          {tab === NODE && (ui.entry.file?.endsWith('.json')
            ? <FormerChat key={keyOf(ui.entry)} entry={ui.entry} />
            : <NodeChat key={keyOf(ui.entry)} entry={ui.entry} />)}
        </aside>
      )}
    </>
  );
}

// Not inside the ?embed iframe of a diagram: its host page has the drawer.
if (!document.documentElement.classList.contains('reactflow-embed')) {
  const file = document.querySelector('meta[name="page-agent-file"]')?.content;
  const nav = document.querySelector('.hextra-nav-container nav');
  const navbar = nav && Object.assign(document.createElement('span'), { className: 'page-agent-navbar' });
  navbar && nav.append(navbar);
  const root = Object.assign(document.createElement('div'), { className: 'reactflow-app page-agent' });
  document.body.append(root);
  createRoot(root).render(<PageAgent file={file} navbar={navbar} />);
}

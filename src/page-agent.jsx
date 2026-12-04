// Agent drawer on every page of `hugo server` (layouts/_partials/custom/head-end.html), opened from the navbar's 🤖.
// Tabs: the page's own .md (<meta name="page-agent-file">, /page/chat, recorded in its front matter) and 🕘 Sessions,
// the list of every conversation (rememberSession in Sessions.jsx). Diagram nodes chat in the diagram's panel.
// ‹ › step through that list: each session goes back to where it was first open (a Hugo page, a diagram, the WIP board).
// The drawer state lives in localStorage, so it stays open across pages, reloads and tabs.
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { BRIDGE, ChatLog, forgetSession, recentSessions, resumeCommand, short, useRunChat, when } from './Sessions.jsx';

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
const icon = (file) => (file.startsWith('wip:') ? '📝' : file.endsWith('_ops.json') ? '⚙️' : file.endsWith('.json') ? '🧭' : '📄');
const label = (file) => (file.startsWith('wip:') ? 'WIP note' : file.endsWith('_ops.json') ? 'Ops' : file.endsWith('.json') ? 'Diagram' : 'Page');
const here = () => location.pathname + location.hash;

function useRecent() {
  const [list, setList] = useState(recentSessions);
  useEffect(() => {
    const update = () => setList(recentSessions());
    window.addEventListener('agent-recent', update);
    window.addEventListener('storage', update); // other tabs
    return () => {
      window.removeEventListener('agent-recent', update);
      window.removeEventListener('storage', update);
    };
  }, []);
  return list;
}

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
  const recent = useRecent();
  const [data, setData] = useState({}); // file → GET /page
  const [error, setError] = useState(null);
  const loadFile = (f) => get(`/page?file=${encodeURIComponent(f)}`)
    .then((d) => setData((x) => ({ ...x, [f]: d })))
    .catch((e) => setError(`${f}: ${e.message}. The agent needs the local bridge: npm run dev.`));

  const files = file ? [file] : [];
  useEffect(() => {
    if (ui.open) files.filter((f) => !data[f]).forEach(loadFile);
  }, [ui.open, files.join()]); // eslint-disable-line react-hooks/exhaustive-deps

  const tab = files.includes(ui.tab) ? ui.tab : LIST;
  const d = data[tab];
  const session = tab === LIST ? null : d?.session?.id;
  const at = recent.findIndex((e) => e.session === session && e.file === tab);
  // Opens a session where it was first open: its file's tab, and its page or diagram when that is elsewhere.
  const go = (e) => {
    // A WIP note keeps one open chat for the board (Sessions.jsx): make it this session, the note aside shows it.
    if (e.file.startsWith('wip:')) localStorage.setItem('wip-chat', JSON.stringify({ note: e.file.slice(4), session: e.session, log: [], run: null }));
    setUi({ ...ui, open: true, tab: e.file.endsWith('.md') ? e.file : LIST });
    if (e.href !== here()) location.href = e.href;
  };
  // The list is newest first: ‹ goes to an older session, › to a newer one; from elsewhere, both open the newest.
  const step = (by) => {
    const e = recent[at < 0 ? 0 : at + by];
    if (e) go(e);
  };

  const toggle = <button className="page-agent-toggle" title="Agent sessions" onClick={() => setUi({ ...ui, open: !ui.open })}>🤖 Agent</button>;
  return (
    <>
      {navbar ? createPortal(toggle, navbar) : toggle}
      {ui.open && (
        <aside className="page-agent-drawer">
          <div className="menu panel-menu">
            <button title="Older session" disabled={!recent.length || at === recent.length - 1} onClick={() => step(1)}>‹</button>
            <button title="Newer session" disabled={!recent.length || at === 0} onClick={() => step(-1)}>›</button>
            <button className={tab === LIST ? 'on' : ''} onClick={() => setUi({ ...ui, tab: LIST })}>🕘 Sessions</button>
            {files.map((f) => (
              <button key={f} className={tab === f ? 'on' : ''} title={f} onClick={() => setUi({ ...ui, tab: f })}>
                {icon(f)} {f === file ? 'Page' : label(f)}
              </button>
            ))}
            <button className="page-agent-close" title={ui.wide ? 'Narrow' : 'Expand'} onClick={() => setUi({ ...ui, wide: !ui.wide })}>{ui.wide ? '⇥' : '⇤'}</button>
            <button title="Close" onClick={() => setUi({ ...ui, open: false })}>✕</button>
          </div>
          {error && <p className="board-error">{error}</p>}
          {tab === LIST && (
            <section className="sessions">
              <h2>Agent sessions</h2>
              {recent.length ? (
                <ul className="session-list">
                  {recent.map((e) => (
                    <li key={`${e.session} ${e.file}`} className={e.session === session && e.file === tab ? 'current' : ''}>
                      <div className="session-name"><a onClick={() => go(e)}>{icon(e.file)} {e.title}</a>
                        <button className="page-agent-close" title="Forget this entry (the session itself stays)" onClick={() => forgetSession(e)}>✕</button></div>
                      <div className="muted session-when">{label(e.file)} · {short(e.session)} · active {when(e.at)} · {e.href}</div>
                    </li>
                  ))}
                </ul>
              ) : <p className="muted">No conversation yet. Sessions appear here once opened in a page, a diagram or a WIP note.</p>}
            </section>
          )}
          {d && tab !== LIST && <PageChat key={tab} file={tab} page={d} onReload={() => loadFile(tab)} />}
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

// Agent sessions of a diagram node (a WIP note or any other node), in its panel. Sessions run in AGENT_ROOT through agent-bridge.mjs (agent chosen by env
// AGENT, src/agent-bridges) and are listed in the note page's claude_sessions front matter, so the agent's resume
// command (resumeCommand) picks them up from AGENT_ROOT.
// Recording a session or an agent edit livereloads the page: the open chat lives in sessionStorage and its run
// is followed again from the last event seen.
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { marked } from 'marked';
import { turnsOf, withMark } from './turns.js';

// Agent replies render as Markdown. Raw HTML is shown escaped and only http(s)/mailto/relative/anchor URLs
// become links or images: the agent may echo untrusted content from files or the web.
const escapeHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// Allowlist, not a scheme blocklist: `java&#x73;cript:` passes marked verbatim and the browser decodes it.
const safeUrl = (href) => /^(https?:\/\/|mailto:|[/#?]|\.\.?\/)/i.test(href ?? '') || !/[:&]/.test(href ?? '');
marked.use({
  breaks: true,
  renderer: {
    html: escapeHtml,
    link: (href, title, text) => (safeUrl(href) ? false : text),
    image: (href, title, text) => (safeUrl(href) ? false : escapeHtml(text ?? '')),
  },
});
export const markdown = (text) => ({ __html: marked.parse(text) });

export const BRIDGE = 'http://127.0.0.1:5182';

// The shell command to continue a session by hand. catalog: GET /wip/sessions → { root, agent: { resume } }.
export const resumeCommand = (catalog, id) =>
  `cd ${catalog?.root ?? 'AGENT_ROOT'} && ${(catalog?.agent?.resume ?? '<agent> --resume {id}').replace('{id}', id)}`;

// localStorage, not sessionStorage: chats and the recent list survive closing the tab and are shared by every tab.
const loadChat = (key) => {
  try {
    return JSON.parse(localStorage.getItem(key));
  } catch {
    return null;
  }
};
const storeChat = (key, chat) => {
  try {
    chat ? localStorage.setItem(key, JSON.stringify(chat)) : localStorage.removeItem(key);
  } catch {}
};

// The timeline behind both ‹ › pairs (the agent drawer, src/page-agent.jsx, and the full-screen panel, main.jsx), newest
// first. Two kinds of entry, in this browser's localStorage:
// - a conversation: { session, file, diagram?, title, href, at }. file is what it edits (a docs .md, `wip:<node id>`,
//   with diagram the file holding that node; none for a WIP board note); href is where it was first open.
// - a node visit: { href, title, at }, each node shown in the diagram panel.
// useTimeline adds, after them, the sessions recorded in docs that this browser has not seen (GET /sessions/recorded).
const RECENT = 'agent-recent';
const CURSOR = 'agent-recent-at'; // the key of the entry ‹ › last opened
export const recentSessions = () => loadChat(RECENT) ?? [];
export const keyOf = (e) => (e.session ? `${e.session} ${e.file}` : e.href);
const here = () => location.pathname + location.hash;
// At most 40 conversations and 30 visits: clicking around a board must not push the conversations out.
const store = (list) => {
  const n = { s: 0, v: 0 };
  storeChat(RECENT, list.filter((e) => (e.session ? ++n.s <= 40 : ++n.v <= 30)));
  window.dispatchEvent(new Event(RECENT));
};
export const forgetSession = (entry) => store(recentSessions().filter((e) => keyOf(e) !== keyOf(entry)));
// touch: new activity, moves it first; otherwise only its title and place are updated, so stepping through the
// list with ‹ › does not reorder it.
export function rememberSession(entry, touch) {
  const list = recentSessions();
  const old = list.find((e) => e.session === entry.session && e.file === entry.file); // a session may serve several files
  // href: where it was first open, its home; the drawer may show it elsewhere without moving it.
  const next = { ...old, ...entry, href: old?.href ?? here(), at: touch || !old ? new Date().toISOString() : old.at };
  const rest = list.filter((e) => e !== old);
  store(touch || !old ? [next, ...rest] : list.map((e) => (e === old ? next : e)));
}
// A node shown in the panel. Reached by ‹ ›, it keeps its place in the list.
export function rememberVisit(href, title) {
  const list = recentSessions();
  const cursor = localStorage.getItem(CURSOR);
  if (list.some((e) => keyOf(e) === cursor && e.href === href)) return;
  localStorage.setItem(CURSOR, href);
  store([{ href, title, at: new Date().toISOString() }, ...list.filter((e) => e.session || e.href !== href)]);
}
// Goes back to an entry's place; a node conversation becomes that node's open chat (the panel's Sessions show it).
export function openEntry(e) {
  localStorage.setItem(CURSOR, keyOf(e));
  if (e.file?.startsWith('wip:')) storeChat('wip-chat', { note: e.file.slice(4), session: e.session, log: [], run: null });
  if (e.href !== here()) location.href = e.href;
  else window.dispatchEvent(new Event(RECENT));
}

// Fetched once per page load: the bridge reads every page and diagram for it.
let recorded;
export function useTimeline() {
  const [, bump] = useState(0);
  const [found, setFound] = useState([]);
  useEffect(() => {
    const update = () => bump((n) => n + 1);
    addEventListener(RECENT, update);
    addEventListener('storage', update); // other tabs
    addEventListener('hashchange', update);
    recorded ??= fetch(`${BRIDGE}/sessions/recorded`).then((r) => (r.ok ? r.json() : [])).catch(() => []);
    recorded.then(setFound);
    return () => {
      removeEventListener(RECENT, update);
      removeEventListener('storage', update);
      removeEventListener('hashchange', update);
    };
  }, []);
  const local = recentSessions();
  const seen = new Set(local.map((e) => e.session));
  const list = [...local, ...found.filter((e) => !seen.has(e.session) && seen.add(e.session)).sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''))];
  const cursor = localStorage.getItem(CURSOR);
  let at = list.findIndex((e) => keyOf(e) === cursor && e.href === here());
  if (at < 0) at = list.findIndex((e) => !e.session && e.href === here());
  // Newest first: ‹ (by 1) goes to an older entry, › (by -1) to a newer one; from elsewhere, both open the newest.
  const entryAt = (by) => list[at < 0 ? 0 : at + by];
  return { list, at, entryAt };
}
export const when = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
export const short = (id) => id.slice(0, 8);

// One open chat per storage key, bound to a scope (a note id, a _sdd.json path): survives livereloads in
// sessionStorage and follows a run still going after one. chat: { note: scope, session (null until the bridge
// names it), log: [[role, text]], run: { id, seen } | null }. onEvent(ev) sees every run event (session, done…).
// bind { file, title }: what the conversation edits, for the recent list (rememberSession).
export function useRunChat(key, scope, onEvent, bind) {
  const [chat, setChatState] = useState(() => {
    const c = loadChat(key);
    return c?.note === scope ? c : null;
  });
  const setChat = (next) => setChatState((prev) => {
    const value = typeof next === 'function' ? next(prev) : next;
    // A named session reloads its history from the bridge on open: only its tail needs to be stored.
    storeChat(key, value?.session ? { ...value, log: value.log.slice(-50) } : value);
    return value;
  });
  // Another scope: its own chat, if the stored one belongs to it.
  useEffect(() => {
    const c = loadChat(key);
    setChatState(c?.note === scope ? c : null);
  }, [key, scope]);
  // The stored log is this tab's copy: other tabs, the diagram and the Hugo page drawer, or a terminal resume may have
  // added turns since. Re-read the transcript on open and when the tab shows again, unless a run is going here.
  useEffect(() => {
    const refresh = () => {
      const c = loadChat(key);
      if (c?.note === scope && c.session && !c.run) loadHistory(c.session).catch(() => {});
    };
    refresh();
    const onShow = () => document.visibilityState === 'visible' && refresh();
    document.addEventListener('visibilitychange', onShow);
    return () => document.removeEventListener('visibilitychange', onShow);
  }, [key, scope]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    // Only once the chat is this scope's: switching notes or diagrams briefly keeps the previous one.
    if (chat?.session && chat.note === scope && bind) rememberSession({ session: chat.session, ...bind });
  }, [chat?.session, chat?.note, scope, bind?.file, bind?.title]); // eslint-disable-line react-hooks/exhaustive-deps
  // A run still going after a reload: follow it again.
  useEffect(() => {
    if (chat?.run) follow(chat.run);
  }, [chat?.run?.id]);

  // Streams run events from `seen` on; a reload mid-stream re-enters here through the effect above.
  async function follow(run, retries = 3) {
    try {
      const res = await fetch(`${BRIDGE}/stream?run=${run.id}&from=${run.seen}`);
      if (res.status === 404) throw new Error('run lost (bridge restarted?)');
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += value;
        const events = buf.split('\n\n');
        buf = events.pop();
        for (const raw of events) {
          const ev = JSON.parse(raw.replace(/^data: /, ''));
          run.seen++;
          setChat((c) => {
            if (!c || c.run?.id !== run.id) return c;
            const log = [...c.log];
            if (ev.text) log.push(['agent', ev.text]);
            if (ev.tool) log.push(['tool', `${ev.tool} ${ev.target}`]);
            if (ev.error) log.push(['error', ev.error]);
            const session = c.session ?? ev.session ?? ev.sid ?? null;
            return { ...c, log, session, run: ev.done ? null : { ...run } };
          });
          // follow() closes over the scope and bind of the panel that started the run.
          if (bind && (ev.session || ev.done)) {
            const stored = loadChat(key);
            const session = ev.session ?? (stored?.note === scope ? stored.session : null);
            if (session) rememberSession({ session, ...bind }, true);
          }
          onEvent?.(ev);
          if (ev.done) return;
        }
      }
      throw new Error('stream closed before the run finished');
    } catch (e) {
      if (retries > 0 && !e.message.startsWith('run lost')) return setTimeout(() => follow(run, retries - 1), 1000);
      setChat((c) => (c?.run?.id === run.id ? { ...c, log: [...c.log, ['error', e.message]], run: null } : c));
    }
  }

  // Posts a message to `path` (body + { run, message }); the run is stored, and followed, once the bridge has it.
  const send = async (path, body, message) => {
    const run = { id: crypto.randomUUID(), seen: 0 };
    setChat((c) => ({ ...c, log: [...c.log, ['user', message]] }));
    const res = await fetch(`${BRIDGE}${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, run: run.id, message }),
    }).catch((e) => ({ ok: false, statusText: e.message }));
    setChat((c) => (res.ok ? { ...c, run } : { ...c, log: [...c.log, ['error', `bridge: ${res.status ?? ''} ${res.statusText}`]] }));
  };

  // Loads a session's history from its transcript into the open chat.
  const loadHistory = (session) => fetch(`${BRIDGE}/wip/session?id=${session}`).then((r) => r.json())
    .then(({ log }) => setChat((c) => (c?.session === session && !c.run ? { ...c, log: log.map((m) => [m.role, m.text]) } : c)));

  return { chat, setChat, send, loadHistory };
}

// Turn marks per session (turns.js withMark), in this browser.
const TURNS = 'wip-turns';
const MARKS = [undefined, 'open', 'done', 'follow'];
const MARK_ICON = { open: '○', done: '✓', follow: '⚑' };

// The conversation itself: log, input and the "running" state. Shared by node sessions and the page agent.
// name: the session's title (its /rename or AI title), its first chars shown after the id.
// indexIn: a DOM node (the full-screen panel's right column) where the turns are listed: jump, mark, re-ask, copy,
// and onToNote(markdown) → Promise.
export function ChatLog({ chat, input, setInput, onSend, emptyHint, onClose, name, onToNote, indexIn }) {
  // Opens on the latest message, and follows new output only while the reader is at the bottom: scrolled up stays put.
  const log = useRef(null);
  const pinned = useRef(true);
  useEffect(() => {
    pinned.current = true;
  }, [chat.session]);
  useEffect(() => {
    if (log.current && pinned.current) log.current.scrollTop = log.current.scrollHeight;
  }, [chat.log.length, chat.session]);
  const onScroll = (e) => {
    const el = e.currentTarget;
    pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  };
  const box = useRef(null);
  const turns = turnsOf(chat.log);
  const [allMarks, setAllMarks] = useState(() => loadChat(TURNS) ?? {});
  const marks = (chat.session && allMarks[chat.session]?.marks) || {};
  const setMark = (n, mark) => {
    const next = withMark(loadChat(TURNS) ?? {}, chat.session, n, mark);
    storeChat(TURNS, next);
    setAllMarks(next);
  };
  const [flash, setFlash] = useState(null);
  const [said, setSaid] = useState({}); // { [n]: a short result shown on the bullet }
  const say = (n, text) => {
    setSaid((s) => ({ ...s, [n]: text }));
    setTimeout(() => setSaid(({ [n]: _, ...s }) => s), 1500);
  };
  const jump = (n) => {
    const el = log.current?.querySelector(`[data-turn="${n}"]`);
    if (!el) return;
    log.current.scrollBy({ top: el.getBoundingClientRect().top - log.current.getBoundingClientRect().top, behavior: 'smooth' });
    setFlash(n);
    setTimeout(() => setFlash((f) => (f === n ? null : f)), 1500);
  };
  const reask = (t) => {
    setInput(t.ask);
    box.current?.focus();
  };
  const copyTurn = (t) => navigator.clipboard.writeText(t.agentText).then(() => say(t.n, 'Copied'), (e) => say(t.n, `✗ ${e.message}`));
  const toNote = (t) => {
    const ask = (t.ask ?? '').replace(/\s+/g, ' ').slice(0, 80);
    const from = [`> 🤖 ${ask}`, chat.session && `session ${short(chat.session)}`, `turn ${t.n}`].filter(Boolean).join(' · ');
    Promise.resolve(onToNote(`${from}\n\n${t.agentText}`)).then(() => {
      if (chat.session) setMark(t.n, 'done');
      say(t.n, 'Added to note');
    }, (e) => say(t.n, `✗ ${e.message}`));
  };
  // The last question stays in sight while its answer scrolls: 4 lines, clamped in CSS.
  const asked = chat.log.findLast(([role]) => role === 'user')?.[1];
  const title = name?.length > 32 ? `${name.slice(0, 32)}…` : name;
  return (
    <div className="session-chat">
      <div className="session-chat-head">
        <strong title={name}>{chat.session ? `Session ${short(chat.session)}${title ? ` · ${title}` : ''}` : 'New session'}</strong>
        {chat.run && <span className="muted"> · running…</span>}
        {onClose && <button className="focus-toggle" onClick={onClose}>✕</button>}
      </div>
      {indexIn && turns.length > 0 && createPortal(
        <ol className="turn-index">
          {turns.map((t, i) => {
            const mark = marks[t.n];
            const running = chat.run && i === turns.length - 1;
            return (
              <li key={t.n} className={mark ?? ''}>
                <button className="turn-mark" disabled={!chat.session} title={mark ?? 'Mark: open → done → follow-up'}
                  onClick={() => setMark(t.n, MARKS[(MARKS.indexOf(mark) + 1) % MARKS.length])}>{MARK_ICON[mark] ?? t.n}</button>
                <a className="turn-ask" title={t.ask ?? ''} onClick={() => jump(t.n)}>
                  {t.ask ? (t.ask.length > 60 ? `${t.ask.slice(0, 60)}…` : t.ask) : <em>Before the first request</em>}
                </a>
                <span className="turn-state muted">
                  {running ? '…' : `${t.agentText ? '✓' : ''}${t.error ? '✗' : ''}${t.tools ? ` 🔧${t.tools}` : ''}`}
                </span>
                <span className="turn-actions">
                  {onSend && t.ask && <button disabled={!!chat.run} title="Ask again (fills the input)" onClick={() => reask(t)}>↻</button>}
                  {t.agentText && <button title="Copy the answer" onClick={() => copyTurn(t)}>📋</button>}
                  {onToNote && t.agentText && <button title="Append the answer to this node's page" onClick={() => toNote(t)}>→📄</button>}
                </span>
                {said[t.n] && <div className="turn-said muted">{said[t.n]}</div>}
              </li>
            );
          })}
        </ol>, indexIn,
      )}
      {asked && <div className="session-asked" title={asked}>{asked}</div>}
      <div className="session-log" ref={log} onScroll={onScroll}>
        {turns.map((t) => (
          <div key={t.n} className={`turn${flash === t.n ? ' flash' : ''}`} data-turn={t.n}>
            {chat.log.slice(t.start, t.end + 1).map(([role, text], j) => (role === 'agent'
              ? <div key={j} className="msg agent md" dangerouslySetInnerHTML={markdown(text)} />
              : <div key={j} className={`msg ${role}`}>{role === 'tool' ? `🔧 ${text}` : text}</div>))}
          </div>
        ))}
        {!chat.log.length && <p className="muted">{chat.session ? 'Loading history…' : emptyHint}</p>}
      </div>
      {onSend && <textarea ref={box} rows={3} value={input} disabled={!!chat.run} placeholder="Message the agent (Enter to send, Shift+Enter for a new line)"
        onChange={(e) => setInput(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            onSend();
          }
        }} />}
      {onSend && chat.session && <p className="muted session-hint">⚠️ Don't resume it in a terminal while a run here is going.</p>}
    </div>
  );
}

// onChanged: reload the board notes, a session was recorded on the page. file: the diagram holding the note.
// pinned: session ids offered first in Attach existing, even when older than the catalog (a diagram's former orchestrator).
// onAppend(markdown): adds a turn's answer to the node's page (→📄 in the turn list).
export function Sessions({ note, file, onChanged, pinned = [], onAppend, indexIn }) {
  const [catalog, setCatalog] = useState(null); // { root, agent, sessions } from AGENT_ROOT
  const [error, setError] = useState(null);
  const [picking, setPicking] = useState(false);
  const [copied, setCopied] = useState(null);
  const { chat, setChat, send: post, loadHistory } = useRunChat('wip-chat', note.id, (ev) => (ev.session || ev.done) && onChanged(),
    { file: `wip:${note.id}`, diagram: file, title: note.title });
  // The unsent message, per note: kept across remounts (fold, full screen) and note switches.
  const draftKey = `wip-draft:${note.id}`;
  const [input, setInputState] = useState(() => loadChat(draftKey) ?? '');
  useEffect(() => setInputState(loadChat(draftKey) ?? ''), [draftKey]);
  const setInput = (text) => {
    setInputState(text);
    storeChat(draftKey, text);
  };

  useEffect(() => {
    fetch(`${BRIDGE}/wip/sessions`).then((r) => r.json()).then(setCatalog).catch(() => setError('Bridge not running: npm run dev.'));
  }, []);
  useEffect(() => setPicking(false), [note.id]);

  const resumeCmd = (id) => resumeCommand(catalog, id);
  const copy = (id) => navigator.clipboard.writeText(resumeCmd(id)).then(() => {
    setCopied(id);
    setTimeout(() => setCopied(null), 1500);
  });
  const updatedOf = (id) => catalog?.sessions.find((s) => s.id === id)?.updated;

  const open = (session) => {
    setChat({ note: note.id, session, log: [], run: null });
    if (session) loadHistory(session).catch((e) => setError(e.message));
  };

  const attach = (s) => fetch(`${BRIDGE}/wip/session/attach`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ note: note.id, id: s.id, name: s.title, file }),
  }).then((r) => (r.ok ? onChanged() : Promise.reject(new Error(`attach failed: ${r.status}`))))
    .then(() => setPicking(false))
    .catch((e) => setError(e.message));

  const send = () => {
    const message = input.trim();
    if (!message || chat.run) return;
    setInput('');
    post('/wip/chat', { note: note.id, session: chat.session ?? undefined, file, href: location.pathname + location.hash }, message);
  };

  const attached = new Set(note.sessions?.map((s) => s.id));
  return (
    <section className="sessions">
      <h3>{catalog?.agent?.label ?? 'Agent'} sessions</h3>
      {error && <p className="board-error">{error}</p>}
      {note.sessions?.length ? (
        <ul className="session-list">
          {note.sessions.map((s) => (
            <li key={s.id} className={chat?.session === s.id ? 'current' : ''}>
              <div className="session-name">{s.name} <span className="muted">· {short(s.id)} · {s.origin}</span></div>
              <div className="muted session-when">started {when(s.started)}{updatedOf(s.id) && ` · active ${when(updatedOf(s.id))}`}</div>
              <div className="session-actions">
                <button className="focus-toggle" onClick={() => open(s.id)}>💬 Chat</button>
                <button className="focus-toggle" title={resumeCmd(s.id)} onClick={() => copy(s.id)}>
                  {copied === s.id ? '✓ Copied' : '📋 Resume cmd'}
                </button>
              </div>
            </li>
          ))}
        </ul>
      ) : <p className="muted">No sessions yet.</p>}
      <div className="note-editor-bar">
        <button className="focus-toggle" onClick={() => open(null)}>+ New session</button>
        <button className="focus-toggle" onClick={() => setPicking(!picking)}>{picking ? 'Close' : 'Attach existing'}</button>
      </div>
      {picking && (
        <ul className="session-picker">
          {catalog && [...pinned.filter((id) => !catalog.sessions.some((s) => s.id === id)).map((id) => ({ id, title: 'Former orchestrator session' })),
            ...catalog.sessions].filter((s) => !attached.has(s.id)).map((s) => (
            <li key={s.id}>
              <a onClick={() => attach(s)}>{s.title}</a>
              <span className="muted"> · {short(s.id)}{s.updated && ` · ${when(s.updated)}`}</span>
            </li>
          ))}
          {!catalog && <li className="muted">Loading…</li>}
        </ul>
      )}
      {chat && (
        <ChatLog chat={chat} input={input} setInput={setInput} onSend={send} onClose={() => setChat(null)} onToNote={onAppend} indexIn={indexIn}
          name={note.sessions?.find((s) => s.id === chat.session)?.name ?? catalog?.sessions.find((s) => s.id === chat.session)?.title}
          emptyHint={`Runs in ${catalog?.root ?? 'AGENT_ROOT'} with ${catalog?.agent?.label ?? 'the agent'}. The first message starts the session.`} />
      )}
    </section>
  );
}

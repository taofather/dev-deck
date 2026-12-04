// Notes: entities with a `title` (WIP board notes, NOTE- nodes of any diagram). The canvas draws them (main.jsx Card);
// this file holds what the panel shows for one: NoteAside, its labels, properties and body. Bodies, labels and agent
// sessions live in the note's page, written by the bridge (note-pages.mjs, /wip/*). Only works under `npm run dev`.
// Every other node of a diagram has the same page: main.jsx's Panel shows its PageBody and Sessions.
import { useEffect, useRef, useState } from 'react';
import { Sessions, markdown } from './Sessions.jsx';
import { useMermaid } from './Assertions.jsx';

export const BRIDGE = 'http://127.0.0.1:5182/wip';
// Relation label of a parent arrow (a note added with + under another); any other relation is a link.
export const FROM = 'from';
// Search over a WIP note: its board entity (title, linear, props) and its page (body, tags). Shared by every board.
export const noteMatches = (id, e, page, q) => [id, JSON.stringify(e ?? ''), page?.body ?? '', (page?.tags ?? []).join(' ')]
  .join(' ').toLowerCase().includes(q);

// The notes of a diagram file for the aside: each note-shaped entity with its page data (body, page, sessions, tags),
// its parent (from) and its links. On a board every entity is a note.
// ponytail: board entities written as a plain string count as notes only on board files; other diagrams' notes always have a title.
export const notesOf = (raw, pages, board) => {
  const notes = Object.entries(raw.entities ?? {})
    .filter(([, e]) => (board ? true : typeof e === 'object' && e?.title !== undefined))
    .map(([id, e]) => ({ id, ...(typeof e === 'string' ? { title: e } : e), tags: [], ...pages[id] }));
  const byId = new Map(notes.map((n) => [n.id, n]));
  for (const [a, b, label] of raw.relations ?? []) {
    const s = byId.get(a);
    const t = byId.get(b);
    if (!s || !t) continue;
    if (label === FROM) t.from = a;
    else s.links = [...(s.links ?? []), b];
  }
  return notes;
};

// Markdown links, bare URLs and DSL refs become links; everything else stays plain text.
const TOKEN = /\[([^\]]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s)]+)|\b([A-Z][A-Z0-9]+-[\w.-]*[\w])/g;
// Rendered as Markdown (markdown(): raw HTML escaped, URL allowlist). A DSL ref becomes a `#ref:` link, coloured by kind
// and opened in the diagram on click; external links open in a new tab. Code (fences, spans) is left as written, so
// ```mermaid blocks keep their ids and render as diagrams; a click on one opens it full size (.mermaid-modal, custom.css).
const CODE = /(```[\s\S]*?```|`[^`\n]*`)/;
function Body({ text, isRef, colorOf, onRef }) {
  const ref = useRef(null);
  const modal = useRef(null);
  useMermaid(ref, text);
  const md = text.split(CODE).map((part, i) => (i % 2 ? part
    : part.replace(TOKEN, (all, label, href, url, id) => (id && isRef(id) ? `[${id}](#ref:${id})` : all)))).join('');
  const html = markdown(md).__html
    .replace(/<a href="#ref:([^"]+)"/g, (_, id) => `<a href="#ref:${id}" style="color:${colorOf(id)}"`)
    .replace(/<a href="http/g, '<a target="_blank" rel="noreferrer" href="http');
  const click = (e) => {
    const svg = e.target.closest('.assertion-mermaid')?.querySelector('svg');
    if (svg) {
      const box = document.createElement('div');
      box.append(svg.cloneNode(true));
      modal.current.replaceChildren(box);
      return modal.current.showModal();
    }
    const id = e.target.closest('a[href^="#ref:"]')?.getAttribute('href').slice(5);
    if (!id) return;
    e.preventDefault();
    onRef(id);
  };
  return (
    <>
      <div ref={ref} className="note-body md" onClick={click} dangerouslySetInnerHTML={{ __html: html }} />
      <dialog ref={modal} className="mermaid-modal" onClick={(e) => e.target === modal.current && modal.current.close()} />
    </>
  );
}

// Labels: the note page's tags, shown as pastel post-its. `wip` is on every board page and is left out.
export const labelsOf = (note) => (note.tags ?? []).filter((t) => t !== 'wip');
// Material 100-200 pastels; a label keeps its colour wherever it appears (hash of its text).
const STICKY = ['#fff59d', '#f8bbd0', '#c5e1a5', '#b3e5fc', '#ffcc80', '#d1c4e9', '#b2dfdb', '#ffab91'];
const stickyColor = (label) => STICKY[[...label].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % STICKY.length];
// A slight tilt per label, -3°..3°, stable across renders.
const stickyTilt = (label, i) => `${((label.length * 7 + i * 5) % 7) - 3}deg`;
export function Sticky({ label, i = 0, onRemove }) {
  return (
    <span className="sticky" style={{ '--sticky': stickyColor(label), '--tilt': stickyTilt(label, i), '--i': i }}>
      {label}
      {onRemove && <button title={`Remove "${label}"`} onClick={onRemove}>×</button>}
    </span>
  );
}
const MAX_STICKIES = 4;
// The post-its on top of a node (a board note or a diagram card): the first MAX_STICKIES, then +n.
export const Stickies = ({ labels }) => labels.length > 0 && (
  <div className="stickies" aria-label="Labels">
    {labels.slice(0, MAX_STICKIES).map((l, i) => <Sticky key={l} label={l} i={i} />)}
    {labels.length > MAX_STICKIES && <span className="sticky more">+{labels.length - MAX_STICKIES}</span>}
  </div>
);

// A node's or note's `props`: one key / value row each, shown inside its card. A row saves when it loses focus (or on Enter),
// ✕ removes it at once; rows without a key are dropped on save.
// addSignal: when given, the "+ Property" button lives outside (the note aside's label row); each increment adds a row.
export function KeyValues({ pairs, onChange, addSignal }) {
  const [rows, setRows] = useState(() => pairs.map(([k, v]) => [String(k), String(v ?? '')]));
  // Only clicks after mount add a row: a remount (another note selected) may see the previous note's count once.
  const seen = useRef(addSignal);
  useEffect(() => {
    if (addSignal === seen.current) return;
    seen.current = addSignal;
    if (addSignal) setRows((r) => [...r, ['', '']]);
  }, [addSignal]);
  if (addSignal !== undefined && !rows.length) return null;
  const save = (next) => {
    const clean = next.map(([k, v]) => [k.trim(), v.trim()]).filter(([k]) => k);
    if (JSON.stringify(clean) !== JSON.stringify(pairs)) onChange(clean.length ? clean : undefined);
  };
  const set = (i, j) => (e) => setRows(rows.map((r, n) => (n === i ? Object.assign([...r], { [j]: e.target.value }) : r)));
  return (
    <fieldset className="op-targets kv-editor">
      <legend>Properties</legend>
      {rows.map(([k, v], i) => (
        <div key={i} className="kv-row" onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && save(rows)}
          onKeyDown={(e) => e.key === 'Enter' && e.target.tagName === 'INPUT' && save(rows)}>
          <input aria-label="Key" placeholder="key" value={k} onChange={set(i, 0)} />
          <input aria-label="Value" placeholder="value" value={v} onChange={set(i, 1)} />
          <button className="focus-toggle" title="Remove" onClick={() => {
            const next = rows.filter((_, n) => n !== i);
            setRows(next);
            save(next);
          }}>✕</button>
        </div>
      ))}
      {addSignal === undefined && <button className="focus-toggle" onClick={() => setRows([...rows, ['', '']])}>+ Property</button>}
    </fieldset>
  );
}

// Linear status line of a note created from a cycle issue: live state when the sidebar has it, else the saved one.
// A link to the issue in the aside only: in the node a click selects the note (and opens the aside).
export function Status({ linear, state, link = false }) {
  const content = (
    <>
      <span className="swatch" style={{ background: state.color }} /> {state.name}
      <span className="linear-id">{linear.id}</span>
    </>
  );
  return link
    ? <a className="note-linear" href={linear.url} target="_blank" rel="noreferrer">{content}</a>
    : <div className="note-linear">{content}</div>;
}

// Blur handler that commits only when focus moved elsewhere in the page. When the window itself loses focus
// (macOS emoji palette ⌃⌘Space, ⌘Tab) the field stays document.activeElement, so editing goes on.
const onFocusLeft = (commit) => (e) => {
  const el = e.currentTarget;
  setTimeout(() => el.isConnected && !el.contains(document.activeElement) && commit());
};
export const stateOf = (note, issues) => note.linear && (issues?.find((i) => i.identifier === note.linear.id)?.state ?? note.linear.state);

// Hextra's theme toggle puts .dark on <html>; React Flow follows it live.
const isDark = () => document.documentElement.classList.contains('dark');
export function useDark() {
  const [dark, setDark] = useState(isDark);
  useEffect(() => {
    const o = new MutationObserver(() => setDark(isDark()));
    o.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => o.disconnect();
  }, []);
  return dark;
}


// Aside label editor: post-its with ×, and an input that adds one on Enter (comma-separated adds several).
// onSave(next labels) returns a promise; its error shows next to the input. Shared with the diagram node editor.
// children: more add controls in the same row (the note aside's "+ property").
export function Labels({ labels, onSave, children }) {
  const [input, setInput] = useState('');
  const [error, setError] = useState(null);
  const save = (next) => Promise.resolve(onSave(next)).then(() => setError(null)).catch((e) => setError(e.message));
  const add = () => {
    const fresh = input.split(',').map((t) => t.trim()).filter((t) => t && !labels.includes(t));
    setInput('');
    if (fresh.length) save([...labels, ...fresh]);
  };
  return (
    <div className="labels">
      {labels.map((l, i) => <Sticky key={l} label={l} i={i} onRemove={() => save(labels.filter((x) => x !== l))} />)}
      <input value={input} placeholder="+ label" aria-label="Add a label" onChange={(e) => setInput(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') add();
          if (e.key === 'Escape') setInput('');
        }} />
      {children}
      {error && <span className="board-error">{error}</span>}
    </div>
  );
}

// Right-hand aside for the selected note: its full body plus the notes it is related to.
// A note onto another WIP board (docs/_WIP/board/<name>/<name>.json), with its page; the bridge rewrites both boards.
// Resolves to { board, pageId, page }: where the note is now.
export const moveNote = (id, to) => fetch(`${BRIDGE}/move`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, to }),
}).then((r) => (r.ok ? r.json() : r.text().then((t) => Promise.reject(new Error(t || (r.status === 404
  ? 'The bridge predates board moves: restart npm run dev.' : `move failed: ${r.status}`))))));

// A node's page body: rendered Markdown, ✎ Edit to change it (saved by onSaveBody(id, text), which creates the page).
export function PageBody({ note, onSaveBody, isRef, colorOf, onRef }) {
  const [draft, setDraft] = useState(null);
  const [saving, setSaving] = useState(null);
  // Another note selected: drop the unsaved draft of the previous one.
  useEffect(() => {
    setDraft(null);
    setSaving(null);
  }, [note.id]);
  const save = () => {
    setSaving('Saving…');
    onSaveBody(note.id, draft)
      .then(() => {
        setDraft(null);
        setSaving(null);
      })
      .catch((e) => setSaving(e.message));
  };
  return (
    <>
      {draft !== null ? (
        <div className="note-editor">
          <textarea autoFocus rows={Math.max(10, draft.split('\n').length + 2)} value={draft} onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setDraft(null);
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) save();
            }} />
          <div className="note-editor-bar">
            <button className="focus-toggle" onClick={save} disabled={saving === 'Saving…'}>Save ⌘↵</button>
            <button className="focus-toggle" onClick={() => setDraft(null)}>Cancel</button>
            {saving && <span className="board-error">{saving}</span>}
          </div>
        </div>
      ) : (
        <>
          {note.body ? <Body text={note.body} isRef={isRef} colorOf={colorOf} onRef={onRef} /> : <p className="muted">Empty page.</p>}
          <div className="note-editor-bar">
            <button className="focus-toggle" onClick={() => setDraft(note.body ?? '')}>✎ Edit</button>
            {note.page && <a href={note.page}>📄 Page</a>}
          </div>
        </>
      )}
    </>
  );
}

// boards: the other WIP boards ({ file, title }); onMove(file) moves the note there.
export function NoteAside({ note, file, notes, issues, isRef, colorOf, onRef, onSelect, onSaveBody, onSaveTags, onRename, onReload, onSaveProps, boards = [], onMove, wide }) {
  // Title: click to rename; Enter or blur saves, Esc cancels. Saved like a rename on the node (board.json + page).
  const [title, setTitle] = useState(null);
  const rename = () => {
    if (title === null) return;
    const next = title.trim() || 'Untitled';
    if (next !== note.title) onRename(note.id, next);
    setTitle(null);
  };
  const [saving, setSaving] = useState(null); // a failed move
  // "+ property" in the label row: each click adds an empty property row (KeyValues addSignal).
  const [addProp, setAddProp] = useState(0);
  const [tab, setTab] = useState('sessions');
  // Another note selected: reset its title edit and move error.
  useEffect(() => {
    setSaving(null);
    setTitle(null);
    setAddProp(0);
  }, [note.id]);
  // Every arrow touching this note: parent and children (from), links out and in. Rotating is on the arrow's own menu.
  const byId = (id) => notes.find((n) => n.id === id);
  const rels = [
    note.from && byId(note.from) && { kind: 'from', source: note.from, target: note.id, other: byId(note.from), label: 'Related to ↑' },
    ...notes.filter((n) => n.from === note.id).map((n) => ({ kind: 'from', source: note.id, target: n.id, other: n, label: 'Related ↓' })),
    ...(note.links ?? []).filter(byId).map((t) => ({ kind: 'link', source: note.id, target: t, other: byId(t), label: 'Links to →' })),
    ...notes.filter((n) => n.links?.includes(note.id)).map((n) => ({ kind: 'link', source: n.id, target: note.id, other: n, label: 'Linked from ←' })),
  ].filter(Boolean);
  // Pieces of the aside. Maximized (wide): labels, properties, move and related notes go to a left column; body and sessions are tabs.
  const head = (
    <>
      <div className="badge" style={{ background: 'var(--color-dark-green-600)' }}>WIP note</div>
      {title !== null ? (
        <input className="note-aside-title-input" autoFocus value={title} onChange={(e) => setTitle(e.target.value)} onBlur={onFocusLeft(rename)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') rename();
            if (e.key === 'Escape') setTitle(null);
          }} />
      ) : (
        <h2 className="note-aside-title" title="Click to rename" onClick={() => setTitle(note.title)}>{note.title}</h2>
      )}
      {note.linear && <Status linear={note.linear} state={stateOf(note, issues)} link />}
    </>
  );
  const tags = (
    <>
      <Labels key={note.id} labels={labelsOf(note)} onSave={(next) => onSaveTags(note.id, ['wip', ...next])}>
        {onSaveProps && <button className="label-add" onClick={() => setAddProp((n) => n + 1)}>+ property</button>}
      </Labels>
      {onSaveProps && <div className="diagram-editor"><KeyValues key={note.id} pairs={note.props ?? []} addSignal={addProp} onChange={(next) => onSaveProps(note.id, next)} /></div>}
      {onMove && boards.length > 0 && (
        <p className="pages-of muted">
          <select className="focus-toggle" value="" onChange={(e) => {
            const to = boards.find((b) => b.file === e.target.value);
            const linked = rels.length ? `\nIts ${rels.length} arrow(s) to notes on this board are removed.` : '';
            if (to && confirm(`Move "${note.title}" to ${to.title}?${linked}`)) onMove(to.file).catch((err) => setSaving(err.message));
          }}>
            <option value="">↪ Move to board…</option>
            {boards.map((b) => <option key={b.file} value={b.file}>{b.title}</option>)}
          </select>
          {saving && <span className="board-error"> {saving}</span>}
        </p>
      )}
    </>
  );
  const main = <PageBody note={note} onSaveBody={onSaveBody} isRef={isRef} colorOf={colorOf} onRef={onRef} />;
  const sessions = <Sessions note={note} file={file} onChanged={onReload} />;
  const related = rels.length > 0 && (
    <>
      <h3>Relations</h3>
      <ul className="note-rels">
        {rels.map((r) => (
          <li key={`${r.kind}:${r.source}>${r.target}`}>
            <span className="muted">{r.label}</span> <a onClick={() => onSelect(r.other.id)}>{r.other.title}</a>
          </li>
        ))}
      </ul>
    </>
  );
  const hint = <p className="muted">Click the title above to rename the note. The body is saved as Markdown in docs/_WIP/board.</p>;
  return wide ? (
    <aside className="panel note-wide">
      <div className="note-side">{tags}{related}</div>
      <div className="note-main">
        {head}
        <div className="menu panel-menu">
          {[['sessions', '🤖 Agent sessions'], ['note', '📝 Note']].map(([t, label]) => (
            <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{label}</button>
          ))}
        </div>
        {tab === 'note' ? main : sessions}
        {hint}
      </div>
    </aside>
  ) : (
    <aside className="panel">{head}{tags}{main}{sessions}{related}{hint}</aside>
  );
}

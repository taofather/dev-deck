// WIP board page: the `board: true` page of a JSON diagram (docs/_WIP/board/board.json), free-positioned notes edited
// in place. The diagram loads and saves through /sdd with the SddEdit.js ops, like any other; note bodies, labels and
// Agent sessions live in docs/_WIP/board pages, written by the bridge (note-pages.mjs, /wip/*). Only works under
// `npm run dev`, the bridge is local.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Sessions, markdown } from './Sessions.jsx';
import { useMermaid } from './Assertions.jsx';
import { loadSdd, ops, saveSdd } from './SddEdit.js';
import { ReactFlow, Background, Controls, Panel, Handle, Position, MarkerType, NodeResizeControl, useReactFlow, useConnection, useUpdateNodeInternals } from '@xyflow/react';

const BRIDGE = 'http://127.0.0.1:5182/wip';
// Relation label of a parent arrow (a note added with + under another); any other relation is a link.
const FROM = 'from';
const NOTE_W = 320;
// Sides an arrow end can sit on, in the order "Rotate origin/destination" walks them. Stored per relation:
// - parent arrow, on the child: fromSide (default bottom), toSide (default top);
// - link, on the source note: linkSides[target] (default right), linkToSides[target] (default left).
const SIDES = ['right', 'bottom', 'left', 'top'];
const POSITION = { right: Position.Right, bottom: Position.Bottom, left: Position.Left, top: Position.Top };
const nextSide = (side) => SIDES[(SIDES.indexOf(side) + 1) % SIDES.length];
const DEFAULT = { from: { origin: 'bottom', dest: 'top' }, link: { origin: 'right', dest: 'left' } };
// The two ends of a relation, read from the note that stores it.
const sidesOf = (kind, s, t) => (kind === 'from'
  ? { origin: t.fromSide ?? DEFAULT.from.origin, dest: t.toSide ?? DEFAULT.from.dest }
  : { origin: s.linkSides?.[t.id] ?? DEFAULT.link.origin, dest: s.linkToSides?.[t.id] ?? DEFAULT.link.dest });
// The notes the board draws, from the diagram (entities, relations, the page's positions and sides) and the note
// pages (body, page url, sessions, tags). Parent arrows keep their sides on the child (fromSide, toSide), links on the
// source note (linkSides, linkToSides), as Note, NoteAside and the edge menu read them.
// Search over a WIP note: its board entity (title, linear, props) and its page (body, tags). Shared by every board.
export const noteMatches = (id, e, page, q) => [id, JSON.stringify(e ?? ''), page?.body ?? '', (page?.tags ?? []).join(' ')]
  .join(' ').toLowerCase().includes(q);

const notesOf = (raw, pageId, pages) => {
  const page = raw.pages?.find((p) => p.id === pageId) ?? {};
  const notes = Object.entries(raw.entities ?? {}).map(([id, e]) => ({
    id, ...(typeof e === 'string' ? { title: e } : e), ...(page.positions?.[id] ?? { x: 0, y: 0 }),
    tags: ['wip'], ...pages[id],
  }));
  const byId = new Map(notes.map((n) => [n.id, n]));
  for (const [a, b, label] of raw.relations ?? []) {
    const s = byId.get(a);
    const t = byId.get(b);
    if (!s || !t) continue;
    const side = page.sides?.[`${a}~${b}`];
    if (label === FROM) Object.assign(t, { from: a, fromSide: side?.from, toSide: side?.to });
    else Object.assign(s, {
      links: [...(s.links ?? []), b],
      linkSides: side?.from ? { ...s.linkSides, [b]: side.from } : s.linkSides,
      linkToSides: side?.to ? { ...s.linkToSides, [b]: side.to } : s.linkToSides,
    });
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
const labelsOf = (note) => (note.tags ?? []).filter((t) => t !== 'wip');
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
function Status({ linear, state, link = false }) {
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

function Note({ id, data }) {
  // While a link is dragged from another note, this note turns into a drop zone (React Flow "easy connect").
  const dragging = useConnection((c) => c.inProgress && c.fromNode.id !== id);
  // Click-to-link (data.linkTarget) gets the same outline as a dragged link.
  const droppable = dragging || data.linkTarget;
  // Handles come and go (the drop zone while a link is dragged): React Flow must re-read them on each toggle,
  // or arrows lose their ends. The title is edited in NoteAside only; a click here just selects the note.
  const updateNodeInternals = useUpdateNodeInternals();
  // Toggles only: on mount React Flow measures the node itself, and an early call would make the initial fitView
  // frame unmeasured nodes (zoomed in on nothing).
  const toggles = useRef(dragging);
  useEffect(() => {
    if (toggles.current === dragging) return;
    toggles.current = dragging;
    updateNodeInternals(id);
  }, [dragging, id, updateNodeInternals]);
  return (
    <div className={['note', droppable && 'droppable', data.linkSource && 'linking', data.match && 'match', data.faded && 'faded'].filter(Boolean).join(' ')} style={data.state && { borderTopColor: data.state.color }}>
      <Stickies labels={labelsOf(data)} />
      {SIDES.map((side) => <Handle key={`t-${side}`} id={`t-${side}`} type="target" position={POSITION[side]} className="note-side" isConnectable={false} />)}
      {SIDES.map((side) => <Handle key={side} id={`s-${side}`} type="source" position={POSITION[side]} className="note-side" isConnectable={false} />)}
      {dragging && <Handle id="drop" type="target" position={Position.Left} className="note-drop" isConnectableStart={false} />}
      <div className="note-title">
        <span className="note-title-text">{data.title}</span>
        {data.sessions?.length > 0 && <span className="note-sessions" title="Agent sessions">🤖 {data.sessions.length}</span>}
        {data.page && <span className="note-page" title="Has a WIP page (link in the aside)">📄</span>}
        <button className="nodrag" title="Delete note" onClick={() => confirm(`Delete "${data.title}"?`) && data.onDelete()}>✕</button>
      </div>
      {data.linear && <Status linear={data.linear} state={data.state} />}
      {data.props?.length > 0 && (
        <table className="card-cols card-props">
          <tbody>
            {data.props.map(([k, v], i) => <tr key={i} title={`${k}: ${v}`}><td>{k}</td><td>{v}</td></tr>)}
          </tbody>
        </table>
      )}
      <button className="note-add nodrag" title="Add related note" onClick={data.onAddRelated}>+</button>
      <Handle id="link" type="source" position={Position.Right} className="note-link" isConnectableEnd={false}
        title="Click, then click another note to link them (or drag onto it)"
        onClick={(e) => {
          e.stopPropagation();
          data.onStartLink();
        }}>→</Handle>
    </div>
  );
}
// Areas: page.areas { id: { title, x, y, width, height } } (not page.groups: diagram pages lay those out, main.jsx), drawn behind the notes as React Flow parent nodes.
// Membership is geometric: a note whose top-left corner lies inside an area is its child (parentId) and moves with
// it, so dropping a note in or out of an area is only a move. board.json keeps every note's absolute position.
// ponytail: no nesting, first area wins on overlap.
const pageIn = (raw, pageId) => raw.pages?.find((p) => p.id === pageId) ?? {};
const inside = (a, p) => p.x >= a.x && p.x < a.x + a.width && p.y >= a.y && p.y < a.y + a.height;
const areaAt = (areas, p) => (p ? Object.keys(areas).find((id) => inside(areas[id], p)) : undefined);
const setArea = (raw, pageId, id, patch) => {
  const next = structuredClone(raw);
  const page = pageIn(next, pageId);
  page.areas = { ...page.areas, [id]: { ...page.areas?.[id], ...patch } };
  return next;
};
// An area moved to pos takes its member notes along (same delta).
const moveArea = (raw, pageId, id, pos) => {
  const { areas, positions = {} } = pageIn(raw, pageId);
  const a = areas[id];
  const dx = Math.round(pos.x) - a.x;
  const dy = Math.round(pos.y) - a.y;
  const members = Object.entries(positions).filter(([nid, p]) => areaAt(areas, p) === id);
  return ops.move(setArea(raw, pageId, id, { x: a.x + dx, y: a.y + dy }), pageId, members.map(([nid, p]) => ({ id: nid, x: p.x + dx, y: p.y + dy })));
};
// Deleting an area keeps its notes where they are (their positions are absolute).
const removeArea = (raw, pageId, id) => {
  const next = structuredClone(raw);
  delete pageIn(next, pageId).areas[id];
  return next;
};
const AREA_W = 2 * NOTE_W + 80;
const AREA_H = 320;

function Area({ data }) {
  return (
    <div className="area">
      <div className="area-title" title="Drag to move · double-click to rename" onDoubleClick={data.onRename}>
        {data.title}
        <button type="button" className="area-remove nodrag" title="Remove the area (its notes stay)" onClick={data.onDelete}>✕</button>
      </div>
      <NodeResizeControl position="bottom-right" minWidth={NOTE_W + 40} minHeight={120} className="area-resize"
        onResizeEnd={(_, p) => data.onResized(p)}>◢</NodeResizeControl>
    </div>
  );
}
const nodeTypes = { note: Note, area: Area };

// The selected note lives in the route (#/doc/page/<note id>) like any entity, so App passes it in and
// renders NoteAside for it; onNotes hands App the notes that aside reads.
const stateOf = (note, issues) => note.linear && (issues?.find((i) => i.identifier === note.linear.id)?.state ?? note.linear.state);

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


// issues: the sidebar's Linear cycle issues. apiRef: App's handle on addIssue (sidebar +) and saveBody (aside editor).
// file, pageId: the diagram and its board page.
export function Board({ file, pageId, isRef, colorOf, onRef, selected, onSelect, onNotes, issues, apiRef, query = '' }) {
  // raw: the diagram file as saved; pages: note id → its page data (body, page, sessions, tags).
  const [raw, setRaw] = useState(null);
  const dark = useDark();
  const [pages, setPages] = useState({});
  const notes = useMemo(() => raw && notesOf(raw, pageId, pages), [raw, pageId, pages]);
  const q = query.trim().toLowerCase();
  const [error, setError] = useState(null);
  // Node sizes React Flow measured (id → { width, height }), handed back as node.measured. Without them every
  // rebuilt node (e.g. after the focus reload) is hidden until re-measured, and a background Firefox tab misses
  // that re-measure: all notes stayed invisible. Kept apart from notes, so board.json never stores them.
  const [sizes, setSizes] = useState({});
  // Click-to-link: the note whose → was clicked; the next note clicked becomes the link target.
  const [linkFrom, setLinkFrom] = useState(null);
  useEffect(() => {
    if (!linkFrom) return;
    const esc = (e) => e.key === 'Escape' && setLinkFrom(null);
    addEventListener('keydown', esc);
    return () => removeEventListener('keydown', esc);
  }, [linkFrom]);
  // Relation menu, opened by clicking an arrow: { kind: 'from' | 'link', source, target, x, y } (screen coords).
  const [menu, setMenu] = useState(null);
  useEffect(() => {
    if (!menu) return;
    const esc = (e) => e.key === 'Escape' && setMenu(null);
    const away = (e) => !e.target.closest('.edge-menu') && setMenu(null);
    // Capture phase: React Flow's pan/zoom stops pointerdown on the pane from bubbling.
    addEventListener('keydown', esc);
    addEventListener('pointerdown', away, true);
    return () => {
      removeEventListener('keydown', esc);
      removeEventListener('pointerdown', away, true);
    };
  }, [menu]);
  const { getNode, setCenter, getZoom, screenToFlowPosition } = useReactFlow();
  // The note being dragged keeps the area it started in until the drop: React Flow reports its position relative
  // to that parent, and reparenting mid-drag would make it jump. { id, area }.
  const [held, setHeld] = useState(null);

  // Reloaded on focus too: board.json or a note page may have changed in another tab, an editor or by an agent.
  const loadPages = () => fetch(`${BRIDGE}/pages`)
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`bridge answered ${r.status}`))))
    .then((b) => setPages(b.pages));
  const load = () => Promise.all([loadSdd(file).then(setRaw), loadPages()])
    .catch((e) => setError(`${e.message}. The WIP board needs the local bridge: npm run dev.`));
  useEffect(() => {
    load();
    addEventListener('focus', load);
    return () => removeEventListener('focus', load);
  }, [file]);
  useEffect(() => {
    if (notes) onNotes(notes);
  }, [notes, onNotes]);

  // ponytail: last write wins (saveSdd); two tabs editing at the same moment still overwrite each other.
  const commit = (next) => {
    setRaw(next);
    saveSdd(file, next).then(() => setError(null)).catch((e) => setError(e.message));
  };
  // A rename goes to board.json and, when the note has a page, to that page's title.
  const rename = (id, title) => {
    commit(ops.field(raw, id, 'title', title));
    fetch(`${BRIDGE}/title`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, title }) })
      .catch((e) => setError(e.message));
  };
  // A related note (from: parent id) goes under its parent, right of the siblings already there.
  const add = (from) => {
    const id = crypto.randomUUID();
    const parent = notes.find((n) => n.id === from);
    const pos = parent
      ? { x: parent.x + notes.filter((n) => n.from === from).length * (NOTE_W + 40), y: parent.y + (getNode(from)?.measured?.height ?? 120) + 60 }
      : { x: notes.length ? Math.max(...notes.map((n) => n.x)) + NOTE_W + 40 : 0, y: 0 };
    onSelect(id);
    const next = ops.put(raw, pageId, id, { title: 'New note' }, pos);
    commit(parent ? ops.link(next, [from, id, FROM]) : next);
  };
  // A Linear issue gets one note: adding it again selects the existing one and centers the board on it.
  const addIssue = (issue) => {
    const existing = notes.find((n) => n.linear?.id === issue.identifier);
    if (existing) {
      const h = getNode(existing.id)?.measured?.height ?? 120;
      setCenter(existing.x + NOTE_W / 2, existing.y + h / 2, { zoom: getZoom(), duration: 400 });
      return onSelect(existing.id);
    }
    const id = crypto.randomUUID();
    const x = notes.length ? Math.max(...notes.map((n) => n.x)) + NOTE_W + 40 : 0;
    const linear = { id: issue.identifier, url: issue.url, state: { name: issue.state.name, color: issue.state.color } };
    onSelect(id);
    commit(ops.put(raw, pageId, id, { title: issue.title, linear }, { x, y: 0 }));
    setCenter(x + NOTE_W / 2, 100, { zoom: getZoom(), duration: 400 });
  };
  // "+ Area": an empty area at the centre of the view; notes already under it join it (membership is geometric).
  const addArea = () => {
    const title = prompt('Area title:', 'New area')?.trim();
    if (!title) return;
    const r = document.querySelector('.canvas .react-flow').getBoundingClientRect();
    const c = screenToFlowPosition({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
    const x = Math.round(c.x - AREA_W / 2);
    const y = Math.round(c.y - AREA_H / 2);
    commit(setArea(raw, pageId, crypto.randomUUID(), { title, x, y, width: AREA_W, height: AREA_H }));
  };
  // "+ Import": any Linear issue, by code or URL (…/issue/C-13262/…). Not in the sidebar's cycle list unless assigned to the viewer.
  const importIssue = () => {
    const code = prompt('Linear ticket (code or URL):')?.match(/[A-Za-z]+-\d+/)?.[0];
    if (!code) return;
    fetch(`http://127.0.0.1:5182/linear/issue?id=${encodeURIComponent(code.toUpperCase())}`)
      .then(async (r) => (r.ok ? r.json() : Promise.reject(new Error(`${code}: ${await r.text()}`))))
      .then(addIssue)
      .catch((e) => setError(e.message));
  };
  // The body goes to the note's docs/_WIP/board page; Hugo then rebuilds and livereloads this page.
  // Labels go to the page's tags front matter (created if needed); Hugo then rebuilds and livereloads this page.
  const saveTags = (id, tags) => fetch(`${BRIDGE}/tags`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, tags }),
  })
    .then((r) => (r.ok ? r.json() : r.text().then((t) => Promise.reject(new Error(t || (r.status === 404
      ? 'The bridge predates labels: restart npm run dev.' : `save failed: ${r.status}`))))))
    .then(({ tags: saved }) => setPages((p) => ({ ...p, [id]: { ...p[id], tags: saved } })));
  const saveBody = (id, body) => fetch(`${BRIDGE}/body`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, body }),
  })
    // An empty 404 is a bridge older than this route: it needs a restart of npm run dev.
    .then((r) => (r.ok ? r.json() : r.text().then((t) => Promise.reject(new Error(t || (r.status === 404
      ? 'The bridge predates note pages: restart npm run dev.' : `save failed: ${r.status}`))))))
    .then(({ page }) => setPages((p) => ({ ...p, [id]: { ...p[id], body, page } })));
  useEffect(() => {
    if (apiRef) apiRef.current = notes ? { addIssue, saveBody, saveTags, rename, reload: load,
      saveProps: (id, props) => commit(ops.field(raw, id, 'props', props)) } : null;
  });
  // Out of the diagram: its entity, relations, position and sides (ops.remove). Its page stays.
  const remove = (id) => commit(ops.remove(raw, id));
  // links: free associations between notes, besides the from (parent) hierarchy.
  const link = ({ source, target }) => {
    const s = notes.find((n) => n.id === source);
    if (source === target || s.links?.includes(target)) return;
    commit(ops.link(raw, [source, target]));
  };
  // The relation behind an arrow: its sides, how to move either end to the next side (page.sides["A~B"]), how to delete it.
  const relation = ({ kind, source, target }) => {
    const s = notes.find((n) => n.id === source);
    const t = notes.find((n) => n.id === target);
    if (!s || !t) return null;
    const sides = sidesOf(kind, s, t);
    return {
      s, t, sides,
      rotate: (end) => commit(ops.side(raw, pageId, `${source}~${target}`, end === 'origin' ? 'from' : 'to',
        nextSide(end === 'origin' ? sides.origin : sides.dest))),
      remove: () => commit(ops.unlink(raw, kind === 'from' ? [source, target, FROM] : [source, target])),
    };
  };
  const rel = menu && relation(menu);

  if (!notes) return <div className="board-msg">{error ?? 'Loading…'}</div>;
  const areas = pageIn(raw, pageId).areas ?? {};
  const parentOf = (r, id) => (held?.id === id ? held.area : areaAt(pageIn(r, pageId).areas ?? {}, pageIn(r, pageId).positions?.[id]));
  // React Flow gives a child's position relative to its area; board.json stores it absolute.
  const absolute = (r, id, pos) => {
    const a = pageIn(r, pageId).areas?.[parentOf(r, id)];
    return a ? { id, x: pos.x + a.x, y: pos.y + a.y } : { id, ...pos };
  };
  // Parents first: React Flow needs an area before its children.
  const nodes = [...Object.entries(areas).map(([id, a]) => ({
    id,
    type: 'area',
    position: { x: a.x, y: a.y },
    width: a.width,
    height: a.height,
    dragHandle: '.area-title',
    selectable: false,
    data: {
      title: a.title,
      onResized: (p) => commit(setArea(raw, pageId, id, { width: Math.round(p.width), height: Math.round(p.height) })),
      onRename: () => {
        const title = prompt('Area title:', a.title)?.trim();
        if (title) commit(setArea(raw, pageId, id, { title }));
      },
      onDelete: () => confirm(`Remove the area "${a.title}"? Its notes stay on the board.`) && commit(removeArea(raw, pageId, id)),
    },
  })), ...notes.map((n) => {
    const parent = areas[parentOf(raw, n.id)] && parentOf(raw, n.id);
    return {
    id: n.id,
    type: 'note',
    position: parent ? { x: n.x - areas[parent].x, y: n.y - areas[parent].y } : { x: n.x, y: n.y },
    ...(parent && { parentId: parent }),
    dragHandle: '.note-title',
    style: { width: NOTE_W },
    ...(sizes[n.id] && { measured: sizes[n.id] }),
    selected: n.id === selected,
    data: {
      ...n, isRef, colorOf, onRef, state: stateOf(n, issues),
      onDelete: () => remove(n.id), onAddRelated: () => add(n.id),
      onStartLink: () => setLinkFrom(linkFrom === n.id ? null : n.id),
      linkSource: linkFrom === n.id, linkTarget: !!linkFrom && linkFrom !== n.id,
      ...(q && (noteMatches(n.id, raw.entities[n.id], pages[n.id], q) ? { match: true } : { faded: true })),
    },
  };
  })];
  const lit = (a, b) => selected && (a === selected || b === selected);
  const ids = new Set(notes.map((n) => n.id));
  const edges = [
    ...notes.filter((n) => n.from).map((n) => ({
      id: `${n.from}>${n.id}`, source: n.from, target: n.id,
      sourceHandle: `s-${n.fromSide ?? DEFAULT.from.origin}`, targetHandle: `t-${n.toSide ?? DEFAULT.from.dest}`,
      data: { kind: 'from' }, type: 'smoothstep', markerEnd: { type: MarkerType.ArrowClosed },
      className: lit(n.id, n.from) ? 'rel lit' : 'rel',
    })),
    ...notes.flatMap((n) => (n.links ?? []).filter((t) => ids.has(t)).map((t) => ({
      id: `${n.id}~${t}`, source: n.id, target: t,
      sourceHandle: `s-${n.linkSides?.[t] ?? DEFAULT.link.origin}`, targetHandle: `t-${n.linkToSides?.[t] ?? DEFAULT.link.dest}`,
      data: { kind: 'link' }, type: 'smoothstep', markerEnd: { type: MarkerType.ArrowClosed },
      className: lit(n.id, t) ? 'rel link lit' : 'rel link',
    }))),
  ];

  return (
    <ReactFlow
      colorMode={dark ? 'dark' : 'light'}
      fitView
      nodes={nodes}
      edges={edges}
      nodeTypes={nodeTypes}
      onNodeDragStart={(_, node) => !areas[node.id] && setHeld({ id: node.id, area: node.parentId })}
      onNodeDragStop={(_, node) => {
        commit(areas[node.id] ? moveArea(raw, pageId, node.id, node.position) : ops.move(raw, pageId, [absolute(raw, node.id, node.position)]));
        setHeld(null);
      }}
      onNodesChange={(changes) => {
        const measured = changes.filter((c) => c.type === 'dimensions' && c.dimensions);
        if (measured.length) setSizes((m) => Object.assign({ ...m }, ...measured.map((c) => ({ [c.id]: c.dimensions }))));
        // An area being resized (bottom-right handle): on screen only; onResizeEnd saves.
        const resized = measured.filter((c) => c.setAttributes && areas[c.id]);
        if (resized.length) setRaw((r) => resized.reduce((acc, c) => setArea(acc, pageId, c.id, c.dimensions), r));
        // While dragging: moved on screen only; the drop saves.
        const moves = changes.filter((c) => c.type === 'position' && c.position);
        if (moves.length) setRaw((r) => moves.reduce((acc, c) => (areas[c.id] ? moveArea(acc, pageId, c.id, c.position)
          : ops.move(acc, pageId, [absolute(acc, c.id, c.position)])), r));
      }}
      onNodeClick={(_, n) => {
        if (areas[n.id]) return;
        if (!linkFrom) return onSelect(n.id);
        link({ source: linkFrom, target: n.id });
        setLinkFrom(null);
      }}
      onPaneClick={() => (linkFrom ? setLinkFrom(null) : onSelect(null))}
      connectOnClick={false}
      zoomOnDoubleClick={false}
      onConnect={link}
      connectionLineStyle={{ strokeDasharray: '6 4', strokeWidth: 2 }}
      onEdgeClick={(ev, e) => e.data?.kind && setMenu({ kind: e.data.kind, source: e.source, target: e.target, x: ev.clientX, y: ev.clientY })}
      minZoom={0.1}
    >
      <Background gap={20} />
      <Controls />
      <Panel position="top-left">
        <button className="focus-toggle" onClick={() => add()}>+ Note</button>
        <button className="focus-toggle" onClick={importIssue}>+ Import</button>
        <button className="focus-toggle" onClick={addArea} title="A box at the centre of the view; notes inside it move with it">▭ + Area</button>
        {linkFrom && <span className="board-hint">Click a note to link it · Esc to cancel</span>}
        {error && <span className="board-error">{error}</span>}
      </Panel>
      {rel && (
        <div className="edge-menu" role="menu" style={{ left: menu.x, top: menu.y }}>
          <div className="edge-menu-head">
            <span className="muted">{menu.kind === 'from' ? 'Parent' : 'Link'}</span>
            <strong>{rel.s.title}</strong> → <strong>{rel.t.title}</strong>
          </div>
          {/* Stays open: click again to keep rotating. */}
          <button onClick={() => rel.rotate('origin')}>↻ Rotate origin <span className="muted">{rel.sides.origin} → {nextSide(rel.sides.origin)}</span></button>
          <button onClick={() => rel.rotate('dest')}>↻ Rotate destination <span className="muted">{rel.sides.dest} → {nextSide(rel.sides.dest)}</span></button>
          <button className="danger" onClick={() => {
            rel.remove();
            setMenu(null);
          }}>🗑 Delete relation</button>
        </div>
      )}
    </ReactFlow>
  );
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

// boards: the other WIP boards ({ file, title }); onMove(file) moves the note there.
export function NoteAside({ note, notes, issues, isRef, colorOf, onRef, onSelect, onSaveBody, onSaveTags, onRename, onReload, onSaveProps, boards = [], onMove, wide }) {
  const [draft, setDraft] = useState(null);
  // Title: click to rename; Enter or blur saves, Esc cancels. Saved like a rename on the node (board.json + page).
  const [title, setTitle] = useState(null);
  const rename = () => {
    if (title === null) return;
    const next = title.trim() || 'Untitled';
    if (next !== note.title) onRename(note.id, next);
    setTitle(null);
  };
  const [saving, setSaving] = useState(null);
  // "+ property" in the label row: each click adds an empty property row (KeyValues addSignal).
  const [addProp, setAddProp] = useState(0);
  const [tab, setTab] = useState('sessions');
  // Another note selected: drop the unsaved draft of the previous one.
  useEffect(() => {
    setDraft(null);
    setSaving(null);
    setTitle(null);
    setAddProp(0);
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
      {onSaveProps && <div className="sdd-editor"><KeyValues key={note.id} pairs={note.props ?? []} addSignal={addProp} onChange={(next) => onSaveProps(note.id, next)} /></div>}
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
          {saving && draft === null && <span className="board-error"> {saving}</span>}
        </p>
      )}
    </>
  );
  const main = (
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
          {note.body ? <Body text={note.body} isRef={isRef} colorOf={colorOf} onRef={onRef} /> : <p className="muted">Empty note.</p>}
          <div className="note-editor-bar">
            <button className="focus-toggle" onClick={() => setDraft(note.body ?? '')}>✎ Edit</button>
            {note.page && <a href={note.page}>📄 WIP page</a>}
          </div>
        </>
      )}
    </>
  );
  const sessions = <Sessions note={note} onChanged={onReload} />;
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

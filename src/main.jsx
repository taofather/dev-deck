import { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ReactFlow, ReactFlowProvider, Background, Controls, MiniMap, Handle, Position, MarkerType, NodeResizeControl, useReactFlow, useNodesState, useConnection, useUpdateNodeInternals, Panel as FlowPanel } from '@xyflow/react';
import dagre from '@dagrejs/dagre';
import '@xyflow/react/dist/style.css';
import '../assets/custom/custom.css';
import './styles.css';

import { docs, replaceDiagram, diagramDoc } from './content/index.js';
import { ENVS, ID, NEST_LABEL, NEW_KINDS, OP_STATES, SIDES, isUml, loadDiagram, nextSide, ops, prefixOf, saveDiagram, statusesOf } from './diagram.js';

const POSITIONS = { right: Position.Right, bottom: Position.Bottom, left: Position.Left, top: Position.Top };
import { BRIDGE as WIP, FROM, KeyValues, Labels, NoteTitle, PageBody, Stickies, Status, labelsOf, moveNote, noteMatches, notesOf, stateOf, useDark } from './Note.jsx';
import { CycleIssues } from './Linear.jsx';
import { Sessions, keyOf, openEntry, rememberVisit, useTimeline } from './Sessions.jsx';
import { EntityDocs, ResumeModal } from './Resume.jsx';

// Colors follow AGENTS.md: blue frontend, red backend, purple database.
const DIMENSIONS = {
  frontend: { label: 'Frontend', color: '#2e5aa8', prefixes: ['FCOM', 'FDTO'] },
  backend: { label: 'Backend', color: '#c0392b', prefixes: ['BFUN', 'BENT', 'BPRO', 'BDTO', 'BAGG'] },
  database: { label: 'Database', color: '#7b3fa0', prefixes: ['DBT', 'DBP', 'DBQ', 'DBI', 'ELI'] },
  event: { label: 'Event', color: '#d4801c', prefixes: ['EVT'] },
  timeline: { label: 'Timeline', color: '#2f8f5b', prefixes: ['TL'] },
  infra: { label: 'Infrastructure', color: '#1f7f8c', prefixes: ['K8S', 'NATS', 'GCP'] },
  action: { label: 'Action point', color: '#b5179e', prefixes: ['AP'] },
  ops: { label: 'Script step', color: '#184c47', prefixes: ['OPS'] },
  prd: { label: 'Product requirement', color: '#a07800', prefixes: ['PRD'] },
  adr: { label: 'Architecture decision', color: '#6b4f3a', prefixes: ['ADR'] },
  plan: { label: 'Plan', color: '#3d6b8c', prefixes: ['PLAN'] },
  task: { label: 'Task', color: '#6d7a1f', prefixes: ['TASK'] },
  acc: { label: 'Acceptance criterion', color: '#0f7b6c', prefixes: ['ACC'] },
  cod: { label: 'Code change', color: '#0284c7', prefixes: ['COD'] },
  op: { label: 'Operation', color: '#7c3aed', prefixes: ['OP'] },
  verif: { label: 'Verification', color: '#b45309', prefixes: ['VERIF'] },
  query: { label: 'Query', color: '#475569', prefixes: ['QUERY'] },
  cmd: { label: 'Command', color: '#9f1239', prefixes: ['CMD'] },
  note: { label: 'Note', color: '#3f7d4e', prefixes: ['NOTE'] },
  step: { label: 'Decision step', color: '#56616e', prefixes: [] },
};

// A node's kind: its `kind` field (any string: "gcp.bucket", "terraform", "TASK"), else its id prefix (DBT-Orders → DBT).
const kindFieldOf = (id) => entityDocs(id).find((e) => e.kind)?.kind;
const kindOf = (id) => kindFieldOf(id) ?? id?.split('-')[0];
// Kinds registered in a doc's top-level `kinds`, { "gcp.bucket": { color, icon, label } }, become dimensions next to
// the built-in ones, keyed "kind:<name>" so they never clash. Shared by all docs, like entities; re-read on refresh.
const registerKinds = () => {
  for (const k of Object.keys(DIMENSIONS)) if (k.startsWith('kind:')) delete DIMENSIONS[k];
  for (const d of docs) for (const [name, s] of Object.entries(d.kinds ?? d.raw?.kinds ?? {}))
    DIMENSIONS[`kind:${name}`] = { label: s.label ?? name, color: s.color ?? DIMENSIONS.step.color, icon: s.icon, prefixes: [name] };
};
registerKinds();
const dimOf = (id) => {
  const kind = kindOf(id);
  return Object.keys(DIMENSIONS).find((d) => d.startsWith('kind:') && DIMENSIONS[d].prefixes.includes(kind))
    ?? Object.keys(DIMENSIONS).find((d) => DIMENSIONS[d].prefixes.includes(kind)) ?? 'step';
};
// A node with a `kind` field is a known entity even when its kind has no settings.
const isRef = (id) => dimOf(id) !== 'step' || !!kindFieldOf(id);
const colorOf = (id) => DIMENSIONS[dimOf(id)].color;
// Kinds whose value carries a command, shown as a code block and edited in the panel: QUERY reads, CMD changes.
const COMMAND_FIELDS = { query: { field: 'query', label: 'Query' }, cmd: { field: 'cmd', label: 'Command' } };

// Entities and relations are shared by all docs: the same id in two docs is the same thing.
const entityDocs = (entity) =>
  docs
    .filter((d) => d.entities[entity])
    .map((d) => ({ doc: d, ...(typeof d.entities[entity] === 'string' ? { text: d.entities[entity] } : d.entities[entity]) }));

const buildRelations = () => [...new Map(docs.flatMap((d) => d.relations).map((r) => [r.join('|'), r])).values()];
// Rebuilt when a _sdd.json doc is edited or reloaded (App.refresh).
let relations = buildRelations();

// Undo/redo: snapshots of the diagram JSON kept per file (see `history` in App).
const HISTORY_LIMIT = 100;
const NODE_W = 230;
const NODE_H = 66;
// Notes (entities with a title: WIP board notes, NOTE- nodes) are wider cards, as tall as their content.
const NOTE_W = 320;
// Cards with columns grow one row per column; must match .card-cols in styles.css.
const ROW_H = 17;
// UML entities (_sdd.json `type: "uml"`) list `properties`, drawn like `columns`.
const colsOf = (id) => entityDocs(id).map((e) => e.columns ?? e.properties).find(Boolean);
const umlOf = (id) => entityDocs(id).some((e) => e.type === 'uml');
const methodsOf = (id) => entityDocs(id).map((e) => e.methods).find(Boolean);
const iconOf = (id) => entityDocs(id).find((e) => e.icon)?.icon ?? DIMENSIONS[dimOf(id)].icon;
// Key-value properties of any node: an entity's `props`, [[key, value], …], drawn as rows inside its card.
const propsOf = (id) => entityDocs(id).map((e) => e.props).find((p) => p?.length);
// A note's title and Linear ticket (WIP board notes, NOTE- nodes).
const titleOf = (id) => entityDocs(id).find((e) => e.title !== undefined)?.title;
const linearOf = (id) => entityDocs(id).find((e) => e.linear)?.linear;
// Labels (post-its, like WIP board notes): an entity's `tags` in any doc, merged.
const tagsOf = (id) => [...new Set(entityDocs(id).flatMap((e) => e.tags ?? []))];
// Status LED from an entity's `status` property (TASK, ACC…; sdd-convert-skill.md), like `tags`. First match wins:
// a warning or block outranks done ("done ⚠" is yellow). Unknown words are grey; no status, no LED.
// COD's "dev" (merged, not released) is yellow; "released" is green.
const LEDS = [['red', /blocked|regressed|fail|❌/], ['yellow', /partial|review|progress|wip|doing|⚠|🟡|^dev$/],
  ['green', /done|met|ok|released|✅/], ['grey', /./]];
// An OP's status is a list of targets, [{ env, state }]: green when every target is done, yellow when some are,
// grey when none is. No target, no LED.
const statusOf = (id) => {
  const s = entityDocs(id).map((e) => e.status).find((x) => (Array.isArray(x) ? x.length : x));
  if (!s) return null;
  if (Array.isArray(s)) {
    const done = s.filter((t) => t.state === 'done').length;
    // A failed target (VERIF) wins: red.
    const led = s.some((t) => t.state === 'fail') ? 'red' : done === s.length ? 'green' : done ? 'yellow' : 'grey';
    return { text: s.map((t) => `${t.env} ${t.state}`).join(' · '), led, targets: s };
  }
  return { text: s, led: LEDS.find(([, re]) => re.test(s.toLowerCase()))[0] };
};
// Environment badge (eph, dev, staging, sandbox, prod) from an entity's `env` property.
const envOf = (id) => entityDocs(id).map((e) => e.env).find(Boolean);
// An icon is an emoji or a path/URL to an image (e.g. '/icons/gcp/cloud-sql.svg' under static/).
const Icon = ({ icon }) => (!icon ? null : /[./]/.test(icon) ? <img className="icon" src={icon} alt="" /> : <span className="icon">{icon}</span>);
// A UML box's methods are a second compartment of rows, under the properties; `props` rows go under the label.
const heightOf = (n) => (n.columns || n.methods ? 42 + ((n.columns?.length ?? 0) + (n.methods?.length ?? 0)) * ROW_H : NODE_H)
  + (n.props ? 6 + n.props.length * ROW_H : 0);

// Normalize all page styles to the same node/edge shape.
function pageGraph(page) {
  if (page.sequence) {
    const refs = new Set([...page.sequence.matchAll(/"([^"]+)"/g)].map((m) => m[1]).filter(isRef));
    return { nodes: [...refs].map((id) => ({ id, label: id, ref: id })), edges: [] };
  }
  if (page.entities) {
    const set = new Set(page.entities);
    return {
      nodes: page.entities.map((id) => ({ id, label: id, ref: id })),
      edges: relations.filter(([a, b]) => set.has(a) && set.has(b)),
    };
  }
  return { nodes: page.nodes, edges: page.edges };
}

// Superblocks (pages listing entities, unless page.superblocks === false): a node with NEST_LABEL relations to others
// is drawn as a bigger card holding them, child nodes (parentId) stacked under its header. No nesting in depth: a node
// holding others stays a superblock, not a child. The children move with it; dragged on their own they snap back, or
// leave it (Diagram's drop menu); their own positions are ignored.
const SB_PAD = 12;
const SB_GAP = 8;
const SB_W = NODE_W + 2 * SB_PAD;
const superblocksOn = (page) => !!page.entities && page.superblocks !== false;
// The sides an arrow's ends sit on (rel "A~B"): saved ones (page.sides, rotated in the relation panel), else the
// page's flow: right → left on LR pages and for board links, bottom → top otherwise (board parent arrows too).
const sidesOf = (page, rel, label) => {
  const across = page.direction === 'LR' || (page.board && label !== FROM);
  return { from: page.sides?.[rel]?.from ?? (across ? 'right' : 'bottom'), to: page.sides?.[rel]?.to ?? (across ? 'left' : 'top') };
};
const superblocksOf = (page, nodes) => {
  if (!superblocksOn(page)) return new Map();
  const byRef = new Map(nodes.map((n) => [n.ref, n]));
  const parentOf = new Map();
  for (const n of nodes) {
    const from = relations.find(([a, b, l]) => b === n.ref && l === NEST_LABEL && byRef.has(a) && a !== n.ref)?.[0];
    if (from) parentOf.set(n.id, byRef.get(from).id);
  }
  new Set(parentOf.values()).forEach((h) => parentOf.delete(h));
  return parentOf;
};

function layout(page) {
  const { edges: allEdges } = pageGraph(page);
  const cards = pageGraph(page).nodes.map((n) => ({ ...n, columns: colsOf(n.ref), uml: umlOf(n.ref), methods: methodsOf(n.ref), icon: n.icon ?? iconOf(n.ref), tags: tagsOf(n.ref), props: propsOf(n.ref), status: statusOf(n.ref), env: envOf(n.ref), title: titleOf(n.ref), linear: linearOf(n.ref) }));
  const widthOf = (n) => (n.title !== undefined ? NOTE_W : NODE_W);
  const parentOf = superblocksOf(page, cards);
  const childrenOf = new Map();
  parentOf.forEach((p, c) => childrenOf.set(p, [...(childrenOf.get(p) ?? []), cards.find((n) => n.id === c)]));
  // A superblock's height: its card, then its children stacked; the y of each child inside it.
  const sbHeight = new Map();
  const innerY = new Map();
  childrenOf.forEach((kids, p) => {
    let y = heightOf(cards.find((n) => n.id === p)) + SB_GAP;
    kids.forEach((k) => { innerY.set(k.id, y); y += heightOf(k) + SB_GAP; });
    sbHeight.set(p, y + SB_PAD - SB_GAP);
  });
  const nodes = cards.filter((n) => !parentOf.has(n.id));
  const children = cards.filter((n) => parentOf.has(n.id));
  const outer = (id) => parentOf.get(id) ?? id;
  // The nesting relation is the nesting itself: not drawn. Other edges of a child start or end inside its superblock.
  const edges = allEdges.filter(([a, b]) => parentOf.get(b) !== a);
  // Optional page.groups: [{ id, label, color, icon, ref?, members: [nodeId | groupId] }], drawn as containers.
  // A group with a ref opens that entity's panel when its label is clicked.
  // A group listed in another group's members nests inside it. Groups without any page node are dropped.
  const ids = new Set(nodes.map((n) => n.id));
  const all = page.groups ?? [];
  const alive = (gr) => gr.members.some((m) => ids.has(m) || all.some((c) => c.id === m && alive(c)));
  const groups = all.filter(alive);
  const g = new dagre.graphlib.Graph({ multigraph: true, compound: groups.length > 0 })
    .setGraph({ rankdir: page.direction ?? 'TB', nodesep: 30, ranksep: 60 });
  g.setDefaultEdgeLabel(() => ({}));
  nodes.forEach((n) => g.setNode(n.id, { width: sbHeight.has(n.id) ? SB_W : widthOf(n), height: sbHeight.get(n.id) ?? heightOf(n) }));
  groups.forEach((gr) => g.setNode(gr.id, {}));
  groups.forEach((gr) => gr.members.filter((m) => g.hasNode(m)).forEach((m) => g.setParent(m, gr.id)));
  edges.forEach(([a, b], i) => outer(a) !== outer(b) && g.setEdge(outer(a), outer(b), {}, `e${i}`));
  dagre.layout(g);
  const horizontal = page.direction === 'LR';
  const topLeft = (id) => {
    const p = g.node(id);
    return { x: p.x - p.width / 2, y: p.y - p.height / 2 };
  };
  // React Flow wants parents before children and child positions relative to the parent.
  const depth = (id) => (g.parent(id) ? depth(g.parent(id)) + 1 : 0);
  const placed = (id) => {
    const parentId = g.parent(id);
    // A position saved by dragging (editable _sdd.json pages) wins over the computed layout.
    if (!parentId && page.positions?.[id]) return { position: page.positions[id] };
    const own = topLeft(id);
    const origin = parentId ? topLeft(parentId) : { x: 0, y: 0 };
    return { ...(parentId && { parentId, extent: 'parent' }), position: { x: own.x - origin.x, y: own.y - origin.y } };
  };
  const groupNodes = [...groups].sort((a, b) => depth(a.id) - depth(b.id)).map((gr) => {
    const p = g.node(gr.id);
    return {
      id: gr.id, type: 'lane', width: p.width, height: p.height, selectable: false, zIndex: depth(gr.id) - 10, ...placed(gr.id),
      data: { label: gr.label ?? gr.id, color: gr.color, icon: gr.icon, ref: gr.ref },
    };
  });
  const refOf = Object.fromEntries(cards.map((n) => [n.id, n.ref]));
  const relOf = (a, b) => (refOf[a] && refOf[b] ? `${refOf[a]}~${refOf[b]}` : null);
  return {
    // Parents before children, as React Flow wants.
    nodes: [...groupNodes, ...nodes.map((n) => {
      const sb = sbHeight.has(n.id);
      return {
        id: n.id,
        type: 'card',
        width: sb ? SB_W : widthOf(n),
        // A note grows with its title and properties: React Flow measures it.
        ...((sb || n.title === undefined) && { height: sbHeight.get(n.id) ?? heightOf(n) }),
        ...placed(n.id),
        data: { ...n, dim: dimOf(n.ref), horizontal, ...(sb && { superblock: true }) },
      };
    }), ...children.map((n) => ({
      id: n.id,
      type: 'card',
      width: NODE_W,
      height: heightOf(n),
      parentId: parentOf.get(n.id),
      position: { x: SB_PAD, y: innerY.get(n.id) },
      data: { ...n, dim: dimOf(n.ref), horizontal, inner: true },
    }))],
    // page.edgeType: 'step' (square), 'smoothstep' (rounded corners), 'straight' or 'default' (bezier); boards round.
    // An edge between two refs is a relation: clicking it opens #/doc/page/<from>~<to>.
    // Its ends sit on Card's side handles (sidesOf); a board's parent arrow (FROM) shows no label.
    edges: edges.map(([a, b, label, dashed], i) => {
      const rel = relOf(a, b);
      const sides = rel && sidesOf(page, rel, label);
      return {
      id: `e${i}`,
      data: { rel },
      ...(sides && { sourceHandle: `s-${sides.from}`, targetHandle: `t-${sides.to}` }),
      type: page.edgeType ?? (page.board ? 'smoothstep' : 'step'),
      source: a,
      target: b,
      label: label === FROM ? undefined : label,
      animated: !!dashed,
      markerEnd: { type: MarkerType.ArrowClosed },
      labelStyle: { fontFamily: 'ui-monospace, monospace', fontSize: 10 },
    };
    }),
  };
}

// A page's edges as [fromRef, toRef, label], skipping edges with an end that has no ref.
const refEdges = (page) => {
  const { nodes, edges } = pageGraph(page);
  const refOf = Object.fromEntries(nodes.map((n) => [n.id, n.ref]));
  return edges.map(([a, b, label]) => [refOf[a], refOf[b], label]).filter(([a, b]) => a && b);
};

// Every page, in any doc, where an entity appears directly or as a flow node's ref.
const appearances = (entity) =>
  docs.flatMap((doc) => doc.pages
    .filter((p) => pageGraph(p).nodes.some((n) => n.ref === entity) || p.groups?.some((g) => g.ref === entity))
    .map((page) => ({ doc, page })));

function Card({ id, data, selected }) {
  const { color } = DIMENSIONS[data.dim];
  // Editable pages link like the WIP board: drag the → handle onto any part of another card (the whole card is a
  // drop zone while a link is dragged), or click → and then the other card. Handles that come and go must be
  // re-measured, or edges lose their ends.
  const dragging = useConnection((c) => c.inProgress && c.fromNode.id !== id);
  const updateNodeInternals = useUpdateNodeInternals();
  // Toggles only: on mount React Flow measures the node itself, and an early call makes the first fitView frame
  // unmeasured nodes (notes have no fixed height: zoomed in on one).
  const toggles = useRef(dragging);
  useEffect(() => {
    if (toggles.current === dragging) return;
    toggles.current = dragging;
    if (data.editable) updateNodeInternals(id);
  }, [dragging, data.editable, id, updateNodeInternals]);
  const linking = [(dragging || data.linkTarget) && 'droppable', data.linkSource && 'linking'];
  const sides = (cls) => [
    ...SIDES.map((s) => <Handle key={`s-${s}`} id={`s-${s}`} type="source" position={POSITIONS[s]} className={cls} isConnectable={false} />),
    ...SIDES.map((s) => <Handle key={`t-${s}`} id={`t-${s}`} type="target" position={POSITIONS[s]} className={cls} isConnectable={false} />),
  ];
  const link = (cls) => data.editable && (
    <Handle id="link" type="source" position={Position.Right} className={cls} isConnectableEnd={false}
      title="Drag onto another node, or click and then click it"
      onClick={(e) => {
        e.stopPropagation();
        data.onStartLink();
      }}>→</Handle>
  );
  // A note (an entity with a title): title bar, Linear status, properties; + adds a child note, ✕ deletes it.
  if (data.title !== undefined) {
    return (
      <div className={['note', data.match && 'match', data.faded && 'faded', ...linking].filter(Boolean).join(' ')}
        style={data.state && { borderTopColor: data.state.color }}>
        <Stickies labels={data.tags ?? []} />
        {sides('note-side')}
        {data.editable && dragging && <Handle id="drop" type="target" position={Position.Left} className="note-drop" isConnectableStart={false} />}
        <div className="note-title">
          <span className="note-title-text">{data.title}</span>
          {data.sessions?.length > 0 && <span className="note-sessions" title="Agent sessions">🤖 {data.sessions.length}</span>}
          {data.page && <span className="note-page" title="Has a page (link in the aside)">📄</span>}
          {data.editable && <button className="nodrag" title="Delete note" onClick={() => confirm(`Delete "${data.title}"?`) && data.onDelete()}>✕</button>}
        </div>
        {data.linear && <Status linear={data.linear} state={data.state} />}
        {data.props?.length > 0 && (
          <table className="card-cols card-props">
            <tbody>
              {data.props.map(([k, v], i) => <tr key={i} title={`${k}: ${v}`}><td>{k}</td><td>{v}</td></tr>)}
            </tbody>
          </table>
        )}
        {data.editable && <button className="note-add nodrag" title="Add related note" onClick={data.onAddChild}>+</button>}
        {link('note-link')}
      </div>
    );
  }
  const cls = ['card', data.kind, data.uml && 'uml', data.superblock && 'superblock', data.inner && 'inner', data.focused && 'focused', data.faded && 'faded', data.match && 'match', selected && 'selected',
    ...linking];
  return (
    <div className={cls.filter(Boolean).join(' ')} style={data.uml ? { borderColor: color } : { borderLeftColor: color }}>
      <Stickies labels={data.tags ?? []} />
      <Handle type="target" position={data.horizontal ? Position.Left : Position.Top} />
      {data.editable && dragging && <Handle id="drop" type="target" position={Position.Left} className="card-drop" isConnectableStart={false} />}
      <div className="card-label">
        {data.status && <span className={`led ${data.status.led}`} title={data.status.text} aria-label={`Status: ${data.status.text}`} />}
        <Icon icon={data.icon} />{data.label}
        {data.env && <span className={`env-badge ${data.env}`} title={`Environment: ${data.env}`}>{data.env}</span>}
        {/* A code change lives in a repo, not an environment: its badge is where it got (wip, review, dev, released). */}
        {kindOf(data.ref) === 'COD' && data.status && <span className="env-badge" title="Code change status">{data.status.text}</span>}
      </div>
      {data.status?.targets && (
        <div className="card-envs">
          {data.status.targets.map((t) => <span key={t.env} className={`env-chip ${t.state}`} title={`${t.env}: ${t.state}`}>{t.env}</span>)}
        </div>
      )}
      {data.ref && data.ref !== data.label && <div className="card-ref" style={{ color }}>{data.ref}</div>}
      {data.sub && <div className="card-sub">{data.sub}</div>}
      {data.props && (
        <table className="card-cols card-props">
          <tbody>
            {data.props.map(([k, v], i) => (
              <tr key={i} title={`${k}: ${v}`}><td>{k}</td><td>{v}</td></tr>
            ))}
          </tbody>
        </table>
      )}
      {data.columns && (
        <table className="card-cols">
          <tbody>
            {data.columns.map(([name, type]) => (
              <tr key={name}><td>{name}</td><td>{type}</td></tr>
            ))}
          </tbody>
        </table>
      )}
      {data.methods && (
        <table className="card-cols methods">
          <tbody>
            {data.methods.map(([name, type]) => (
              <tr key={name}><td>{name}</td><td>{type}</td></tr>
            ))}
          </tbody>
        </table>
      )}
      <Handle type="source" position={data.horizontal ? Position.Right : Position.Bottom} />
      {/* Hidden ends for relation arrows (sidesOf); after the defaults, which edges without a handle id take. */}
      {sides('side-handle')}
      {link('card-link')}
    </div>
  );
}
const Lane = ({ data }) => (
  <div className={data.focused ? 'lane focused' : 'lane'} style={data.color && { '--lane': data.color }}>
    <div className={data.ref ? 'lane-label ref' : 'lane-label'} title={data.ref}><Icon icon={data.icon} />{data.label}</div>
  </div>
);
// Areas: page.areas { id: { title, x, y, width, height } }, boxes drawn behind the cards. Membership is geometric:
// the cards whose top-left corner lies inside move with the area (Diagram), so dropping a card in or out is a move.
// ponytail: no nesting, the first area wins on overlap.
const AREA_W = 2 * NOTE_W + 80;
const AREA_H = 320;
const inside = (a, p) => p.x >= a.x && p.x < a.x + a.width && p.y >= a.y && p.y < a.y + a.height;
function Area({ data }) {
  return (
    <div className="area">
      <div className="area-title" title="Drag to move · double-click to rename" onDoubleClick={data.onRename}>
        {data.title}
        {data.editable && <button type="button" className="area-remove nodrag" title="Remove the area (its cards stay)" onClick={data.onDelete}>✕</button>}
      </div>
      {data.editable && (
        <NodeResizeControl position="bottom-right" minWidth={NODE_W + 40} minHeight={120} className="area-resize"
          onResizeEnd={(_, p) => data.onResized(p)}>◢</NodeResizeControl>
      )}
    </div>
  );
}
const nodeTypes = { card: Card, lane: Lane, area: Area };

const parseHash = () => {
  const [, docId, pageId, entity] = decodeURIComponent(location.hash).split('/');
  const doc = docs.find((d) => d.id === docId) ?? docs[0];
  const page = doc.pages.find((p) => p.id === pageId) ?? doc.pages[0];
  return { doc, page, entity: entity || null };
};
// Hugo's "<page> – <site>" title, read once before App renames the tab.
const SITE_TITLE = document.title.split(' – ').at(-1);
const go = (docId, pageId, entity) => (location.hash = `/${docId}/${pageId}${entity ? `/${entity}` : ''}`);

// Folder > section > page, from the physical folder layout (src/content, docs/**). No doc level: the folder names it.
// Only a folder holding several docs prefixes each section with its doc title. The branch holding the current page is open.
// A doc without sections (no `section` on its pages, or no `pages` at all) lists its pages right under the folder;
// in a folder of several docs, under its title.
// Called with no label for the root; each folder calls it again one level deeper.
const sectionless = (d) => (d.raw && !d.raw.pages) || !d.pages.some((p) => p.section);
function DiagramTree({ label, docs: inside = docs, level = 0, route }) {
  const deeper = inside.filter((d) => d.dirs.length > level);
  const here = inside.filter((d) => d.dirs.length === level);
  const links = (d, pages) => pages.map((p) => (
    <a key={p.id} className={p === route.page ? 'current' : ''}
      onClick={() => go(d.id, p.id, d === route.doc ? route.entity : null)}>{p.title}</a>
  ));
  const children = (
    <>
      {[...new Set(deeper.map((d) => d.dirs[level]))].map((f) => (
        <DiagramTree key={f} label={f} docs={deeper.filter((d) => d.dirs[level] === f)} level={level + 1} route={route} />
      ))}
      {here.flatMap((d) => {
        if (sectionless(d) && here.length === 1) return links(d, d.pages);
        if (sectionless(d)) {
          return (
            <details key={d.id} className="tree" open={d === route.doc}>
              <summary className="section">{d.title}</summary>
              {links(d, d.pages)}
            </details>
          );
        }
        return [...new Set(d.pages.map((p) => p.section))].map((s) => (
          <details key={`${d.id}/${s}`} className="tree" open={d === route.doc && route.page.section === s}>
            <summary className="section">{here.length > 1 ? `${d.title} › ${s}` : s}</summary>
            {links(d, d.pages.filter((p) => p.section === s))}
          </details>
        ));
      })}
    </>
  );
  if (!label) return children;
  return (
    <details className="tree" open={inside.includes(route.doc)}>
      <summary>📁 {label}</summary>
      {children}
    </details>
  );
}

// Suggested label for a new relation, from the skill's spec conventions (sdd-convert-skill.md).
const LINK_LABELS = [[/^PRD$/, /^ADR$/, 'decided by'], [/^PRD$/, /^PLAN$/, 'planned by'], [/^PRD$/, /^ACC$/, 'accepted when'],
  [/^PLAN$/, /^(TASK|COD|OP)$/, 'step'], [/^PLAN$/, /^ACC$/, 'done when'], [/^(TASK|COD|OP)$/, /^ACC$/, 'satisfies'],
  [/^TASK$/, /^(COD|OP)$/, 'done by'], [/^COD$/, /^OP$/, 'deployed by'], [/^(TASK|COD|OP)$/, /^(TASK|COD|OP)$/, 'before'],
  [/^ADR$/, /./, 'shapes'], [/^(TASK|COD|OP)$/, /./, 'changes'], [/^ACC$/, /./, 'checks'], [/^PRD$/, /./, 'implemented by']];
const linkLabel = (a, b) => LINK_LABELS.find(([x, y]) => x.test(kindOf(a)) && y.test(kindOf(b)))?.[2] ?? '';

// onPick: a click on a node calls it instead of navigating (the flow modal); the view then fits all, no zoom.
// zoomTo: { id } asks for one zoom onto that entity once the route shows it, even where clicks never zoom (editable).
// Search over a node: its id, label and, in a _sdd.json, its whole entity (text, why, tags, status, env).
const matches = (doc, n, q) => [n.data.ref, n.data.label, JSON.stringify(doc.raw?.entities?.[n.data.ref] ?? '')]
  .join(' ').toLowerCase().includes(q);

// Search across every WIP board json (live, through the bridge): one hit per matching note, a click opens it on its board.
function BoardHits({ query, go }) {
  const [hits, setHits] = useState([]);
  const q = query.trim().toLowerCase();
  useEffect(() => {
    if (!q) return setHits([]);
    const boards = docs.filter((d) => d.file && d.pages.some((p) => p.board));
    const t = setTimeout(() => Promise.all([
      fetch('http://127.0.0.1:5182/wip/pages').then((r) => r.json()).then((b) => b.pages),
      ...boards.map((d) => loadDiagram(d.file)),
    ]).then(([pages, ...raws]) => setHits(boards.flatMap((d, i) => Object.entries(raws[i].entities ?? {})
      .filter(([id, e]) => noteMatches(id, e, pages[id], q))
      .map(([id, e]) => ({ doc: d, id, title: typeof e === 'string' ? e : e.title })))))
      .catch(() => setHits([])), 300);
    return () => clearTimeout(t);
  }, [q]);
  if (!q) return null;
  return (
    <ul className="board-hits">
      {hits.length ? hits.map((h) => (
        <li key={`${h.doc.id}/${h.id}`}><a onClick={() => go(h.doc.id, 'board', h.id)}>
          <span className="board-hits-board">{h.doc.title}</span> {h.title}
        </a></li>
      )) : <li className="muted">No note matches.</li>}
    </ul>
  );
}

// pages: note id → its page data (body, page, sessions, tags; /wip/pages). issues: the Linear cycle, for live note
// status. apiRef: App's handle on addIssue (the Linear sidebar's +).
function Diagram({ doc, page, entity, hidden, edit, onPick, zoomTo, query = '', pages = {}, issues, apiRef }) {
  const areas = page.areas ?? {};
  // Areas first: drawn behind the cards. Their handlers are added per render (nodes, below).
  const base = useMemo(() => {
    const l = layout(page);
    const boxes = Object.entries(page.areas ?? {}).map(([id, a]) => ({
      id, type: 'area', position: { x: a.x, y: a.y }, width: a.width, height: a.height,
      dragHandle: '.area-title', selectable: false, data: { title: a.title },
    }));
    return { ...l, nodes: [...boxes, ...l.nodes] };
  }, [page]);
  const tooltip = useNodeTooltip();
  const dark = useDark();
  const { fitView, screenToFlowPosition, getIntersectingNodes, getInternalNode } = useReactFlow();
  // Dragged positions live here until the page changes (the Diagram key remounts this state).
  // An edited _sdd.json page rebuilds base: take its saved positions without remounting (the viewport stays).
  const [moved, setMoved, onNodesChange] = useNodesState(base.nodes);
  useEffect(() => setMoved(base.nodes), [base, setMoved]);
  const refOf = (id) => base.nodes.find((n) => n.id === id)?.data.ref;
  const connect = ({ source, target }) => {
    const [a, b] = [refOf(source), refOf(target)];
    if (!a || !b || a === b) return;
    // Board links carry no label, as they always did.
    const label = page.board ? '' : prompt(`Relation ${a} → ${b}, label:`, linkLabel(a, b));
    if (label !== null) edit.link([a, b, label.trim()]);
  };
  // Superblock pages: a node dropped onto another offers to go inside it (NEST_LABEL); a child dropped outside its
  // superblock offers to leave it. offer: { x, y, text, accept, cancel } for the menu at the drop point.
  const [offer, setOffer] = useState(null);
  const snapBack = () => setMoved(base.nodes);
  const saveMoves = (list) => edit.move(list.filter((x) => x.type === 'card' && !x.parentId)
    .map((x) => ({ id: x.id, x: x.position.x, y: x.position.y })));
  // An area dragged takes the cards inside it at the start (top-left corner), on screen while dragging and saved on drop.
  const carried = useRef(null);
  const dragStart = (_, n) => {
    if (n.type !== 'area') return;
    const members = moved.filter((x) => x.type === 'card' && !x.parentId && inside(areas[n.id], x.position))
      .map((x) => ({ id: x.id, x: x.position.x, y: x.position.y }));
    carried.current = { id: n.id, from: { ...n.position }, members };
  };
  const shifted = (n) => {
    const { from, members } = carried.current;
    const [dx, dy] = [n.position.x - from.x, n.position.y - from.y];
    return members.map((m) => ({ id: m.id, x: m.x + dx, y: m.y + dy }));
  };
  const drag = (_, n) => {
    if (carried.current?.id !== n.id) return;
    const at = Object.fromEntries(shifted(n).map((m) => [m.id, m]));
    setMoved((ms) => ms.map((x) => (at[x.id] ? { ...x, position: { x: at[x.id].x, y: at[x.id].y } } : x)));
  };
  const dropped = (e, n, all) => {
    if (n.type === 'area') {
      const moves = carried.current?.id === n.id ? shifted(n) : [];
      carried.current = null;
      return edit.areaMove(n.id, n.position, moves);
    }
    const list = all?.length ? all : [n];
    if (!superblocksOn(page) || list.length > 1) return n.parentId ? snapBack() : saveMoves(list);
    const holds = base.nodes.some((x) => x.parentId === n.id);
    const target = getIntersectingNodes(n).filter((x) => x.type === 'card' && x.id !== n.id && x.id !== n.parentId && x.parentId !== n.id)
      .map((x) => (x.parentId ? base.nodes.find((p) => p.id === x.parentId) : x)).find((x) => x && x.id !== n.parentId);
    const at = { x: e.clientX, y: e.clientY };
    if (target && !holds) {
      return setOffer({
        ...at, text: `▣ Put ${n.data.ref} inside ${target.data.ref}`,
        accept: () => edit.nest(n.data.ref, target.data.ref),
        cancel: () => (n.parentId ? snapBack() : saveMoves(list)),
      });
    }
    if (!n.parentId) return saveMoves(list);
    const me = getInternalNode(n.id);
    const box = getInternalNode(n.parentId);
    const p = me?.internals.positionAbsolute;
    const b = box?.internals.positionAbsolute;
    const outside = p && b && (p.x > b.x + (box.measured.width ?? 0) || p.x + (me.measured.width ?? 0) < b.x
      || p.y > b.y + (box.measured.height ?? 0) || p.y + (me.measured.height ?? 0) < b.y);
    if (outside) {
      const parentRef = refOf(n.parentId);
      return setOffer({
        ...at, text: `⬚ Take ${n.data.ref} out of ${parentRef}`,
        accept: () => edit.unnest(n.data.ref, parentRef, p),
        cancel: snapBack,
      });
    }
    snapBack();
  };
  useEffect(() => {
    if (!offer) return undefined;
    const esc = (e) => e.key === 'Escape' && (offer.cancel(), setOffer(null));
    addEventListener('keydown', esc);
    return () => removeEventListener('keydown', esc);
  }, [offer]);
  // ⟲ Rearrange: the layout without saved positions (dagre, a superblock as one node), saved as the page's positions.
  const relayout = () => {
    const fresh = layout({ ...page, positions: undefined });
    edit.relayout(fresh.nodes.filter((n) => n.type === 'card' && !n.parentId).map((n) => ({ id: n.id, ...n.position })));
    // After the saved file comes back and the nodes are measured again.
    setTimeout(() => fitView({ duration: 400 }), 150);
  };
  const center = () => {
    const r = document.querySelector('.canvas').getBoundingClientRect();
    return screenToFlowPosition({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
  };
  const addAtCenter = (kind) => {
    const p = center();
    const w = kind === 'NOTE' ? NOTE_W : NODE_W;
    edit.add(kind, { x: p.x - w / 2, y: p.y - NODE_H / 2 });
  };
  // ▭ Area: an empty box at the centre of the view; cards already under it join it.
  const addArea = () => {
    const title = prompt('Area title:', 'New area')?.trim();
    if (!title) return;
    const p = center();
    edit.area(crypto.randomUUID(), { title, x: Math.round(p.x - AREA_W / 2), y: Math.round(p.y - AREA_H / 2), width: AREA_W, height: AREA_H });
  };
  // + on a note: a child note under it (a FROM relation), right of the children already there.
  const addChild = (n) => {
    const kids = relations.filter(([a, , l]) => a === n.data.ref && l === FROM).length;
    const h = getInternalNode(n.id)?.measured?.height ?? 120;
    edit.addChild(n.data.ref, { x: n.position.x + kids * (NOTE_W + 40), y: n.position.y + h + 60 });
  };
  // A Linear issue gets one note per file, NOTE-<code>: adding it again selects the existing one.
  const show = (id) => requestAnimationFrame(() => fitView({ nodes: [{ id }], maxZoom: 1.2, duration: 400 }));
  const addIssue = (issue) => {
    const [found] = Object.entries(doc.raw?.entities ?? {}).find(([, e]) => e?.linear?.id === issue.identifier) ?? [];
    const id = found ?? `NOTE-${issue.identifier}`;
    if (!found && edit.raw.entities?.[id] === undefined) {
      const p = center();
      const linear = { id: issue.identifier, url: issue.url, state: { name: issue.state.name, color: issue.state.color } };
      edit.put(id, { title: issue.title, linear }, { x: p.x - NOTE_W / 2, y: p.y - NODE_H / 2 });
    } else go(doc.id, page.id, id);
    show(id);
  };
  // + Import: any Linear issue, by code or URL (…/issue/C-13262/…), assigned to anyone.
  const importIssue = () => {
    const code = prompt('Linear ticket (code or URL):')?.match(/[A-Za-z]+-\d+/)?.[0];
    if (!code) return;
    fetch(`http://127.0.0.1:5182/linear/issue?id=${encodeURIComponent(code.toUpperCase())}`)
      .then(async (r) => (r.ok ? r.json() : Promise.reject(new Error(`${code}: ${await r.text()}`))))
      .then(addIssue)
      .catch((e) => alert(e.message));
  };
  useEffect(() => {
    if (apiRef) apiRef.current = edit && page.entities ? { addIssue } : null;
  });
  // Click-to-link, as on the WIP board: the card whose → was clicked; the next card clicked is the target.
  const linkable = !!edit && !!page.entities;
  const [linkFrom, setLinkFrom] = useState(null);
  useEffect(() => {
    if (!linkFrom) return;
    const esc = (e) => e.key === 'Escape' && setLinkFrom(null);
    addEventListener('keydown', esc);
    return () => removeEventListener('keydown', esc);
  }, [linkFrom]);

  // A relation (from~to) focuses both ends and the edge itself.
  // In the flow modal (onPick) a click on a relation highlights it and its ends here, without navigating.
  const [picked, setPicked] = useState(null);
  const shown = (onPick && picked) || entity;
  const focus = shown?.split('~') ?? [];
  const q = query.trim().toLowerCase();
  const hit = (n) => !q || (n.type === 'card' && (matches(doc, n, q) || noteMatches(n.data.ref, doc.raw?.entities?.[n.data.ref], pages[n.data.ref], q)));
  const nodes = moved.map((n) => {
    if (n.type === 'area') {
      const a = areas[n.id];
      return {
        ...n,
        draggable: !!edit,
        data: {
          ...n.data, editable: !!edit,
          onResized: (r) => edit.area(n.id, { width: Math.round(r.width), height: Math.round(r.height) }),
          onRename: () => {
            const title = edit && prompt('Area title:', a.title)?.trim();
            if (title) edit.area(n.id, { title });
          },
          onDelete: () => confirm(`Remove the area "${a.title}"? Its cards stay.`) && edit.area(n.id, null),
        },
      };
    }
    const note = pages[n.data.ref];
    const titled = n.data.title !== undefined;
    return {
      ...n,
      // Read-only, a superblock's children stay put: nothing would snap them back.
      ...(!edit && n.data.inner && { draggable: false }),
      // A note drags by its title bar, so its buttons and text stay clickable.
      ...(titled && { dragHandle: '.note-title', selected: focus.includes(n.data.ref) }),
      data: {
        ...n.data, focused: focus.includes(n.data.ref), faded: hidden.has(n.data.dim) || !hit(n), match: !!q && hit(n),
        // Its page: labels, agent sessions, page link. Its Linear status, live when the sidebar has the issue.
        ...(note && { tags: [...new Set([...(n.data.tags ?? []), ...labelsOf(note)])], sessions: note.sessions, page: note.page }),
        ...(n.data.linear && { state: stateOf(n.data, issues) }),
        ...(linkable && n.type === 'card' && {
          editable: true, linkSource: linkFrom === n.id, linkTarget: !!linkFrom && linkFrom !== n.id,
          onStartLink: () => setLinkFrom((f) => (f === n.id ? null : n.id)),
          onDelete: () => edit.remove(n.data.ref), onAddChild: () => addChild(n),
        }),
      },
    };
  });
  const edges = base.edges.map((e) => (shown && e.data.rel === shown ? { ...e, className: 'focused' } : e));

  // Zooms to the selection when it changes, not when the page data does: an edited _sdd.json rebuilds base on every
  // save and reload, and the view must stay where the user left it. Editable diagrams zoom only for the entity the
  // page opened on (a deep link): there a click selects a node to edit or drag, it does not navigate.
  const opened = useRef(false);
  const zoomed = useRef(null);
  useEffect(() => {
    const forced = zoomTo && zoomTo !== zoomed.current && zoomTo.id === entity;
    if (forced) zoomed.current = zoomTo;
    if (onPick || (edit && opened.current && !forced)) return;
    opened.current = true;
    const focus = entity?.split('~') ?? [];
    const hits = base.nodes.filter((n) => focus.includes(n.data.ref)).map((n) => ({ id: n.id }));
    // Wait one frame so React Flow has measured the new nodes.
    if (hits.length) requestAnimationFrame(() => fitView({ nodes: hits, maxZoom: 1.2, duration: 400 }));
  }, [entity, fitView, zoomTo]); // eslint-disable-line react-hooks/exhaustive-deps

  // A search frames its matches once typing pauses.
  useEffect(() => {
    if (!q) return;
    const hits = base.nodes.filter(hit).map((n) => ({ id: n.id }));
    const t = setTimeout(() => hits.length && fitView({ nodes: hits, maxZoom: 1.2, duration: 400 }), 300);
    return () => clearTimeout(t);
  }, [q, fitView]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <ReactFlow
      key={`${doc.id}/${page.id}`}
      colorMode={dark ? 'dark' : 'light'}
      fitView
      nodes={nodes}
      onNodesChange={onNodesChange}
      edges={edges}
      nodeTypes={nodeTypes}
      // Lanes only react on their label, so empty space inside a group stays inert.
      onNodeClick={(e, n) => {
        if (linkFrom && n.type === 'card') {
          connect({ source: linkFrom, target: n.id });
          return setLinkFrom(null);
        }
        if (n.data.ref && (n.type === 'card' || e.target.closest('.lane-label'))) (onPick ?? ((r) => go(doc.id, page.id, r)))(n.data.ref);
      }}
      onNodeMouseEnter={(e, n) => n.type === 'card' && tooltip.enter(n.data.ref, e.target.closest('.react-flow__node'), e.ctrlKey)}
      onNodeMouseLeave={tooltip.leave}
      onMoveStart={tooltip.hide}
      onEdgeClick={(_, e) => e.data.rel && (onPick ? setPicked((p) => (p === e.data.rel ? null : e.data.rel)) : go(doc.id, page.id, e.data.rel))}
      onPaneClick={() => (linkFrom ? setLinkFrom(null) : onPick ? setPicked(null) : go(doc.id, page.id))}
      // Links are relations, drawn on entity pages; flow pages (nodes + edges) only move.
      nodesConnectable={linkable}
      onConnect={linkable ? connect : undefined}
      connectOnClick={false}
      connectionLineStyle={{ strokeDasharray: '6 4', strokeWidth: 2 }}
      onNodeDragStart={edit ? dragStart : undefined}
      onNodeDrag={edit ? drag : undefined}
      onNodeDragStop={edit ? dropped : undefined}
      // Deleting removes from the file: only through the panel's button, never a stray Backspace.
      deleteKeyCode={null}
      minZoom={0.1}
    >
      <Background gap={20} />
      {offer && (
        <div className="drop-offer" style={{ left: offer.x, top: offer.y }} role="menu">
          <button type="button" className="focus-toggle" onClick={() => { offer.accept(); setOffer(null); }}>{offer.text}</button>
          <button type="button" className="focus-toggle" onClick={() => { offer.cancel(); setOffer(null); }}>Cancel</button>
        </div>
      )}
      <Controls />
      <MiniMap pannable zoomable nodeColor={(n) => DIMENSIONS[n.data.dim]?.color ?? 'transparent'} />
      {tooltip.view}
      {edit && (
        <FlowPanel position="top-left">
          {page.entities && (
            <>
              <select className="focus-toggle add-kind" value="" title="Add an entity at the centre of the view"
                onChange={(e) => e.target.value && addAtCenter(e.target.value)}>
                <option value="">+ Add…</option>
                {Object.keys(NEW_KINDS).map((k) => <option key={k} value={k} style={{ color: colorOf(`${prefixOf(k)}-x`) }}>{k}</option>)}
              </select>
              <button type="button" className="focus-toggle" onClick={importIssue} title="A note for a Linear issue, by code or URL">+ Import</button>
              <button type="button" className="focus-toggle" onClick={addArea} title="A box at the centre of the view; the cards inside it move with it">▭ Area</button>
              <button type="button" className="focus-toggle" onClick={relayout}
                title="Place every node again automatically and save the positions (undoable)">⟲ Rearrange</button>
            </>
          )}
          <span className="board-hint">
            {linkFrom ? 'Click a node to link it · Esc to cancel' : 'Drag nodes to place them · → on a node to link it'}
          </span>
          {edit.error && <span className="board-error">{edit.error}</span>}
        </FlowPanel>
      )}
    </ReactFlow>
  );
}

// ZenUML renders plain SVG. Refs are participants and quoted message names ("DBQ-CreateTender"(…)).
function Sequence({ doc, page, entity, hidden }) {
  const [svg, setSvg] = useState('');
  const box = useRef(null);

  useEffect(() => {
    let live = true;
    // ZenUML is ~3 MB, so only sequence pages load it. Text is measured at render time:
    // fonts and icons must be ready first.
    import('@zenuml/core').then(async (z) => {
      await Promise.all([z.ensureDiagramFontsLoaded(), z.ensureDiagramIconsLoaded(page.sequence)]);
      if (live) setSvg(z.renderToSvg(page.sequence, { enableNumbering: false }).svg);
    });
    return () => (live = false);
  }, [page]);

  useEffect(() => {
    const root = box.current;
    root.querySelectorAll('.participant').forEach((g) => isRef(g.dataset.participant) && (g.dataset.ref = g.dataset.participant));
    root.querySelectorAll('.message-label').forEach((t) => {
      t.textContent = t.textContent.replaceAll('"', '');
      const ref = t.textContent.split('(')[0];
      if (isRef(ref)) t.dataset.ref = ref;
    });
    root.querySelectorAll('[data-ref]').forEach((el) => {
      const dim = dimOf(el.dataset.ref);
      el.style.setProperty('--dim', DIMENSIONS[dim].color);
      el.classList.toggle('focused', el.dataset.ref === entity);
      el.classList.toggle('faded', hidden.has(dim));
    });
    root.querySelector('.focused')?.scrollIntoView({ block: 'center', inline: 'center' });
  }, [svg, entity, hidden]);

  // Ctrl + hover on a participant or message: its NodeTooltip, as on React Flow diagrams.
  const tooltip = useNodeTooltip();
  const overEl = useRef(null);
  const move = (e) => {
    const el = e.target.closest('[data-ref]');
    if (el === overEl.current) return;
    overEl.current = el;
    el ? tooltip.enter(el.dataset.ref, el, e.ctrlKey) : tooltip.leave();
  };
  const out = () => {
    overEl.current = null;
    tooltip.leave();
  };
  return (
    <div className="sequence-wrap">
      <div
        ref={box}
        className="sequence"
        onClick={(e) => go(doc.id, page.id, e.target.closest('[data-ref]')?.dataset.ref)}
        onMouseMove={move}
        onMouseLeave={out}
        onScroll={tooltip.hide}
        dangerouslySetInnerHTML={{ __html: svg }}
      />
      {tooltip.view}
    </div>
  );
}

// Navigate to an entity: stay here if it is on this page, else its first appearance.
const openEntity = (doc, page, id) => {
  const hits = appearances(id);
  const here = hits.find((h) => h.page === page) ?? hits[0];
  here ? go(here.doc.id, here.page.id, id) : go(doc.id, page.id, id);
};

// Panel editor of a node declared in the open _sdd.json: id, text, why. Remounted per entity (key).
// labels / onLabels: the node's labels, merged from the diagram and its page by Panel, which also saves both.
function EntityEditor({ id, edit, labels, onLabels }) {
  const entry = edit.raw.entities?.[id];
  const [draft, setDraft] = useState(() => ({
    id, text: typeof entry === 'string' ? entry : entry?.text ?? '', why: typeof entry === 'object' ? entry?.why ?? '' : '',
  }));
  const kind = kindOf(id);
  // UML: a class box, no status or env; properties edited as `name: type` lines.
  const uml = isUml(entry);
  const lines = (list) => (list ?? []).map(([n, t]) => (t ? `${n}: ${t}` : n)).join('\n');
  const pairs = (text) => text.split('\n').map((l) => l.split(':').map((x) => x.trim())).filter(([n]) => n)
    .map(([n, ...t]) => (t.join(':') ? [n, t.join(':')] : [n]));
  const [props, setProps] = useState(() => lines(entry?.properties));
  // Methods: `signature: note` lines; the first colon splits, so a signature cannot hold one.
  const [meths, setMeths] = useState(() => lines(entry?.methods));
  const raw = typeof entry === 'object' ? entry?.status : undefined;
  const status = typeof raw === 'string' ? raw : '';
  const env = typeof entry === 'object' ? entry?.env ?? '' : '';
  // OP: status is its target environments, [{ env, state }]; COD lives in a repo, so it has no env.
  // VERIF and CMD: per-environment targets too, like an OP (a CMD's target is done once it ran there).
  const isOp = ['OP', 'VERIF', 'CMD'].includes(kind);
  const targets = Array.isArray(raw) ? raw : [];
  const needsWhy = ['PRD', 'ADR', 'PLAN'].includes(kind) || draft.why;
  const nextId = draft.id.trim();
  const problem = !ID.test(nextId) ? 'Id: letters, digits, . _ -' :nextId !== id && edit.raw.entities?.[nextId] !== undefined ? `${nextId} already exists`
    : (kind === 'PRD' && !draft.why.trim()) ? 'A PRD states its why' : null;
  const set = (k) => (e) => setDraft({ ...draft, [k]: e.target.value });
  const properties = pairs(props);
  const methods = pairs(meths);
  const save = () => !problem && edit.save(id, nextId, { text: draft.text.trim(), why: draft.why.trim(), ...(uml && { properties, methods }) });
  const keys = (e) => e.key === 'Enter' && (e.metaKey || e.ctrlKey) && save();
  return (
    <section className="diagram-editor" onKeyDown={keys}>
      {/* Labels and status save at once, like board labels; id, text and why save with the button. */}
      <Labels labels={labels} onSave={onLabels} />
      <label>Id <input value={draft.id} onChange={set('id')} /></label>
      {/* Saved on blur. Empty: the kind comes from the id prefix. A kind in a doc's `kinds` sets colour and icon. */}
      <label>Kind <input key={id} defaultValue={typeof entry === 'object' ? entry?.kind ?? '' : ''} placeholder={`${kind} (from the id)`}
        list="diagram-kinds" onBlur={(e) => e.target.value.trim() !== (entry?.kind ?? '') && edit.field(id, 'kind', e.target.value.trim())} /></label>
      <datalist id="diagram-kinds">{Object.keys(DIMENSIONS).filter((d) => d.startsWith('kind:')).map((d) => <option key={d} value={d.slice(5)} />)}</datalist>
      <label>Text <textarea rows={4} value={draft.text} onChange={set('text')} /></label>
      {needsWhy && <label>Why <textarea rows={3} value={draft.why} onChange={set('why')} /></label>}
      {uml && <label>Properties <span className="muted">one per line, name: type</span><textarea rows={Math.max(4, properties.length + 1)} value={props} onChange={(e) => setProps(e.target.value)} /></label>}
      {uml && <label>Methods <span className="muted">one per line, signature: note</span><textarea rows={Math.max(3, methods.length + 1)} value={meths} onChange={(e) => setMeths(e.target.value)} /></label>}
      {isOp && <OpTargets targets={targets} onChange={(next) => edit.field(id, 'status', next)} />}
      {!uml && <KeyValues key={id} pairs={typeof entry === 'object' ? entry?.props ?? [] : []} onChange={(next) => edit.field(id, 'props', next)} />}
      <div className="note-editor-bar">
        <button className="focus-toggle" onClick={save} disabled={!!problem}>Save ⌘↵</button>
        {/* Saved on change. A custom value from the file ("done ⚠") stays in the list so it is not lost. */}
        {/* A plain UML box has no status; one on a status kind (a COD's script) keeps its selector. */}
        {/* A QUERY is a read-only command: no status, no env (its <env> placeholder serves every env). */}
        {!isOp && kind !== 'QUERY' && (!uml || raw !== undefined) && (
          <select className="diagram-status" aria-label="Status" value={status} onChange={(e) => edit.field(id, 'status', e.target.value)}>
            <option value="">— no status</option>
            {[...new Set([...statusesOf(kind), status].filter(Boolean))].map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        )}
        {!isOp && !uml && kind !== 'COD' && kind !== 'QUERY' && (
          <select className="diagram-status" aria-label="Environment" value={env} onChange={(e) => edit.field(id, 'env', e.target.value)}>
            <option value="">— no env</option>
            {[...new Set([...ENVS, env].filter(Boolean))].map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        )}
        <DeleteButton id={id} edit={edit}>🗑 Delete</DeleteButton>
        {problem && <span className="board-error">{problem}</span>}
      </div>
    </section>
  );
}

// An OP's targets: one checkbox per environment, a pending/done state for each ticked one. Saved on change,
// in ENVS order; an env unknown to ENVS (from the file) keeps its row.
function OpTargets({ targets, onChange }) {
  const byEnv = Object.fromEntries(targets.map((t) => [t.env, t]));
  const envs = [...new Set([...ENVS, ...targets.map((t) => t.env)])];
  const set = (env, t) => onChange(envs.map((e) => (e === env ? t : byEnv[e])).filter(Boolean));
  return (
    <fieldset className="op-targets">
      <legend>Environments</legend>
      {envs.map((env) => (
        <label key={env}>
          <input type="checkbox" checked={!!byEnv[env]} onChange={(e) => set(env, e.target.checked ? { env, state: 'pending' } : null)} />
          <span>{env}</span>
          {byEnv[env] && (
            <select className="diagram-status" aria-label={`${env} state`} value={byEnv[env].state}
              onChange={(e) => set(env, { env, state: e.target.value })}>
              {[...new Set([...OP_STATES, byEnv[env].state])].map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          )}
        </label>
      ))}
    </fieldset>
  );
}

// Text that turns into an input on click: Enter or blur saves a changed, non-empty value; Esc cancels.
function Editable({ value, onSave }) {
  const [draft, setDraft] = useState(null);
  if (draft === null) return <span className="editable" title="Click to rename" onClick={() => setDraft(value)}>{value}</span>;
  const save = () => {
    setDraft(null);
    if (draft.trim() && draft.trim() !== value) onSave(draft.trim());
  };
  return (
    <input className="editable-input" autoFocus value={draft} size={Math.max(8, draft.length)} onChange={(e) => setDraft(e.target.value)} onBlur={save}
      onKeyDown={(e) => (e.key === 'Enter' ? save() : e.key === 'Escape' && setDraft(null))} />
  );
}

// The open page to another section (an existing one, or a new name) and position. Saved like any edit: ↶ undoes it.
function MovePage({ doc, page, onMove, onClose }) {
  const sections = [...new Set(doc.pages.map((p) => p.section))];
  const [section, setSection] = useState(page.section);
  const [after, setAfter] = useState(null);
  const others = doc.pages.filter((p) => p.section === section && p.id !== page.id);
  const move = () => {
    onMove(section.trim(), after);
    onClose();
  };
  return (
    <dialog className="move-page-modal" ref={(d) => d && !d.open && d.showModal()} onClose={onClose}
      onClick={(e) => e.target === e.currentTarget && onClose()}>
      <h3>Move “{page.title}”</h3>
      <label>Section
        <select value={sections.includes(section) ? section : '+'} onChange={(e) => { setSection(e.target.value === '+' ? '' : e.target.value); setAfter(null); }}>
          {sections.map((s) => <option key={s} value={s}>{s}</option>)}
          <option value="+">+ New section…</option>
        </select>
      </label>
      {!sections.includes(section) && <label>New section <input autoFocus value={section} onChange={(e) => setSection(e.target.value)} /></label>}
      {others.length > 0 && (
        <label>Position
          <select value={after ?? '\0'} onChange={(e) => setAfter(e.target.value === '\0' ? null : e.target.value)}>
            <option value="">First</option>
            {others.map((p) => <option key={p.id} value={p.id}>After “{p.title}”</option>)}
            <option value={'\0'}>Last</option>
          </select>
        </label>
      )}
      <div className="note-editor-bar">
        <button className="focus-toggle" disabled={!section.trim()} onClick={move}>Move</button>
        <button className="focus-toggle" onClick={onClose}>Cancel</button>
      </div>
    </dialog>
  );
}

function RelationPanel({ doc, page, rel, edit }) {
  const [a, b] = rel.split('~');
  const between = ([x, y]) => (x === a && y === b) || (x === b && y === a);
  const own = edit ? (edit.raw.relations ?? []).filter(between) : [];
  const labels = [...new Map([...refEdges(page), ...relations].filter(between).map((r) => [r.join('|'), r])).values()];
  const pages = docs.flatMap((d) => d.pages.filter((p) => refEdges(p).some(([x, y]) => x === a && y === b)).map((p) => ({ doc: d, page: p })));
  // The arrow's ends on this page: saved sides, else the card's default handles for the page direction.
  const drawnAs = refEdges(page).find(([x, y]) => x === a && y === b);
  const drawn = edit && drawnAs;
  const sides = sidesOf(page, rel, drawnAs?.[2]);
  const end = (id) => (
    <section key={id}>
      <h3><a onClick={() => openEntity(doc, page, id)} style={{ color: DIMENSIONS[dimOf(id)].color }}>{id}</a></h3>
      <p>{(entityDocs(id).find((e) => e.doc === doc) ?? entityDocs(id)[0])?.text ?? '⚠ Not documented yet.'}</p>
    </section>
  );
  return (
    <aside className="panel">
      <div className="badge" style={{ background: 'var(--color-neutral-500)' }}>Relation</div>
      <h2>{a} → {b}</h2>
      <ul>
        {labels.map(([x, y, l]) => (
          <li key={`${x}|${y}|${l}`}>{x === a ? '→' : '←'} <b>{l || '—'}</b></li>
        ))}
      </ul>
      {drawn && (
        <div className="rel-rotate">
          <button className="focus-toggle" title={`Origin side: ${sides.from} → ${nextSide(sides.from)}`}
            onClick={() => edit.side(rel, 'from', nextSide(sides.from))}>↻ Rotate origin · {sides.from}</button>
          <button className="focus-toggle" title={`Destination side: ${sides.to} → ${nextSide(sides.to)}`}
            onClick={() => edit.side(rel, 'to', nextSide(sides.to))}>↻ Rotate destination · {sides.to}</button>
        </div>
      )}
      {own.length > 0 && (
        <>
          <h3>Edit in {doc.title}</h3>
          <ul>
            {own.map((r) => (
              <li key={r.join('|')}>
                {r[0]} → {r[1]} <b>{r[2] || '—'}</b>{' '}
                <button className="focus-toggle" onClick={() => {
                  const l = prompt('Label:', r[2] ?? '');
                  if (l !== null) edit.relabel(r, l.trim());
                }}>✎</button>{' '}
                <button className="focus-toggle danger" onClick={() => {
                  edit.unlink(r);
                  if (own.length === 1) go(doc.id, page.id);
                }}>🗑</button>
              </li>
            ))}
          </ul>
        </>
      )}
      {end(a)}
      {end(b)}
      <h3>Appears in</h3>
      <ul>
        {pages.map(({ doc: d, page: p }) => (
          <li key={`${d.id}/${p.id}`}>
            <a className={p === page ? 'current' : ''} onClick={() => go(d.id, p.id, rel)}>{p.title}</a>
            <span className="muted"> · {d.title} › {p.section}</span>
          </li>
        ))}
      </ul>
    </aside>
  );
}

// Flow around an entity ([a, b]: a precedes b), up to `depth` levels. 'up': the entity and every node
// that reaches it through incoming relations; 'down': every node it reaches through outgoing ones.
// Breadth-first over all docs' relations; cycles stop at nodes already seen.
const flowOf = (id, depth, dir) => {
  const [from, to] = dir === 'up' ? [1, 0] : [0, 1];
  const seen = new Set([id]);
  let frontier = [id];
  for (let d = 0; d < depth && frontier.length; d++) {
    frontier = relations.filter((r) => frontier.includes(r[from])).map((r) => r[to])
      .filter((n) => !seen.has(n) && seen.add(n));
  }
  return [...seen];
};
const DEPTHS = [[1, '1'], [2, '2'], [3, '3']];

// A temporary, read-only canvas over the diagram: the node with what comes before and after it, `depth` levels each way.
// Clicking a node closes it and selects that node on the main diagram (App); Esc, ✕ or the backdrop just close it.
// Delete asks where: off this page only (declaration and relations kept), or out of the whole json file.
function DeleteButton({ id, edit, children }) {
  const [open, setOpen] = useState(false);
  const declared = edit.raw.entities?.[id] !== undefined;
  useEffect(() => {
    if (!open) return undefined;
    const esc = (e) => e.key === 'Escape' && setOpen(false);
    addEventListener('keydown', esc);
    return () => removeEventListener('keydown', esc);
  }, [open]);
  return (
    <>
      <button className="focus-toggle danger" onClick={() => setOpen(true)}>{children}</button>
      {open && (
        <div className="modal-backdrop" onClick={(e) => e.target === e.currentTarget && setOpen(false)}>
          <div className="modal delete-modal" role="dialog" aria-label={`Delete ${id}`}>
            <div className="modal-head">
              <strong>Delete <span style={{ color: colorOf(id) }}>{id}</span></strong>
              <button className="focus-toggle" title="Close (Esc)" onClick={() => setOpen(false)}>✕</button>
            </div>
            <div className="delete-choices">
              <button className="focus-toggle" onClick={() => { setOpen(false); edit.hide(id); }}>
                <strong>This page only</strong>
                <span>Off “{edit.pageTitle}”. It stays in the file, its relations and the other pages.</span>
              </button>
              <button className="focus-toggle danger" onClick={() => { setOpen(false); edit.remove(id); }}>
                <strong>Whole json file</strong>
                <span>{declared ? 'Its declaration, relations, page lists and positions.' : 'Its relations, page lists and positions in this file (declared elsewhere, kept there).'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

// The entity pages of this file it is on (links) and a selector to show it on another one.
function PagesOf({ doc, page, id, edit }) {
  const pages = doc.pages.filter((p) => p.entities && !p.board);
  const on = pages.filter((p) => p.entities.includes(id));
  const off = pages.filter((p) => !p.entities.includes(id));
  return (
    <p className="pages-of muted">
      On {on.map((p, i) => (
        <span key={p.id}>{i ? ' · ' : ''}{p.id === page.id ? <strong>{p.title}</strong> : <a onClick={() => go(doc.id, p.id, id)}>{p.title}</a>}</span>
      ))}
      {off.length > 0 && (
        <select className="focus-toggle" value="" onChange={(e) => e.target.value && edit.show(e.target.value, id)}>
          <option value="">↪ Show on page…</option>
          {off.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
        </select>
      )}
    </p>
  );
}

// The flow tooltip's properties: every field but text, why and title, readable.
const SKIP_PROPS = new Set(['text', 'why', 'title', 'doc']);
const propValue = (v) => {
  if (Array.isArray(v)) return v.map((x) => (x && typeof x === 'object' ? x.label ?? x.id ?? JSON.stringify(x) : Array.isArray(x) ? x.join(': ') : String(x))).join(' · ');
  if (v && typeof v === 'object') return JSON.stringify(v);
  return String(v);
};

// A big hover card over a diagram: Text, Why and Properties of the entity, per doc that describes it.
// It sits in the diagram's positioned box: the React Flow wrapper, or the sequence's.
function NodeTooltip({ id, anchor, onMouseEnter, onMouseLeave }) {
  const described = entityDocs(id);
  const box = anchor.closest('.react-flow, .sequence-wrap');
  const r = anchor.getBoundingClientRect();
  const b = box.getBoundingClientRect();
  const W = 420;
  // Beside the node, on the side with room; clamped inside the canvas.
  const right = r.right - b.left + 12;
  const left = right + W <= b.width ? right : Math.max(8, r.left - b.left - W - 12);
  const top = Math.min(Math.max(8, r.top - b.top), Math.max(8, b.height - 320));
  return (
    <div className="flow-tooltip nowheel" onMouseEnter={onMouseEnter} onMouseLeave={onMouseLeave} style={{ left, top, width: W, maxHeight: b.height - top - 8, borderColor: colorOf(id) }}>
      <div className="flow-tooltip-head">
        <span className="badge" style={{ background: colorOf(id) }}>{DIMENSIONS[dimOf(id)].label}</span>
        <strong>{id}</strong>
      </div>
      {described.length === 0 && <p className="muted">⚠ Not documented yet.</p>}
      {described.map(({ doc: d, text, why, ...rest }) => {
        const props = Object.entries(rest).filter(([k, v]) => !SKIP_PROPS.has(k) && v !== undefined && v !== '' && !(Array.isArray(v) && !v.length));
        return (
          <section key={d.id}>
            {described.length > 1 && <h4>{d.title}</h4>}
            {text && <><h5>Text</h5><p>{text}</p></>}
            {why && <><h5>Why</h5><p>{why}</p></>}
            {props.length > 0 && (
              <>
                <h5>Properties</h5>
                <dl>{props.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{propValue(v)}</dd></div>)}</dl>
              </>
            )}
          </section>
        );
      })}
    </div>
  );
}

// NodeTooltip of the node under the cursor, while Control is pressed (on entering it, or pressed over it).
// It closes on entering another node, or 2s after the cursor leaves the node or the tooltip:
// time to reach the tooltip and scroll it, which keeps it open.
function useNodeTooltip() {
  const [tip, setTip] = useState(null);
  const over = useRef(null);
  const closeTimer = useRef(null);
  const keepOpen = () => clearTimeout(closeTimer.current);
  const hide = () => {
    keepOpen();
    setTip(null);
  };
  const closeLater = () => {
    keepOpen();
    closeTimer.current = setTimeout(() => setTip(null), 2000);
  };
  const enter = (id, el, ctrl) => {
    over.current = { id, el };
    if (ctrl) {
      keepOpen();
      setTip(over.current);
    } else if (tip?.el === el) keepOpen();
    else hide();
  };
  const leave = () => {
    over.current = null;
    closeLater();
  };
  useEffect(() => {
    const down = (e) => {
      if (e.key !== 'Control' || e.repeat || !over.current) return;
      clearTimeout(closeTimer.current);
      setTip(over.current);
    };
    addEventListener('keydown', down);
    return () => {
      removeEventListener('keydown', down);
      clearTimeout(closeTimer.current);
    };
  }, []);
  const view = tip?.el.isConnected ? <NodeTooltip id={tip.id} anchor={tip.el} onMouseEnter={keepOpen} onMouseLeave={closeLater} /> : null;
  return { enter, leave, hide, view };
}

// A click on a node re-centres the flow on it (‹ goes back); ↗ Open leaves the modal for the centre node (onPick).
function FlowModal({ doc, id, hidden, onPick, onClose }) {
  const [depth, setDepth] = useState(1);
  const [trail, setTrail] = useState([id]);
  const center = trail[trail.length - 1];
  const recenter = (ref) => ref !== center && setTrail((t) => [...t, ref]);
  const back = () => setTrail((t) => (t.length > 1 ? t.slice(0, -1) : t));
  const up = flowOf(center, depth, 'up');
  const down = flowOf(center, depth, 'down');
  const ids = [...new Set([...up, ...down])];
  const key = `${center}|${ids.join('|')}`;
  const page = useMemo(() => ({
    id: `flow-${center}`, title: `Flow of ${center}`, entities: ids, direction: 'LR', edgeType: 'smoothstep',
  }), [key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const esc = (e) => e.key === 'Escape' && onClose();
    addEventListener('keydown', esc);
    return () => removeEventListener('keydown', esc);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-label={page.title}>
        <div className="modal-head">
          <button className="focus-toggle" title="Back to the previous centre" disabled={trail.length < 2} onClick={back}>‹</button>
          <strong>⇄ Flow of <span style={{ color: colorOf(center) }}>{center}</span></strong>
          <span className="muted">{up.length - 1} before · {down.length - 1} after</span>
          <button className="focus-toggle" title="Close the flow and open this node" onClick={() => onPick(center)}>↗ Open</button>
          <span className="modal-depth">
            Depth {DEPTHS.map(([d, label]) => (
              <button key={label} className={`focus-toggle${depth === d ? ' on' : ''}`} onClick={() => setDepth(d)}>{label}</button>
            ))}
          </span>
          <button className="focus-toggle" title="Close (Esc)" onClick={onClose}>✕</button>
        </div>
        <div className="modal-canvas">
          {ids.length > 1 ? (
            <ReactFlowProvider>
              <Diagram key={key} doc={doc} page={page} entity={center} hidden={hidden} onPick={recenter} />
            </ReactFlowProvider>
          ) : <p className="muted modal-empty">No relations: nothing comes before or after {center}.</p>}
        </div>
      </div>
    </div>
  );
}

// node: the node's page (note-pages.mjs) { body, page, sessions }; api: noteApi of App (saveBody, reload).
// One panel for every node, board note or SDD/OPS entity. The note layout: in full screen (wide) fields, labels,
// properties and navigation sit in a left column, the page and agent sessions are tabs on the right.
// A node with a `title` is a note: the title is its heading (click to rename); its Id stays editable below.
// Labels live in the diagram JSON (entity `tags`), copied to the node's page front matter when it has one (/tags).
function Panel({ doc, page, entity, edit, onFlow, node, api, issues, wide, boards = [], onMove }) {
  const [tab, setTab] = useState('sessions');
  const [turnSlot, setTurnSlot] = useState(null); // the right column's turn list, filled by the chat (Sessions.jsx ChatLog)
  const [moveError, setMoveError] = useState(null);
  useEffect(() => setMoveError(null), [entity]);
  const former = doc.raw?.orchestrator;
  if (!entity) {
    return (
      <aside className="panel muted">
        Click a node to read its doc and jump to the other dimensions it lives in. Each node has its own page and agent sessions.
        {former && <p>This diagram's former orchestrator session <code>{former.id.slice(0, 8)}</code> is kept as history: attach it to a node from its sessions (Attach existing).</p>}
      </aside>
    );
  }
  if (entity.includes('~')) return <RelationPanel doc={doc} page={page} rel={entity} edit={edit} />;
  const entry = edit?.raw.entities?.[entity];
  const editable = edit && entry !== undefined;
  const dim = dimOf(entity);
  const title = titleOf(entity);
  const linear = linearOf(entity);
  const name = (id) => titleOf(id) ?? id;
  const out = relations.filter(([a]) => a === entity);
  const inc = relations.filter(([, b]) => b === entity);
  const open = (id) => openEntity(doc, page, id);
  const link = (id, label) => (
    <li key={id + label}>
      <a onClick={() => open(id)} style={{ color: DIMENSIONS[dimOf(id)].color }}>{name(id)}</a>
      {label && label !== FROM && <span className="muted"> · {label}</span>}
    </li>
  );
  const described = entityDocs(entity);
  // Labels: the diagram's, plus any still only on the page (older board notes). A save writes the diagram, then the page.
  const labels = [...new Set([...(typeof entry === 'object' ? entry?.tags ?? [] : []), ...labelsOf(node ?? {})])];
  const saveLabels = (next) => {
    edit.field(entity, 'tags', next);
    return node?.page ? api.saveTags(entity, next) : undefined;
  };
  const head = (
    <>
      <div className="badge" style={{ background: title !== undefined ? DIMENSIONS.note.color : DIMENSIONS[dim].color }}>
        {title !== undefined ? (page.board ? 'WIP note' : 'Note') : DIMENSIONS[dim].label}
      </div>
      {title !== undefined && editable ? <NoteTitle key={entity} title={title} onRename={(t) => api.rename(entity, t)} /> : <h2>{title ?? entity}</h2>}
      {linear && <Status linear={linear} state={stateOf({ linear }, issues)} link />}
      {onFlow && (
        <div className="flow-buttons">
          <button className="focus-toggle" title="This node with what leads to it and what it leads to" onClick={() => onFlow(entity)}>⇄ Flow</button>
        </div>
      )}
    </>
  );
  const fields = (
    <>
      {editable && <EntityEditor key={`${entity}#${edit.restored}`} id={entity} edit={edit} labels={labels} onLabels={saveLabels} />}
      {edit && !editable && (
        <p className="muted">
          Declared in another diagram, edit it there.{' '}
          <DeleteButton id={entity} edit={edit}>Remove from this diagram</DeleteButton>
        </p>
      )}
      {described.length === 0 && !editable && <p>⚠ Not documented yet.</p>}
      {editable && COMMAND_FIELDS[dim] && (
        <label className="diagram-editor">{COMMAND_FIELDS[dim].label}
          <textarea key={entity} rows={4} defaultValue={entry?.[COMMAND_FIELDS[dim].field] ?? ''}
            onBlur={(e) => edit.field(entity, COMMAND_FIELDS[dim].field, e.target.value.trim())} />
        </label>
      )}
    </>
  );
  const nav = (
    <>
      {edit && <PagesOf doc={doc} page={page} id={entity} edit={edit} />}
      {editable && onMove && boards.length > 0 && (
        <p className="pages-of muted">
          <select className="focus-toggle" value="" onChange={(e) => {
            const to = boards.find((x) => x.file === e.target.value);
            const linked = out.length + inc.length ? `\nIts arrows to nodes on this board are removed.` : '';
            if (to && confirm(`Move "${name(entity)}" to ${to.title}?${linked}`)) onMove(to.file).catch((err) => setMoveError(err.message));
          }}>
            <option value="">↪ Move to board…</option>
            {boards.map((x) => <option key={x.file} value={x.file}>{x.title}</option>)}
          </select>
          {moveError && <span className="board-error"> {moveError}</span>}
        </p>
      )}
      {out.length > 0 && <><h3>Uses ↗</h3><ul>{out.map(([, b, l]) => link(b, l))}</ul></>}
      {inc.length > 0 && <><h3>Used by ↙</h3><ul>{inc.map(([a, , l]) => link(a, l))}</ul></>}
      <h3>Appears in</h3>
      <ul>
        {appearances(entity).map(({ doc: d, page: p }) => (
          <li key={`${d.id}/${p.id}`}>
            <a className={p === page ? 'current' : ''} onClick={() => go(d.id, p.id, entity)}>{p.title}</a>
            <span className="muted"> · {d.title} › {p.section}</span>
          </li>
        ))}
      </ul>
    </>
  );
  const pageBody = editable && <PageBody note={{ id: entity, ...node }} onSaveBody={api.saveBody} isRef={isRef} colorOf={colorOf} onRef={open} />;
  const sessions = editable && <Sessions note={{ id: entity, title: title ?? entity, ...node }} file={doc.file} onChanged={api.reload} pinned={former && [former.id]}
    indexIn={wide ? turnSlot : null} onAppend={(text) => api.saveBody(entity, node?.body?.trim() ? `${node.body.trimEnd()}\n\n${text}\n` : `${text}\n`)} />;
  const docsOf = <EntityDocs described={described} skip={editable ? edit.file : undefined} />;
  return wide ? (
    <aside className="panel note-wide">
      <div className="note-side">{fields}{nav}</div>
      <div className="note-main">
        {head}
        {editable && (
          <div className="menu panel-menu">
            {[['sessions', '🤖 Agent sessions'], ['page', '📄 Page']].map(([t, label]) => (
              <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{label}</button>
            ))}
          </div>
        )}
        {tab === 'page' ? pageBody : sessions}
        {docsOf}
      </div>
      <div className="note-turns" ref={setTurnSlot} />
    </aside>
  ) : (
    <aside className="panel">
      {head}{fields}
      {editable && <h3>Page</h3>}
      {pageBody}{sessions}{docsOf}{nav}
    </aside>
  );
}

// A boolean kept in localStorage; storage may be unavailable (private window), then it is per page load.
// initial: the value to open with instead of the stored one.
function useFold(key, initial) {
  const [on, setOn] = useState(() => {
    if (initial !== undefined) return initial;
    try {
      return localStorage.getItem(key) === '1';
    } catch {
      return false;
    }
  });
  const set = (next) => setOn((v) => {
    const value = typeof next === 'function' ? next(v) : next;
    try {
      localStorage.setItem(key, value ? '1' : '0');
    } catch {}
    return value;
  });
  return [on, () => set((v) => !v), set];
}

// Grid columns: folded sides shrink to a strip; the WIP board widens the sidebar (Linear list). The panel is one width everywhere.
// The right panel is wide on purpose: note editor and Claude chat, entity docs with column tables.
const FOLDED_W = '36px';
const [SIDE_MIN, SIDE_MAX] = [180, 640];
// Sidebar menu options: [key, icon, label]. Pinned: docs/pinned.json; History: the timeline (Sessions.jsx); Linear: the current cycle.
const HOVER_OPEN_MS = 1000;
const PINNED = 'http://127.0.0.1:5182/pinned';
const MENUS = [['pinned', '📌', 'Pinned'], ['history', '✍️', 'History'], ['browse', '☰', 'Browse'], ['linear', '◷', 'Linear']];

// Full screen keeps the sidebar and drops the canvas: sidebar, then the panel.
// sideW: the width dragged on the sidebar's edge, one for every menu; null keeps the defaults (wide menus 380px).
// Always three tracks of lengths (sidebar, canvas, panel), so styles.css can animate every change between them.
const columnsOf = ({ focus, folded, panelFolded, panelMax, wide, sideW }) => {
  const side = folded ? FOLDED_W : sideW ? `${sideW}px` : wide ? '380px' : '240px';
  if (focus) return '0px minmax(0, 1fr) 0px';
  return [side, 'minmax(0, 1fr)', panelMax ? `calc(100% - ${side})` : panelFolded ? FOLDED_W : '680px'].join(' ');
};

// A timeline or pinned entry as a miniature: a node's card (kind colour, title, text, diagram) when the entry points at
// one in a diagram, else its title and URL. 💬 marks a conversation.
function EntryCard({ e }) {
  const [, docId, , id] = decodeURIComponent(e.href.split('#')[1] ?? '').split('/');
  const d = e.href.startsWith('/diagrams/') && docs.find((x) => x.id === docId);
  const v = d && id ? d.raw?.entities?.[id] : undefined;
  if (v === undefined) return <div className="history-url">{e.session && '💬 '}{e.title}<span className="muted">{e.href}</span></div>;
  const text = typeof v === 'string' ? v : v?.text;
  // A WIP board note's id says nothing of its kind: badged as the note panel does.
  const [label, color] = d.pages.some((p) => p.board) ? ['WIP note', 'var(--color-dark-green-600)'] : [DIMENSIONS[dimOf(id)].label, colorOf(id)];
  return (
    <div className="history-card" style={{ borderLeftColor: color }}>
      <div><span className="badge" style={{ background: color }}>{label}</span>{e.session && ' 💬'}</div>
      <strong>{v?.title ?? id}</strong>
      {text && <p>{text.length > 90 ? `${text.slice(0, 90)}…` : text}</p>}
      <span className="muted">{d.title}</span>
    </div>
  );
}

// The timeline, newest first. A click goes there.
function History({ timeline }) {
  if (!timeline.list.length) return <p className="muted">Nothing yet: nodes you open and agent conversations show here.</p>;
  return (
    <ul className="history">
      {timeline.list.map((e, i) => (
        <li key={keyOf(e)} className={i === timeline.at ? 'current' : ''} title={e.href} onClick={() => openEntry(e)}>
          <EntryCard e={e} />
        </li>
      ))}
    </ul>
  );
}

// docs/pinned.json through the bridge, newest pin first. A click goes there; 📌 on the panel pins or unpins.
function Pinned({ pinned, here }) {
  if (!pinned) return <p className="muted">Pins need the local bridge (npm run dev).</p>;
  if (!pinned.length) return <p className="muted">Nothing pinned: 📌 on a node's panel pins it here.</p>;
  return (
    <ul className="history">
      {[...pinned].reverse().map((p) => (
        <li key={p.id} className={p.id === here ? 'current' : ''} title={`${p.id} · pinned ${new Date(p.pinned_at).toLocaleString()}`}
          onClick={() => (location.href = p.id)}>
          <EntryCard e={{ href: p.id, title: p.id }} />
        </li>
      ))}
    </ul>
  );
}

function App() {
  const [route, setRoute] = useState(parseHash);
  const [hidden, setHidden] = useState(new Set());
  const [focus, setFocus] = useState(false);
  // Each side folds on its own (Focus hides both). Remembered per browser.
  // The open sidebar menu ('browse' | 'linear'), '' when folded. Remembered per browser.
  const [menu, setMenuState] = useState(() => {
    try {
      return localStorage.getItem('sidebar-menu') ?? 'browse';
    } catch {
      return 'browse';
    }
  });
  const setMenu = (m) => {
    setMenuState(m);
    try {
      localStorage.setItem('sidebar-menu', m);
    } catch {}
  };
  const folded = !menu;
  // Sidebar width dragged on its edge (px), remembered per browser; null: the default widths. Double click resets it.
  const [sideW, setSideWState] = useState(() => {
    try {
      return Number(localStorage.getItem('sidebar-width')) || null;
    } catch {
      return null;
    }
  });
  const setSideW = (w) => {
    setSideWState(w);
    try {
      w ? localStorage.setItem('sidebar-width', w) : localStorage.removeItem('sidebar-width');
    } catch {}
  };
  // Pointer capture keeps the drag on the handle while the pointer crosses the canvas.
  const dragSide = (e) => {
    const el = e.currentTarget;
    const left = el.parentElement.getBoundingClientRect().left;
    el.setPointerCapture(e.pointerId);
    el.parentElement.classList.add('resizing'); // no column animation while dragging
    const move = (m) => setSideW(Math.round(Math.min(SIDE_MAX, Math.max(SIDE_MIN, m.clientX - left))));
    el.addEventListener('pointermove', move);
    el.addEventListener('lostpointercapture', () => {
      el.removeEventListener('pointermove', move);
      el.parentElement.classList.remove('resizing');
    }, { once: true });
  };
  const hoverOpen = useRef(null);
  // Opens folded unless the URL names a node (as the effect below keeps it): the canvas has its final width
  // when React Flow first fits the view, which it does once.
  const [panelFolded, foldPanel, setPanelFolded] = useFold('panel-folded', !parseHash().entity);
  // ⛶ Full screen panel: the panel alone, its content centered (node, relation or agent chat). Esc leaves it.
  const [panelMax, setPanelMax] = useState(false);
  useEffect(() => {
    if (!panelMax) return;
    const esc = (e) => e.key === 'Escape' && !e.target.closest('input, textarea, select') && setPanelMax(false);
    addEventListener('keydown', esc);
    return () => removeEventListener('keydown', esc);
  }, [panelMax]);
  // ↑ / ↓ in the panel (or with nothing focused) open the previous / next entry of the sidebar's open list
  // (History or Pinned) instead of scrolling. Not while typing in a field.
  useEffect(() => {
    const step = (e) => {
      if ((e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.target !== document.body && !e.target.closest?.('.panel')) return;
      if (e.target.closest?.('input, textarea, select, [contenteditable]')) return;
      const items = [...document.querySelectorAll('nav.sidebar > ul.history > li')];
      if (!items.length) return;
      e.preventDefault();
      const at = items.findIndex((li) => li.classList.contains('current'));
      const to = items[at < 0 ? 0 : Math.min(items.length - 1, Math.max(0, at + (e.key === 'ArrowDown' ? 1 : -1)))];
      if (to === items[at]) return;
      to.click();
      to.scrollIntoView({ block: 'nearest' });
    };
    addEventListener('keydown', step);
    return () => removeEventListener('keydown', step);
  }, []);
  // Clicking a node (board note or diagram card) brings a folded panel back, even when that node is already
  // selected and the route does not change. A node's own buttons and handles (✕, +, →) leave it folded.
  // An edge selects its relation but leaves a folded panel folded: « opens it, ready to edit.
  const showPanelOnNode = (e) => {
    if (!e.target.closest('.react-flow__node') || e.target.closest('button, .react-flow__handle')) return;
    if (panelFolded) setPanelFolded(false);
  };
  // Linear cycle issues from the sidebar; the canvas registers its add-note function here.
  const [issues, setIssues] = useState(null);
  const apiRef = useRef(null);
  // The node pages of the open diagram (note-pages.mjs): note id → { body, page, sessions, tags }. Read with the file.
  const [pages, setPages] = useState({});
  const pagesFile = useRef(null);
  useEffect(() => {
    const onHash = () => setRoute(parseHash());
    addEventListener('hashchange', onHash);
    return () => removeEventListener('hashchange', onHash);
  }, []);

  // _sdd.json docs: the bundle holds the build-time copy; the bridge serves the file as saved now (edits, agents,
  // an editor). Read on load and on focus, like the WIP board. No bridge: the bundled copy stays, read-only.
  const [saveError, setSaveError] = useState(null);
  const refresh = () => {
    relations = buildRelations();
    registerKinds();
    setRoute(parseHash());
  };
  // Saves still in flight: a read then could return the file before them and undo an edit on screen
  // (closing a prompt() or confirm() refocuses the window, which reads).
  const saving = useRef(0);
  // The same read, for node agents: the agent edits the file, the diagram follows when a run ends.
  const pullRef = useRef(null);
  // Undo/redo stack per diagram file: { past: [raw…], future: [raw…] }. Only the JSON: a request already sent
  // elsewhere is not undone. A change from outside (agent, editor) empties the stack, since restoring an older
  // snapshot would also wipe that change.
  const history = useRef(new Map());
  const historyOf = (file) => {
    if (!history.current.has(file)) history.current.set(file, { past: [], future: [] });
    return history.current.get(file);
  };
  useEffect(() => {
    const pull = pullRef.current = () => {
      if (saving.current) return;
      return Promise.all(docs.filter((d) => d.file).map((d) => loadDiagram(d.file).then((raw) => {
        if (saving.current || JSON.stringify(raw) === JSON.stringify(docs.find((x) => x.file === d.file)?.raw)) return false;
        replaceDiagram(d.file, raw);
        history.current.delete(d.file);
        return true;
      })))
        .then((changed) => {
          setSaveError(null);
          if (changed.some(Boolean)) refresh();
        }, () => setSaveError('Read-only: editing needs the local bridge (npm run dev).'));
    };
    pull();
    addEventListener('focus', pull);
    return () => removeEventListener('focus', pull);
  }, []);

  const { doc, page, entity } = route;
  const loadPages = () => {
    const file = doc.file;
    pagesFile.current = file;
    if (!file) return Promise.resolve(setPages({}));
    return fetch(`${WIP}/pages?file=${encodeURIComponent(file)}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`bridge answered ${r.status}`))))
      .then((b) => pagesFile.current === file && setPages(b.pages), () => {});
  };
  useEffect(() => {
    loadPages();
    addEventListener('focus', loadPages);
    return () => removeEventListener('focus', loadPages);
  }, [doc.file]); // eslint-disable-line react-hooks/exhaustive-deps
  // Writes to a note's page (/wip/body, /wip/tags, /wip/title), with its diagram file.
  const putPage = (path, body) => fetch(`${WIP}/${path}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, file: doc.file }),
  }).then((r) => (r.ok ? (r.status === 204 ? null : r.json()) : r.text().then((t) => Promise.reject(new Error(t || (r.status === 404
    ? 'The bridge predates this route: restart npm run dev.' : `save failed: ${r.status}`))))));
  // The timeline (Sessions.jsx): every node shown in the panel is a visit. Listed in the sidebar's History, and
  // stepped through by the agent drawer's ‹ ›.
  const timeline = useTimeline();
  // docs/pinned.json (Pinned menu, 📌 on the panel); null without the bridge.
  const [pinned, setPinned] = useState(null);
  useEffect(() => {
    fetch(PINNED).then((r) => (r.ok ? r.json() : null)).then(setPinned, () => {});
  }, []);
  const here = location.pathname + location.hash;
  const isPinned = !!pinned?.some((p) => p.id === here);
  const togglePin = () => fetch(PINNED, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: here }) })
    .then((r) => (r.ok ? r.json() : r.text().then((t) => Promise.reject(new Error(t || `pin failed: ${r.status}`)))))
    .then(setPinned, (e) => setSaveError(e.message));
  useEffect(() => {
    if (panelFolded || !entity || entity.includes('~')) return;
    const e = doc.raw?.entities?.[entity];
    rememberVisit(location.pathname + location.hash, `${typeof e === 'object' && e?.title ? e.title : entity} · ${doc.title}`);
  }, [panelFolded, doc.id, page.id, entity]); // eslint-disable-line react-hooks/exhaustive-deps
  // A route without a node (a page, or a former orchestrator's diagram reached from the history) has nothing to show
  // in full screen: back to the diagram. Only on a route change, so ⛶ itself still opens.
  useEffect(() => {
    if (!entity) setPanelMax(false);
  }, [doc.id, page.id, entity]);
  // Landing on a diagram page shows the canvas: the panel opens only for a node named in the URL, or on a click.
  useEffect(() => {
    setPanelFolded(!entity);
  }, [doc.id, page.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // The node whose flow modal is open (FlowModal), or null.
  const [flow, setFlow] = useState(null);
  const [resume, setResume] = useState(false);
  const [moving, setMoving] = useState(false);
  // A zoom asked from outside the canvas (a pick in the flow modal), consumed by Diagram.
  const [zoomTo, setZoomTo] = useState(null);
  // Diagram search (header input); cleared when the page changes.
  const [query, setQuery] = useState('');
  // Kept from one WIP board to another, so a cross-board hit opens with the same search.
  useEffect(() => {
    if (!page.board) setQuery('');
  }, [doc.id, page.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // Browser tab: the open diagram's title in place of Hugo's "Diagrams", keeping the site name after it.
  useEffect(() => {
    document.title = `${doc.title} – ${SITE_TITLE}`;
  }, [doc.title]);
  // Every change is applied at once, then written; a failed write shows in the toolbar and the next load restores the file.
  // record: false for undo/redo themselves, which move snapshots between the two stacks.
  const commit = (raw, then, { record = true } = {}) => {
    if (record) {
      const h = historyOf(doc.file);
      h.past = [...h.past, doc.raw].slice(-HISTORY_LIMIT);
      h.future = [];
    }
    replaceDiagram(doc.file, raw);
    refresh();
    then?.();
    saving.current++;
    saveDiagram(doc.file, raw)
      .then(() => setSaveError(null), (e) => setSaveError(`${e.message}. Not saved: editing needs npm run dev.`))
      .finally(() => saving.current--);
  };
  const h = doc.file ? historyOf(doc.file) : { past: [], future: [] };
  // Bumped by undo/redo: the node form remounts with the restored text instead of keeping (and re-saving) the undone one.
  const restored = useRef(0);
  const undo = () => {
    if (!h.past.length) return;
    restored.current++;
    h.future = [doc.raw, ...h.future];
    commit(h.past.at(-1), undefined, { record: false });
    h.past = h.past.slice(0, -1);
  };
  const redo = () => {
    if (!h.future.length) return;
    restored.current++;
    h.past = [...h.past, doc.raw];
    commit(h.future[0], undefined, { record: false });
    h.future = h.future.slice(1);
  };
  // ⌘Z / Ctrl+Z undoes, ⇧⌘Z / Ctrl+Y redoes; not while typing in a field, which keeps its own text undo.
  const undoRedo = useRef();
  undoRedo.current = { undo, redo };
  useEffect(() => {
    const keys = (e) => {
      if (!undoRedo.current || !(e.metaKey || e.ctrlKey) || e.altKey || e.target.closest?.('input, textarea, select, [contenteditable]')) return;
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) undoRedo.current.undo();
      else if ((k === 'z' && e.shiftKey) || k === 'y') undoRedo.current.redo();
      else return;
      e.preventDefault();
    };
    addEventListener('keydown', keys);
    return () => removeEventListener('keydown', keys);
  }, []);
  const edit = doc.file && {
    file: doc.file,
    raw: doc.raw,
    restored: restored.current,
    error: saveError,
    move: (moves) => commit(ops.move(doc.raw, page.id, moves)),
    relayout: (moves) => commit(ops.relayout(doc.raw, page.id, moves)),
    nest: (child, parent) => commit(ops.nest(doc.raw, page.id, child, parent)),
    unnest: (child, parent, pos) => commit(ops.unnest(doc.raw, page.id, child, parent, pos)),
    add: (kind, pos) => {
      const { raw, id } = ops.add(doc.raw, page.id, kind, pos);
      commit(raw, () => go(doc.id, page.id, id));
    },
    // A renamed node takes its page along (/wip/rename): it is found by its id.
    save: (id, to, value) => commit(ops.rename(ops.describe(doc.raw, id, value), id, to), () => {
      if (to === id) return;
      go(doc.id, page.id, to);
      putPage('rename', { from: id, to }).then(loadPages, (e) => setSaveError(e.message));
    }),
    put: (id, value, pos) => commit(ops.put(doc.raw, page.id, id, value, pos), () => go(doc.id, page.id, id)),
    // A child note under `parent`, linked to it by a FROM relation (the board's +).
    addChild: (parent, pos) => {
      const { raw, id } = ops.add(doc.raw, page.id, 'NOTE', pos);
      commit(ops.link(raw, [parent, id, FROM]), () => go(doc.id, page.id, id));
    },
    area: (id, patch) => commit(ops.area(doc.raw, page.id, id, patch)),
    // An area moved to pos with the cards it carries (moves).
    areaMove: (id, pos, moves) => commit(ops.move(ops.area(doc.raw, page.id, id, { x: Math.round(pos.x), y: Math.round(pos.y) }), page.id, moves)),
    remove: (id) => commit(ops.remove(doc.raw, id), () => go(doc.id, page.id)),
    hide: (id) => commit(ops.hide(doc.raw, page.id, id), () => go(doc.id, page.id)),
    pageTitle: page.title,
    // Onto another page of this file; the glob test says whether the page's pattern already covers it.
    show: (pageId, id) => {
      const p = doc.raw.pages?.find((x) => x.id === pageId);
      const matches = typeof p?.entities === 'string' && diagramDoc(doc.file, { ...doc.raw, pages: [{ ...p, exclude: [], include: [] }] }).pages[0].entities.includes(id);
      commit(ops.show(doc.raw, pageId, id, matches));
    },
    field: (id, key, value) => commit(ops.field(doc.raw, id, key, value)),
    link: (rel) => commit(ops.link(doc.raw, rel)),
    unlink: (rel) => commit(ops.unlink(doc.raw, rel)),
    relabel: (rel, label) => commit(ops.relabel(doc.raw, rel, label)),
    side: (rel, end, side) => commit(ops.side(doc.raw, page.id, rel, end, side)),
    retitle: (title) => commit(ops.retitle(doc.raw, page.id, title)),
    resection: (from, to) => commit(ops.resection(doc.raw, from, to)),
    place: (section, after) => commit(ops.place(doc.raw, page.id, section, after)),
  };
  // Notes of this file (all entities on a board; titled ones elsewhere): Linear ids already on the board.
  const notes = doc.file ? notesOf(doc.raw, pages, page.board) : [];
  // What the panel writes to a node's page (title copy, body, labels copy); the diagram side goes through edit.
  const noteApi = {
    rename: (id, title) => {
      edit.field(id, 'title', title);
      putPage('title', { id, title }).catch((e) => setSaveError(e.message));
    },
    saveBody: (id, body) => putPage('body', { id, body }).then(({ page: url }) => setPages((p) => ({ ...p, [id]: { ...p[id], body, page: url } }))),
    saveTags: (id, tags) => putPage('tags', { id, tags }).then(({ tags: saved }) => setPages((p) => ({ ...p, [id]: { ...p[id], tags: saved } }))),
    reload: () => Promise.all([loadPages(), pullRef.current?.()]),
  };
  // Filled by layouts/diagrams.html from the reactflow-* front matter; absent under `npm run dev:diagrams`.
  const home = window.reactflowHomes?.[doc.id];
  const i = doc.pages.indexOf(page);
  const [prev, next] = [doc.pages[i - 1], doc.pages[i + 1]];
  const openMenu = (m) => {
    clearTimeout(hoverOpen.current);
    setMenu(m);
  };
  // Ctrl+P / H / B / L open or fold Pinned, History, Browse, Linear. Ctrl only: ⌘P etc. keep the browser's meaning.
  useEffect(() => {
    const keys = (e) => {
      if (!e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.target.closest?.('input, textarea, select, [contenteditable]')) return;
      const m = { p: 'pinned', h: 'history', b: 'browse', l: 'linear' }[e.key.toLowerCase()];
      if (!m) return;
      e.preventDefault();
      setMenu(menu === m ? '' : m);
    };
    addEventListener('keydown', keys);
    return () => removeEventListener('keydown', keys);
  }, [menu]);
  const wide = ['linear', 'history', 'pinned'].includes(menu);
  const toggle = (d) => setHidden((h) => {
    const n = new Set(h);
    n.has(d) ? n.delete(d) : n.add(d);
    return n;
  });

  return (
    <div className={['layout', focus && 'focus', folded && 'folded', panelFolded && 'panel-folded', panelMax && 'panel-max'].filter(Boolean).join(' ')}
      style={{ gridTemplateColumns: columnsOf({ focus, folded, panelFolded, panelMax, wide, sideW }) }}>
      <button className={`fold-toggle panel-pin${isPinned ? ' on' : ''}`} title={isPinned ? 'Unpin this node' : 'Pin this node'}
        onClick={togglePin} disabled={!pinned}>📌</button>
      <button className="fold-toggle panel-max-toggle" title="Full screen panel"
        onClick={() => {
          setPanelMax(true);
          setMenu(''); // the sidebar stays, folded
          setPanelFolded(false);
        }}>⛶</button>
      {/* In full screen, » leaves it and folds the panel: back to the canvas. Esc leaves it with the side panel open. */}
      <button className="fold-toggle panel-fold" title={panelMax ? 'Exit full screen and fold panel' : panelFolded ? 'Unfold panel' : 'Fold panel'}
        onClick={panelMax ? () => {
          setPanelMax(false);
          setPanelFolded(true);
        } : foldPanel}>
        {panelFolded ? '«' : '»'}
      </button>
      {!folded && !focus && (
        <div className="sidebar-resize" title="Drag to resize · double click resets" onPointerDown={dragSide} onDoubleClick={() => setSideW(null)}
          style={{ left: (sideW ?? (wide ? 380 : 240)) - 3 }} />
      )}
      <nav className="sidebar">
        <div className="menu">
          {MENUS.map(([m, icon, label]) => (
            <button key={m} className={menu === m ? 'on' : ''} title={label} onClick={() => openMenu(m)}
              // Folded, resting the pointer 1s on an option opens it; leaving before cancels.
              onMouseEnter={() => folded && (hoverOpen.current = setTimeout(() => openMenu(m), HOVER_OPEN_MS))}
              onMouseLeave={() => clearTimeout(hoverOpen.current)}>
              {icon}{!folded && ` ${label}`}
            </button>
          ))}
          {!folded && <button className="fold" title="Fold menu" onClick={() => setMenu('')}>‹</button>}
        </div>
        {menu === 'pinned' && <Pinned pinned={pinned} here={here} />}
        {menu === 'history' && <History timeline={timeline} />}
        {menu === 'browse' && (
          <>
            {home && <a className="back" href={home}>← Docs</a>}
            <h1>{doc.title}</h1>
            <DiagramTree route={route} />
            {!page.board && (
              <details className="tree">
                <summary className="section">Dimensions{hidden.size ? ` (${hidden.size} hidden)` : ''}</summary>
                {/* All on / all off. Half-checked when only some are hidden; a click then shows them all. */}
                <label className="dim all">
                  <input type="checkbox" checked={hidden.size === 0}
                    ref={(el) => el && (el.indeterminate = hidden.size > 0 && hidden.size < Object.keys(DIMENSIONS).length)}
                    onChange={() => setHidden(hidden.size === 0 ? new Set(Object.keys(DIMENSIONS)) : new Set())} />
                  {hidden.size === 0 ? 'Unmark all' : 'Mark all'}
                </label>
                {Object.entries(DIMENSIONS).map(([d, { label, color }]) => (
                  <label key={d} className="dim">
                    <input type="checkbox" checked={!hidden.has(d)} onChange={() => toggle(d)} />
                    <span className="swatch" style={{ background: color }} /> {label}
                  </label>
                ))}
              </details>
            )}
          </>
        )}
        {/* Mounted even when hidden: notes read their live status from these issues. */}
        {doc.file && (
          <div hidden={menu !== 'linear'}>
            <CycleIssues onIssues={setIssues} onAdd={(i) => apiRef.current?.addIssue(i)}
              onBoard={new Set(notes.map((n) => n.linear?.id).filter(Boolean))} />
          </div>
        )}
      </nav>
      <main>
        <header>
          <button className="focus-toggle" onClick={() => setFocus(!focus)}>{focus ? '⇤ Panels' : '⤢ Focus'}</button>
          {doc.file && (
            <span className="undo-redo">
              <button className="focus-toggle" title={`Undo (⌘Z) · ${h.past.length}`} onClick={undo} disabled={!h.past.length}>↶</button>
              <button className="focus-toggle" title={`Redo (⇧⌘Z) · ${h.future.length}`} onClick={redo} disabled={!h.future.length}>↷</button>
            </span>
          )}
          {!page.sequence && (
            <span className="diagram-search-box">
              <input type="search" className="diagram-search" placeholder={page.board ? '🔍 Search all WIP boards…' : '🔍 Search nodes…'} value={query}
                onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setQuery('')} />
              {page.board && <BoardHits query={query} go={go} />}
            </span>
          )}
          {doc.file && !page.board && <button className="focus-toggle resume-button" onClick={() => setResume(true)}>📝 Make Resume</button>}
          {edit && !page.board ? (
            <>
              {/* Click the section or the title to rename it (Enter saves, Esc cancels); a section rename moves all its pages. */}
              <div className="eyebrow">{doc.title} › <Editable key={`s/${page.section}`} value={page.section} onSave={(to) => edit.resection(page.section, to)} />
                <button className="move-page" title="Move this page to another section or position" onClick={() => setMoving(true)}>⇄ Move page</button></div>
              <h2><Editable key={`t/${page.id}`} value={page.title} onSave={edit.retitle} /></h2>
              {moving && <MovePage doc={doc} page={page} onMove={edit.place} onClose={() => setMoving(false)} />}
            </>
          ) : (
            <>
              <div className="eyebrow">{doc.title} › {page.section}</div>
              <h2>{page.title}</h2>
            </>
          )}
        </header>
        <div className="canvas" onClickCapture={showPanelOnNode}>
          {page.sequence ? (
            <Sequence doc={doc} page={page} entity={entity} hidden={hidden} />
          ) : (
            <ReactFlowProvider>
              <Diagram key={`${doc.id}/${page.id}`} doc={doc} page={page} entity={entity} hidden={hidden} edit={edit} zoomTo={zoomTo} query={query}
                pages={pages} issues={issues} apiRef={apiRef} />
            </ReactFlowProvider>
          )}
        </div>
        <footer>
          {prev ? <a onClick={() => go(doc.id, prev.id)}>← {prev.title}</a> : <span />}
          {next && <a onClick={() => go(doc.id, next.id)}>{next.title} →</a>}
        </footer>
      </main>
      <Panel doc={doc} page={page} entity={entity} edit={edit} onFlow={setFlow} node={pages[entity]} api={noteApi} issues={issues} wide={panelMax}
        // Moving between boards is for board nodes only (the bridge moves the page between board folders).
        boards={page.board ? docs.filter((d) => d !== doc && d.pages.some((p) => p.board)) : []}
        // The node leaves this board: stay here, reloaded, with nothing selected.
        onMove={page.board ? (to) => moveNote(entity, to).then(() => {
          go(doc.id, page.id);
          return noteApi.reload();
        }) : undefined} />
      {resume && (
        <ResumeModal key={`${doc.id}/${page.id}`} title={page.title} ids={[...new Set(pageGraph(page).nodes.map((n) => n.ref ?? n.id))]}
          docsOf={entityDocs} relations={relations} colorOf={colorOf} onClose={() => setResume(false)} />
      )}
      {flow && (
        <FlowModal doc={doc} id={flow} hidden={hidden} onClose={() => setFlow(null)}
          onPick={(id) => {
            // A pick leaves the modal for the node itself: zoomed on the main diagram, its panel open.
            setFlow(null);
            setPanelFolded(false);
            setZoomTo({ id });
            openEntity(doc, page, id);
          }} />
      )}
    </div>
  );
}

createRoot(document.getElementById('root')).render(<App />);


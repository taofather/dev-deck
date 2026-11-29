import { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ReactFlow, ReactFlowProvider, Background, Controls, MiniMap, Handle, Position, MarkerType, useReactFlow, useNodesState, useConnection, useUpdateNodeInternals, Panel as FlowPanel } from '@xyflow/react';
import dagre from '@dagrejs/dagre';
import '@xyflow/react/dist/style.css';
import '../docs/assets/custom.css';
import './styles.css';

import { docs, replaceSdd, sddDoc } from './content/index.js';
import { ID, NEST_LABEL, NEW_KINDS, OUTCOME_POINTERS, SIDES, cleanActions, cleanCharacterIds, cleanPlayers, isUml, loadNarrativeBlocks, loadParticipants, setBlockActive, loadPlayerActions, loadSdd, nextSide, ops, prefixOf, saveSdd, statusesOf, titleOf } from './DiagramEditor.js';

const POSITIONS = { right: Position.Right, bottom: Position.Bottom, left: Position.Left, top: Position.Top };
import { KeyValues, Labels, Stickies, useDark } from './Board.jsx';
import { Orchestrator } from './Orchestrator.jsx';
import { EntityDocs, ResumeModal } from './Resume.jsx';

// A base URL from .env (injected by vite.config.js define), without trailing slashes. Never defaulted: unset → throw.
const requireEnvUrl = (name, value) => {
  if (!value) throw new Error(`${name} is not set: add it to the deck's .env and restart npm run dev.`);
  return value.replace(/\/+$/, '');
};

// Liber Daemonum graph dimensions and prefixes
const DIMENSIONS = {
  chapter: { label: 'Chapter', color: '#e63946', prefixes: ['chapter'] },
  situation: { label: 'Situation', color: '#e76f51', prefixes: ['situation'] },
  narrativeBlock: { label: 'Narrative Block', color: '#3a86ff', prefixes: ['narrativeBlock'] },
  playerAction: { label: 'Player Action', color: '#06d6a0', prefixes: ['playerAction'] },
  actionSelection: { label: 'Action Selection', color: '#f77f00', prefixes: ['actionSelection'] },
  turn: { label: 'Turn', color: '#8338ec', prefixes: ['turn'] },
  custom: { label: 'Custom', color: '#457b9d', prefixes: ['custom'] },
  intention: { label: 'Intention', color: '#fb8500', prefixes: ['intention'] },
  demiurge: { label: 'Demiurge', color: '#6a0dad', prefixes: ['demiurge'] },
  cosmicStatistic: { label: 'Cosmic Statistic', color: '#7209b7', prefixes: ['cosmicStatistic'] },
  character: { label: 'Character', color: '#1d3557', prefixes: ['character'] },
  location: { label: 'Location', color: '#2a9d8f', prefixes: ['location'] },
  item: { label: 'Item', color: '#d4a373', prefixes: ['item'] },
  step: { label: 'Entity', color: '#56616e', prefixes: [] },
};

const dimOf = (id) => {
  const prefix = id?.split(/[.-]/)[0];
  return Object.keys(DIMENSIONS).find((d) => DIMENSIONS[d].prefixes.includes(prefix)) ?? 'step';
};
const isRef = (id) => dimOf(id) !== 'step';
const colorOf = (id) => DIMENSIONS[dimOf(id)]?.color ?? '#56616e';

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
// Cards with columns grow one row per column; must match .card-cols in styles.css.
const ROW_H = 17;
// UML entities (_sdd.json `type: "uml"`) list `properties`, drawn like `columns`.
const colsOf = (id) => entityDocs(id).map((e) => e.columns ?? e.properties).find(Boolean);
const umlOf = (id) => entityDocs(id).some((e) => e.type === 'uml');
const methodsOf = (id) => entityDocs(id).map((e) => e.methods).find(Boolean);
const iconOf = (id) => entityDocs(id).find((e) => e.icon)?.icon;
// Key-value properties of any node: an entity's `props`, [[key, value], …], drawn as rows inside its card.
const propsOf = (id) => entityDocs(id).map((e) => e.props).find((p) => p?.length);
// Labels (post-its, like WIP board notes): an entity's `tags` in any doc, merged.
const tagsOf = (id) => [...new Set(entityDocs(id).flatMap((e) => e.tags ?? []))];
// Status LED from an entity's `status` property (TASK, ACC…; sdd-convert-skill.md), like `tags`. First match wins:
// a warning or block outranks done ("done ⚠" is yellow). Unknown words are grey; no status, no LED.
// COD's "dev" (merged, not released) is yellow; "released" is green.
const LEDS = [['red', /blocked|regressed|fail|❌/], ['yellow', /partial|review|progress|wip|doing|⚠|🟡|^dev$/],
  ['green', /published|done|met|ok|released|✅/], ['grey', /./]];
const statusOf = (id) => {
  const s = entityDocs(id).map((e) => e.status).find(Boolean);
  if (!s || typeof s !== 'string') return null;
  return { text: s, led: LEDS.find(([, re]) => re.test(s.toLowerCase()))?.[0] ?? 'grey' };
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
  return { nodes: page.nodes ?? [], edges: page.edges ?? [] };
}

// Superblocks (tracking pages, page.character, and the SUPERBLOCK_SECTIONS pages): a narrative block drawn as a bigger
// card holding its players' choices, child nodes (parentId) stacked under its header. A node belongs to the node with a
// NEST_LABEL relation to it (dragged onto it, any kind), else a choice to the narrative block linking to it ('to', or
// the older 'tria'). No nesting in depth: a node holding others stays a superblock, not a child. The children move
// with the block; dragged on their own they snap back, or leave it (Diagram's drop menu); their positions are ignored.
const SUPERBLOCK_SECTIONS = new Set(['Capítols']);
const SB_PAD = 12;
const SB_GAP = 8;
const SB_W = NODE_W + 2 * SB_PAD;
const superblocksOf = (page, nodes) => {
  if (!superblocksOn(page)) return new Map();
  const byRef = new Map(nodes.map((n) => [n.ref, n]));
  const choice = (ref) => ref?.startsWith('playerAction.');
  const parentOf = new Map();
  for (const n of nodes) {
    const from = relations.find(([a, b, l]) => b === n.ref && l === NEST_LABEL && byRef.has(a) && a !== n.ref)?.[0]
      ?? (choice(n.ref) ? relations.find(([a, b, l]) => b === n.ref && (l === 'to' || l === 'tria') && byRef.has(a) && a.startsWith('narrativeBlock.'))?.[0] : undefined);
    if (from) parentOf.set(n.id, byRef.get(from).id);
  }
  const holders = new Set(parentOf.values());
  holders.forEach((h) => parentOf.delete(h));
  return parentOf;
};
const superblocksOn = (page) => !!page.entities && (page.character != null || SUPERBLOCK_SECTIONS.has(page.section));

function layout(page) {
  const { edges: allEdges } = pageGraph(page);
  const cards = pageGraph(page).nodes.map((n) => ({ ...n, columns: colsOf(n.ref), uml: umlOf(n.ref), methods: methodsOf(n.ref), icon: n.icon ?? iconOf(n.ref), tags: tagsOf(n.ref), props: propsOf(n.ref), status: statusOf(n.ref), env: envOf(n.ref) }));
  const parentOf = superblocksOf(page, cards);
  const childrenOf = new Map();
  parentOf.forEach((p, c) => childrenOf.set(p, [...(childrenOf.get(p) ?? []), cards.find((n) => n.id === c)]));
  // A superblock's height: its card, then its choices stacked; the y of each choice inside it.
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
  // The block → choice link is the nesting itself: not drawn. Other edges of a choice start or end inside the block.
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
  nodes.forEach((n) => g.setNode(n.id, { width: sbHeight.has(n.id) ? SB_W : NODE_W, height: sbHeight.get(n.id) ?? heightOf(n) }));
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
        width: sb ? SB_W : NODE_W,
        height: sbHeight.get(n.id) ?? heightOf(n),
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
    // page.edgeType: 'step' (square), 'smoothstep' (rounded corners), 'straight' or 'default' (bezier).
    // An edge between two refs is a relation: clicking it opens #/doc/page/<from>~<to>.
    // page.sides["A~B"]: arrow ends moved off the default sides (rotated in the relation panel; Card's side handles).
    edges: edges.map(([a, b, label, dashed], i) => ({
      id: `e${i}`,
      data: { rel: relOf(a, b) },
      ...(page.sides?.[relOf(a, b)]?.from && { sourceHandle: `s-${page.sides[relOf(a, b)].from}` }),
      ...(page.sides?.[relOf(a, b)]?.to && { targetHandle: `t-${page.sides[relOf(a, b)].to}` }),
      type: page.edgeType ?? 'step',
      source: a,
      target: b,
      label,
      animated: !!dashed,
      markerEnd: { type: MarkerType.ArrowClosed },
      labelStyle: { fontFamily: 'ui-monospace, monospace', fontSize: 10 },
    })),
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
  useEffect(() => {
    if (data.editable) updateNodeInternals(id);
  }, [dragging, data.editable, id, updateNodeInternals]);
  const cls = ['card', data.kind, data.uml && 'uml', data.superblock && 'superblock', data.inner && 'inner', data.focused && 'focused', data.faded && 'faded', data.match && 'match', selected && 'selected',
    (dragging || data.linkTarget) && 'droppable', data.linkSource && 'linking'];
  return (
    <div className={cls.filter(Boolean).join(' ')} style={data.uml ? { borderColor: color } : { borderLeftColor: color }}>
      <Stickies labels={data.tags ?? []} />
      <Handle type="target" position={data.horizontal ? Position.Left : Position.Top} />
      {data.editable && dragging && <Handle id="drop" type="target" position={Position.Left} className="card-drop" isConnectableStart={false} />}
      <div className="card-label">
        {data.status && <span className={`led ${data.status.led}`} title={data.status.text} aria-label={`Status: ${data.status.text}`} />}
        <Icon icon={data.icon} />{data.label}
        {data.env && <span className={`env-badge ${data.env}`} title={`Environment: ${data.env}`}>{data.env}</span>}
      </div>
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
      {/* Hidden ends for rotated arrows (page.sides); after the defaults, which edges without a handle id take. */}
      {SIDES.map((s) => <Handle key={`s-${s}`} id={`s-${s}`} type="source" position={POSITIONS[s]} className="side-handle" isConnectable={false} />)}
      {SIDES.map((s) => <Handle key={`t-${s}`} id={`t-${s}`} type="target" position={POSITIONS[s]} className="side-handle" isConnectable={false} />)}
      {data.editable && (
        <Handle id="link" type="source" position={Position.Right} className="card-link" isConnectableEnd={false}
          title="Drag onto another node, or click and then click it"
          onClick={(e) => {
            e.stopPropagation();
            data.onStartLink();
          }}>→</Handle>
      )}
    </div>
  );
}
const Lane = ({ data }) => (
  <div className={data.focused ? 'lane focused' : 'lane'} style={data.color && { '--lane': data.color }}>
    <div className={data.ref ? 'lane-label ref' : 'lane-label'} title={data.ref}><Icon icon={data.icon} />{data.label}</div>
  </div>
);
const nodeTypes = { card: Card, lane: Lane };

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
// Called with no label for the root; each folder calls it again one level deeper.
function DiagramTree({ label, docs: inside = docs, level = 0, route }) {
  const deeper = inside.filter((d) => d.dirs.length > level);
  const here = inside.filter((d) => d.dirs.length === level);
  const children = (
    <>
      {[...new Set(deeper.map((d) => d.dirs[level]))].map((f) => (
        <DiagramTree key={f} label={f} docs={deeper.filter((d) => d.dirs[level] === f)} level={level + 1} route={route} />
      ))}
      {here.flatMap((d) => [...new Set(d.pages.map((p) => p.section))].map((s) => (
        <details key={`${d.id}/${s}`} className="tree" open={d === route.doc && route.page.section === s}>
          <summary className="section">{here.length > 1 ? `${d.title} › ${s}` : s}</summary>
          {d.pages.filter((p) => p.section === s).map((p) => (
            <a key={p.id} className={p === route.page ? 'current' : ''}
              onClick={() => go(d.id, p.id, d === route.doc ? route.entity : null)}>{p.title}</a>
          ))}
        </details>
      )))}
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

// Suggested label for a new relation, from the liber-daemonum-narrator skill (chapter, location, situation, item,
// narrativeBlock) and the labels most used in docs/el-regreso/el-regreso.json.
const LINK_LABELS = [
  [/^chapter$/, /^situation$/, 'inicia'],
  [/^chapter$/, /^location$/, 'descobreix'],
  [/^chapter$/, /^narrativeBlock$/, 'develops into'],
  [/^situation$/, /^situation$/, 'condueix a'],
  [/^situation$/, /^location$/, 'té lloc a'],
  [/^situation$/, /^narrativeBlock$/, 'develops into'],
  [/^situation$/, /^item$/, 'revela'],
  [/^item$/, /^situation$/, 'permet'],
  [/^item$/, /^narrativeBlock$/, 'develops into'],
  [/^narrativeBlock$/, /^situation$/, 'desencadena'],
  [/^narrativeBlock$/, /^narrativeBlock$/, 'condueix a'],
  [/^narrativeBlock$/, /^playerAction$/, 'tria'],
  [/^playerAction$/, /^narrativeBlock$/, 'condueix a'],
  [/^actionSelection$/, /^playerAction$/, 'option'],
  [/^character$/, /^situation$/, 'protagonitza'],
  [/^character$/, /^intention$/, 'té intenció'],
  [/^character$/, /^item$/, 'porta'],
  [/^character$/, /^playerAction$/, 'acts'],
  [/^demiurge$/, /^situation$/, 'influences'],
  [/^cosmicStatistic$/, /^(situation|character|item)$/, 'mesura'],
];
const linkLabel = (a, b) => LINK_LABELS.find(([x, y]) => x.test(a.split(/[.-]/)[0]) && y.test(b.split(/[.-]/)[0]))?.[2] ?? '';

// onPick: a click on a node calls it instead of navigating (the flow modal); the view then fits all, no zoom.
// zoomTo: { id } asks for one zoom onto that entity once the route shows it, even where clicks never zoom (editable).
// Search over a node: its id, label and, in a _sdd.json, its whole entity (text, why, tags, status, env).
const matches = (doc, n, q) => [n.data.ref, n.data.label, JSON.stringify(doc.raw?.entities?.[n.data.ref] ?? '')]
  .join(' ').toLowerCase().includes(q);

// onHover(ref, nodeElement) / onHover(null): the flow modal's tooltip.
function Diagram({ doc, page, entity, hidden, edit, onPick, onHover, zoomTo, query = '' }) {
  const base = useMemo(() => layout(page), [page]);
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
    const label = prompt(`Relation ${a} → ${b}, label:`, linkLabel(a, b));
    if (label !== null) edit.link([a, b, label.trim()]);
  };
  // Superblock pages: a node dropped onto another offers to go inside it (NEST_LABEL); a child dropped outside its
  // superblock offers to leave it, when a NEST_LABEL relation holds it (a choice held by its 'to' just snaps back).
  // offer: { x, y, text, accept, cancel } for the menu at the drop point.
  const [offer, setOffer] = useState(null);
  const snapBack = () => setMoved(base.nodes);
  const saveMoves = (list) => edit.move(list.filter((x) => x.type === 'card' && !x.parentId)
    .map((x) => ({ id: x.id, x: x.position.x, y: x.position.y })));
  const dropped = (e, n, all) => {
    const list = all?.length ? all : [n];
    if (!superblocksOn(page) || list.length > 1) return n.parentId ? snapBack() : saveMoves(list);
    const holds = base.nodes.some((x) => x.parentId === n.id);
    const target = getIntersectingNodes(n).filter((x) => x.type === 'card' && x.id !== n.id && x.id !== n.parentId && x.parentId !== n.id)
      .map((x) => (x.parentId ? base.nodes.find((p) => p.id === x.parentId) : x)).find((x) => x && x.id !== n.parentId);
    const at = { x: e.clientX, y: e.clientY };
    if (target && !holds) {
      return setOffer({
        ...at, text: `▣ Posa ${n.data.ref} dins de ${target.data.ref}`,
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
    const parentRef = refOf(n.parentId);
    if (outside && relations.some(([a, c, l]) => a === parentRef && c === n.data.ref && l === NEST_LABEL)) {
      return setOffer({
        ...at, text: `⬚ Treu ${n.data.ref} de ${parentRef}`,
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
  // ⟲ Reorganitza: the layout without saved positions (dagre, superblocks as one node), saved as the page's positions.
  const relayout = () => {
    const fresh = layout({ ...page, positions: undefined });
    edit.relayout(fresh.nodes.filter((n) => n.type === 'card' && !n.parentId).map((n) => ({ id: n.id, ...n.position })));
    // After the saved file comes back and the nodes are measured again.
    setTimeout(() => fitView({ duration: 400 }), 150);
  };
  const addAtCenter = (kind) => {
    const r = document.querySelector('.canvas').getBoundingClientRect();
    const p = screenToFlowPosition({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
    edit.add(kind, { x: p.x - NODE_W / 2, y: p.y - NODE_H / 2 });
  };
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
  const hit = (n) => !q || (n.type === 'card' && matches(doc, n, q));
  const nodes = moved.map((n) => ({
    ...n,
    // Read-only, a superblock's choices stay put: nothing would snap them back.
    ...(!edit && n.data.inner && { draggable: false }),
    data: {
      ...n.data, focused: focus.includes(n.data.ref), faded: hidden.has(n.data.dim) || !hit(n), match: !!q && hit(n),
      ...(linkable && n.type === 'card' && {
        editable: true, linkSource: linkFrom === n.id, linkTarget: !!linkFrom && linkFrom !== n.id,
        onStartLink: () => setLinkFrom((f) => (f === n.id ? null : n.id)),
      }),
    },
  }));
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
      onNodeMouseEnter={onHover && ((e, n) => n.type === 'card' && onHover(n.data.ref, e.target.closest('.react-flow__node')))}
      onNodeMouseLeave={onHover && (() => onHover(null))}
      onMoveStart={onHover && (() => onHover(null))}
      onEdgeClick={(_, e) => e.data.rel && (onPick ? setPicked((p) => (p === e.data.rel ? null : e.data.rel)) : go(doc.id, page.id, e.data.rel))}
      onPaneClick={() => (linkFrom ? setLinkFrom(null) : onPick ? setPicked(null) : go(doc.id, page.id))}
      // Links are relations, drawn on entity pages; flow pages (nodes + edges) only move.
      nodesConnectable={linkable}
      onConnect={linkable ? connect : undefined}
      connectOnClick={false}
      connectionLineStyle={{ strokeDasharray: '6 4', strokeWidth: 2 }}
      onNodeDragStop={edit ? dropped : undefined}
      // Deleting removes from the file: only through the panel's button, never a stray Backspace.
      deleteKeyCode={null}
      minZoom={0.1}
    >
      <Background gap={20} />
      {offer && (
        <div className="drop-offer" style={{ left: offer.x, top: offer.y }} role="menu">
          <button type="button" className="focus-toggle" onClick={() => { offer.accept(); setOffer(null); }}>{offer.text}</button>
          <button type="button" className="focus-toggle" onClick={() => { offer.cancel(); setOffer(null); }}>Cancel·la</button>
        </div>
      )}
      <Controls />
      <MiniMap pannable zoomable nodeColor={(n) => DIMENSIONS[n.data.dim]?.color ?? 'transparent'} />
      {edit && (
        <FlowPanel position="top-left">
          {page.entities && (
            <select className="focus-toggle add-kind" value="" title="Add an entity at the centre of the view"
              onChange={(e) => e.target.value && addAtCenter(e.target.value)}>
              <option value="">+ Add…</option>
              {Object.keys(NEW_KINDS).map((k) => <option key={k} value={k} style={{ color: colorOf(`${prefixOf(k)}.x`) }}>{k}</option>)}
            </select>
          )}
          {page.entities && (
            <button type="button" className="focus-toggle" onClick={relayout}
              title="Torna a col·locar tots els nodes automàticament i desa les posicions (es pot desfer)">⟲ Reorganitza</button>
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

  return (
    <div
      ref={box}
      className="sequence"
      onClick={(e) => go(doc.id, page.id, e.target.closest('[data-ref]')?.dataset.ref)}
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}

// Navigate to an entity: stay here if it is on this page, else its first appearance.
const openEntity = (doc, page, id) => {
  const hits = appearances(id);
  const here = hits.find((h) => h.page === page) ?? hits[0];
  here ? go(here.doc.id, here.page.id, id) : go(doc.id, page.id, id);
};

// Panel editor of a node declared in the open diagram: id, text, why. Remounted per entity (key).
// The campaign's PJs, fetched once per page through the bridge; a failed fetch is retried on the next use.
let participants = null;
const campaignPlayers = () => (participants ??= loadParticipants().catch((err) => {
  participants = null;
  throw err;
}));

// A text field of comma-separated values: typed freely (a trailing comma stays while typing), reported as a list.
const splitCsv = (text) => [...new Set(text.split(',').map((x) => x.trim()).filter(Boolean))];
function CsvInput({ values, onChange, ...rest }) {
  const joined = values.map(String).join(', ');
  const [text, setText] = useState(joined);
  // Changed from outside (the picker, a removed row): show it, unless the text already says the same.
  useEffect(() => {
    if (splitCsv(text).join(', ') !== joined) setText(joined);
  }, [joined]); // eslint-disable-line react-hooks/exhaustive-deps
  return <input {...rest} value={text} onChange={(e) => { setText(e.target.value); onChange(splitCsv(e.target.value)); }} />;
}

// The campaign's characters as checkboxes, by name, in a popover beside a field of their ids separated by commas.
// Characters are user-agnostic: only their name and id show. values: the selected character ids.
// Ids the campaign no longer has stay listed, flagged, until unticked.
const charKey = (p) => String(p.character_id);
function CharacterPicker({ values, onChange, placeholder = 'ids de personatge', title = 'Tria personatges' }) {
  const keyOf = charKey;
  const [open, setOpen] = useState(false);
  const [list, setList] = useState(null);
  const [error, setError] = useState(null);
  const box = useRef(null);
  useEffect(() => {
    campaignPlayers().then((all) => setList([...new Map(all.map((p) => [charKey(p), p])).values()]), (err) => setError(err.message));
  }, []);
  useEffect(() => {
    if (!open) return undefined;
    const outside = (e) => box.current && !box.current.contains(e.target) && setOpen(false);
    const esc = (e) => e.key === 'Escape' && (e.stopPropagation(), setOpen(false));
    addEventListener('mousedown', outside);
    addEventListener('keydown', esc, true);
    return () => { removeEventListener('mousedown', outside); removeEventListener('keydown', esc, true); };
  }, [open]);
  const keys = values.map(String);
  const toggle = (k) => onChange(keys.includes(k) ? values.filter((v) => String(v) !== k) : [...values, k]);
  const known = new Set((list ?? []).map((p) => keyOf(p)));
  const nameOf = (k) => (list ?? []).find((p) => keyOf(p) === k);
  const summary = keys.map((k) => nameOf(k)?.character_name ?? `⚠ ${k}`).join(', ');
  return (
    <span className="char-picker" ref={box}>
      <CsvInput values={values} onChange={onChange} placeholder={placeholder} title={summary || undefined} aria-label={title} />
      <button type="button" className={`focus-toggle${open ? ' on' : ''}`} title={title} onClick={() => setOpen(!open)}>👥</button>
      {open && (
        <div className="char-picker-pop" role="dialog" aria-label={title}>
          {error && <span className="board-error">No es poden carregar els personatges: {error}</span>}
          {!list && !error && <span className="muted">Carregant personatges…</span>}
          {list?.length === 0 && <span className="muted">La campanya no té personatges.</span>}
          {(list ?? []).map((p) => {
            const k = keyOf(p);
            return (
              <label key={k} className="sdd-player" title={`#${k}`}>
                <input type="checkbox" checked={keys.includes(k)} onChange={() => toggle(k)} />
                {p.character_name}
              </label>
            );
          })}
          {list && keys.filter((k) => !known.has(k)).map((k) => (
            <label key={k} className="sdd-player board-error" title="No és cap personatge de la campanya">
              <input type="checkbox" checked onChange={() => toggle(k)} /> ⚠ {k}
            </label>
          ))}
        </div>
      )}
    </span>
  );
}

// A narrativeBlock's visibility: the characters it is addressed to (narrative_blocks_to_characters), by id.
// None = the whole campaign.
function CharactersEditor({ characters, onChange }) {
  return (
    <fieldset className="sdd-players">
      <legend>Personatges <span className="muted">{characters.length ? 'només aquests' : 'tota la campanya'}</span></legend>
      <CharacterPicker values={characters} onChange={(next) => onChange(cleanCharacterIds(next))}
        placeholder="ids de personatge · buit = tota la campanya" title="Tria els personatges del bloc" />
    </fieldset>
  );
}

// Older JSONs address a block by its PJs' emails (`players`): their character ids, via the campaign's participants.
const legacyCharacterIds = async (emails) => {
  if (!emails.length) return [];
  const byEmail = new Map((await campaignPlayers()).map((p) => [p.email, p.character_id]));
  const unknown = emails.filter((e) => !byEmail.has(e));
  if (unknown.length) throw new Error(`jugadors sense personatge a la campanya: ${unknown.join(', ')}`);
  return cleanCharacterIds(emails.map((e) => byEmail.get(e)));
};
// The character ids a stored block is addressed to: `characters`, else the legacy `players` emails resolved.
const blockCharacters = (entry) => (typeof entry !== 'object' || !entry ? Promise.resolve([])
  : Array.isArray(entry.characters) ? Promise.resolve(cleanCharacterIds(entry.characters)) : legacyCharacterIds(cleanPlayers(entry.players)));

// A narrativeBlock's actions (the web's ActionSelector): one row per option, id · type · label, and below it the
// next block (node_id) per roll outcome; an option that is not 'roll' only has block_id_on_success. Saved with Save.
const ACTION_TYPES = ['option', 'roll', 'other', 'tactical', 'bravery', 'stealth', 'faith'];
const OUTCOME_LABELS = {
  block_id_on_success: '✔ Èxit', block_id_on_critical: '★ Èxit rotund', block_id_on_failure: '✘ Fracàs', block_id_on_slip: '☠ Pífia',
};
function ActionsEditor({ actions, onChange, blockIds = [] }) {
  const setValue = (i, key, value) => onChange(actions.map((a, n) => (n === i ? { ...a, [key]: value } : a)));
  const set = (i, key) => (e) => setValue(i, key, e.target.value);
  const nextId = () => {
    const taken = new Set(actions.map((a) => a.id));
    let n = actions.length + 1;
    while (taken.has(`opt_${n}`)) n++;
    return `opt_${n}`;
  };
  return (
    <fieldset className="sdd-actions">
      <legend>Accions <span className="muted">opcions per als jugadors</span></legend>
      {actions.map((a, i) => (
        <div key={i} className="sdd-action-row">
          <input aria-label="id" placeholder="id" value={a.id ?? ''} onChange={set(i, 'id')} />
          <input aria-label="type" placeholder="type" list="sdd-action-types" value={a.type ?? ''} onChange={set(i, 'type')} />
          <input aria-label="label" placeholder="label" value={a.label ?? ''} onChange={set(i, 'label')} />
          <button type="button" className="focus-toggle danger" title="Treu l'acció" onClick={() => onChange(actions.filter((_, n) => n !== i))}>✕</button>
          <div className="sdd-action-pointers">
            <label>
              <span title="Opcions que deixen de poder-se triar un cop el jugador tria aquesta">⊘ Exclou</span>
              <CsvInput aria-label="excludes" placeholder="opt_2, opt_3" list="sdd-action-ids" values={a.excludes ?? []}
                onChange={(next) => setValue(i, 'excludes', next)} />
            </label>
            {/* A div, not a label: the picker's checkboxes have their own labels. */}
            <div>
              <span title="Personatges als quals la web no mostra aquesta opció">◌ Amagada per</span>
              <CharacterPicker values={a.hidden_for ?? []} onChange={(next) => setValue(i, 'hidden_for', cleanCharacterIds(next))}
                title="Personatges que no veuen l'opció" />
            </div>
            {OUTCOME_POINTERS.filter((k) => a.type === 'roll' || k === 'block_id_on_success').map((k) => (
              <label key={k}>
                <span>{a.type === 'roll' ? OUTCOME_LABELS[k] : '→ Bloc següent'}</span>
                <input aria-label={k} placeholder="narrativeBlock.…" list="sdd-block-ids" value={a[k] ?? ''} onChange={set(i, k)} />
              </label>
            ))}
          </div>
        </div>
      ))}
      <datalist id="sdd-action-types">{ACTION_TYPES.map((t) => <option key={t} value={t} />)}</datalist>
      <datalist id="sdd-action-ids">{actions.map((a) => a.id).filter(Boolean).map((x) => <option key={x} value={x} />)}</datalist>
      <datalist id="sdd-block-ids">{blockIds.map((b) => <option key={b} value={b} />)}</datalist>
      <button type="button" className="focus-toggle" onClick={() => onChange([...actions, { id: nextId(), type: '', label: '' }])}>+ Acció</button>
    </fieldset>
  );
}

function EntityEditor({ id, edit }) {
  const entry = edit.raw.entities?.[id];
  const [draft, setDraft] = useState(() => ({
    id, text: typeof entry === 'string' ? entry : entry?.text ?? '', why: typeof entry === 'object' ? entry?.why ?? '' : '',
    actions: typeof entry === 'object' ? (entry?.actions ?? []).map((a) => ({ ...a })) : [],
    characters: typeof entry === 'object' && Array.isArray(entry?.characters) ? cleanCharacterIds(entry.characters) : [],
  }));
  // A block still addressed by emails (`players`): shown as its character ids; Save writes them as `characters`.
  const legacy = typeof entry === 'object' && !Array.isArray(entry?.characters) ? cleanPlayers(entry?.players) : [];
  const [legacyError, setLegacyError] = useState(null);
  const [legacyDone, setLegacyDone] = useState(!legacy.length);
  useEffect(() => {
    if (!legacy.length) return;
    legacyCharacterIds(legacy).then((ids) => {
      setDraft((d) => (d.characters.length ? d : { ...d, characters: ids }));
      setLegacyDone(true);
    }, (err) => setLegacyError(err.message));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const kind = id.split(/[.-]/)[0];
  const narrative = kind === 'narrativeBlock';
  // UML: a class box; properties edited as `name: type` lines.
  const uml = isUml(entry);
  const lines = (list) => (list ?? []).map(([n, t]) => (t ? `${n}: ${t}` : n)).join('\n');
  const pairs = (text) => text.split('\n').map((l) => l.split(':').map((x) => x.trim())).filter(([n]) => n)
    .map(([n, ...t]) => (t.join(':') ? [n, t.join(':')] : [n]));
  const [props, setProps] = useState(() => lines(entry?.properties));
  // Methods: `signature: note` lines; the first colon splits, so a signature cannot hold one.
  const [meths, setMeths] = useState(() => lines(entry?.methods));
  const raw = typeof entry === 'object' ? entry?.status : undefined;
  // A narrativeBlock's status is its web `published` flag: Draft = false, Published = true (saved and sent at once).
  const published = typeof entry === 'object' && entry?.published === true;
  // The block's is_active on the web, as last seen (Sincronitzar, Save, this button); undefined = not known yet.
  const active = typeof entry === 'object' && typeof entry?.active === 'boolean' ? entry.active : undefined;
  const [activating, setActivating] = useState(false);
  const toggleActive = async () => {
    setActivating(true);
    setPublishMsg(null);
    try {
      edit.field(id, 'active', await setBlockActive(id, active !== true));
    } catch (err) {
      setPublishMsg(`Error canviant l'estat actiu: ${err.message}`);
    } finally {
      setActivating(false);
    }
  };
  const status = narrative ? (published ? 'published' : 'draft') : typeof raw === 'string' ? raw : '';
  const nextId = draft.id.trim();
  const actions = narrative ? cleanActions(draft.actions) : [];
  const actionIds = actions.map((a) => a.id);
  const actionProblem = !narrative ? null
    : draft.actions.some((a) => !String(a.id ?? '').trim() && String(a.label ?? '').trim()) ? 'Accions: cada acció necessita un id'
      : actionIds.length !== new Set(actionIds).size ? 'Accions: ids repetits'
        : actions.some((a) => !a.label) ? 'Accions: cada acció necessita un label' : null;
  const problem = !ID.test(nextId) ? 'Id: prefix.Name (e.g. situation.VeusAlBox)' : nextId !== id && edit.raw.entities?.[nextId] !== undefined ? `${nextId} already exists` : actionProblem
    // Until the old emails are read as ids, a Save would drop the block's recipients.
    ?? (narrative && !legacyDone && !draft.characters.length ? 'Personatges: llegint els emails antics…' : null);
  const set = (k) => (e) => setDraft({ ...draft, [k]: e.target.value });
  const properties = pairs(props);
  const methods = pairs(meths);
  // Save: writes the active JSON and, for a narrativeBlock, sends it to the web (upsert by node_id) with its published flag.
  const save = () => {
    if (problem) return;
    const characters = cleanCharacterIds(draft.characters);
    edit.save(id, nextId, { text: draft.text.trim(), why: draft.why.trim(), ...(uml && { properties, methods }), ...(narrative && { actions, characters }) });
    if (narrative) sendToWeb({ nodeId: nextId, text: draft.text.trim(), why: draft.why.trim(), published, actions, characters: Promise.resolve(characters) });
  };
  // Status of a narrativeBlock: JSON (status + published) and web at once, with the block as saved (not the open draft).
  const setStatus = (value) => {
    if (!narrative) return edit.field(id, 'status', value);
    const next = value === 'published';
    edit.fields(id, { status: value || undefined, published: next });
    const stored = typeof entry === 'object' ? entry : { text: entry ?? '' };
    sendToWeb({ nodeId: id, text: (stored.text ?? '').trim(), why: (stored.why ?? '').trim(), published: next, actions: cleanActions(stored.actions), characters: blockCharacters(stored) });
  };
  const keys = (e) => e.key === 'Enter' && (e.metaKey || e.ctrlKey) && save();

  const [publishing, setPublishing] = useState(false);
  const [publishMsg, setPublishMsg] = useState(null);

  // block: { nodeId, text, why, published, actions, characters } as it should be on the web; characters: a promise of character ids.
  const sendToWeb = async (block) => {
    if (!block.text) {
      block.characters.catch(() => {});
      setPublishMsg('Desat al JSON. No enviat a la web: falta el text.');
      return;
    }
    setPublishing(true);
    setPublishMsg(null);
    try {
      const relTurn = relations.find(([a, b]) => (a === id && b.startsWith('turn.')) || (b === id && a.startsWith('turn.')));
      const turnLabel = relTurn ? (relTurn[0].startsWith('turn.') ? relTurn[0] : relTurn[1]) : '';

      const title = entry?.title || titleOf(block.nodeId);
      // Always sent: none = the whole campaign (its recipients emptied).
      const targetCharacterIds = await block.characters;

      const payload = {
        campaignId: 1,
        nodeId: block.nodeId,
        published: block.published,
        title,
        content: block.text,
        why: block.why || undefined,
        turnLabel: turnLabel || undefined,
        // The block's own actions: always sent, so removing them all clears the web's options too.
        actionSelector: block.actions,
        targetCharacterIds,
      };

      const webBase = requireEnvUrl('WEB_URL', process.env.WEB_URL);
      const apiUrl = webBase.endsWith('/api') ? webBase : `${webBase}/api`;
      // Supabase Edge Function (the web's Express server emulates it locally). Header auth only, no cookies:
      // Edge Functions answer CORS with a wildcard origin, which browsers reject for credentialed requests.
      const supabaseUrl = requireEnvUrl('SUPABASE_URL', process.env.SUPABASE_URL);
      const publishUrl = `${supabaseUrl}/functions/v1/publish-narrative`;
      const functionHeaders = (token) => ({
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`,
        ...(process.env.SUPABASE_ANON_KEY ? { apikey: process.env.SUPABASE_ANON_KEY } : {}),
      });

      const getWebDjToken = async () => {
        let token = localStorage.getItem('ld_web_token');
        if (token) return token;
        const loginRes = await fetch(`${apiUrl}/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-bypass-rate-limit': 'true' },
          body: JSON.stringify({ email: 'dj@aquelarre.cat', password: 'password123' }),
        });
        if (!loginRes.ok) {
          const err = await loginRes.json().catch(() => ({}));
          throw new Error(err.message || `DJ Authentication failed (${loginRes.status})`);
        }
        const data = await loginRes.json();
        if (data.token) {
          localStorage.setItem('ld_web_token', data.token);
          return data.token;
        }
        throw new Error('No authentication token returned by web server');
      };

      let token = await getWebDjToken();
      let res = await fetch(publishUrl, {
        method: 'POST',
        headers: functionHeaders(token),
        body: JSON.stringify(payload),
      });

      if (res.status === 401 || res.status === 403) {
        localStorage.removeItem('ld_web_token');
        token = await getWebDjToken();
        res = await fetch(publishUrl, {
          method: 'POST',
          headers: functionHeaders(token),
          body: JSON.stringify(payload),
        });
      }

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.message || data.error || `HTTP ${res.status}`);
      }
      // A new block is the active one on the web (the others are switched off there; Sincronitzar shows it).
      if (typeof data.narrativeBlock?.is_active === 'boolean') edit.field(block.nodeId, 'active', data.narrativeBlock.is_active);
      const verb = res.status === 201 ? 'creat' : 'actualitzat';
      setPublishMsg(`✓ Desat i ${verb} a la web (${block.published ? 'publicat' : 'esborrany'})`);
    } catch (err) {
      setPublishMsg(`Desat al JSON. Error enviant a la web: ${err.message}`);
    } finally {
      setPublishing(false);
    }
  };

  return (
    <section className="sdd-editor" onKeyDown={keys}>
      {/* Labels and status save at once, like board labels; id, text and why save with the button. */}
      <Labels labels={typeof entry === 'object' ? entry?.tags ?? [] : []} onSave={(tags) => edit.field(id, 'tags', tags)} />
      <label>Id <input value={draft.id} onChange={set('id')} /></label>
      <label>Text <textarea rows={4} value={draft.text} onChange={set('text')} /></label>
      <label>Why <textarea rows={3} value={draft.why} onChange={set('why')} /></label>
      {uml && <label>Properties <span className="muted">one per line, name: type</span><textarea rows={Math.max(4, properties.length + 1)} value={props} onChange={(e) => setProps(e.target.value)} /></label>}
      {uml && <label>Methods <span className="muted">one per line, signature: note</span><textarea rows={Math.max(3, methods.length + 1)} value={meths} onChange={(e) => setMeths(e.target.value)} /></label>}
      {narrative && <CharactersEditor characters={draft.characters} onChange={(next) => setDraft({ ...draft, characters: next })} />}
      {narrative && legacyError && <span className="board-error">Personatges: {legacyError}</span>}
      {narrative && (
        <ActionsEditor
          actions={draft.actions}
          onChange={(next) => setDraft({ ...draft, actions: next })}
          blockIds={Object.keys(edit.raw.entities ?? {}).filter((k) => k.startsWith('narrativeBlock.') && k !== id)}
        />
      )}
      {!uml && <KeyValues key={id} pairs={typeof entry === 'object' ? entry?.props ?? [] : []} onChange={(next) => edit.field(id, 'props', next)} />}
      <div className="note-editor-bar">
        <button className="focus-toggle" onClick={save} disabled={!!problem || publishing}
          title={narrative ? 'Desa al JSON i envia el bloc a la web (narrative_blocks)' : undefined}>
          {publishing ? 'Desant…' : 'Save ⌘↵'}
        </button>
        <select className="sdd-status" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)} disabled={publishing}
          title={narrative ? 'Draft / Published: es desa al JSON i s\'envia a la web en aquest moment' : undefined}>
          {!narrative && <option value="">— no status</option>}
          {[...new Set([...statusesOf(kind), status].filter(Boolean))].map((s) => <option key={s} value={s}>{s[0].toUpperCase() + s.slice(1)}</option>)}
        </select>
        {narrative && (
          <button type="button" className={`focus-toggle active-toggle ${active === true ? 'is-active' : active === false ? 'is-inactive' : ''}`}
            onClick={toggleActive} disabled={activating || publishing}
            title={active === undefined ? 'Estat actiu desconegut: prem Sincronitzar, o clica per activar-lo' : `Clica per ${active ? 'desactivar' : 'activar'} el bloc a la web`}>
            {activating ? '…' : active === true ? '● Actiu' : active === false ? '○ Inactiu' : '◌ Actiu?'}
          </button>
        )}
        <DeleteButton id={id} edit={edit}>🗑 Delete</DeleteButton>
        {problem && <span className="board-error">{problem}</span>}
        {publishMsg && <span className={publishMsg.startsWith('✓') ? 'board-hint publish-success' : 'board-error'}>{publishMsg}</span>}
      </div>
    </section>
  );
}

// Right panel options on a diagram: [key, icon, label].
const SIDE_MENUS = [['node', '🔎', 'Node'], ['agent', '🤖', 'Agent']];
const SideMenu = ({ side, onSide }) => (
  <div className="menu panel-menu">
    {SIDE_MENUS.map(([m, icon, label]) => (
      <button key={m} className={side === m ? 'on' : ''} onClick={() => onSide(m)}>{icon} {label}</button>
    ))}
  </div>
);

function RelationPanel({ doc, page, rel, edit, menu }) {
  const [a, b] = rel.split('~');
  const between = ([x, y]) => (x === a && y === b) || (x === b && y === a);
  const own = edit ? (edit.raw.relations ?? []).filter(between) : [];
  const labels = [...new Map([...refEdges(page), ...relations].filter(between).map((r) => [r.join('|'), r])).values()];
  const pages = docs.flatMap((d) => d.pages.filter((p) => refEdges(p).some(([x, y]) => x === a && y === b)).map((p) => ({ doc: d, page: p })));
  // The arrow's ends on this page: saved sides, else the card's default handles for the page direction.
  const drawn = edit && refEdges(page).some(([x, y]) => x === a && y === b);
  const lr = page.direction === 'LR';
  const sides = { from: page.sides?.[rel]?.from ?? (lr ? 'right' : 'bottom'), to: page.sides?.[rel]?.to ?? (lr ? 'left' : 'top') };
  const end = (id) => (
    <section key={id}>
      <h3><a onClick={() => openEntity(doc, page, id)} style={{ color: DIMENSIONS[dimOf(id)].color }}>{id}</a></h3>
      <p>{(entityDocs(id).find((e) => e.doc === doc) ?? entityDocs(id)[0])?.text ?? '⚠ Not documented yet.'}</p>
    </section>
  );
  return (
    <aside className="panel">
      {menu}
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
  const pages = doc.pages.filter((p) => p.entities);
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

// A big hover card over the flow modal: Text, Why and Properties of the entity, per doc that describes it.
function NodeTooltip({ id, anchor, box, onMouseEnter, onMouseLeave }) {
  const described = entityDocs(id);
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

// A click on a node re-centres the flow on it (‹ goes back); ↗ Open leaves the modal for the centre node (onPick).
function FlowModal({ doc, id, hidden, onPick, onClose }) {
  const [depth, setDepth] = useState(1);
  const [trail, setTrail] = useState([id]);
  const center = trail[trail.length - 1];
  const [hover, setHover] = useState(null);
  const canvas = useRef(null);
  // The tooltip opens 250ms after entering a node. It closes on entering another node, or 2s after the
  // cursor leaves the node or the tooltip: time to reach the tooltip and scroll it, which keeps it open.
  const openTimer = useRef(null);
  const closeTimer = useRef(null);
  const hide = () => {
    clearTimeout(openTimer.current);
    clearTimeout(closeTimer.current);
    setHover(null);
  };
  const keepOpen = () => clearTimeout(closeTimer.current);
  const closeLater = () => {
    clearTimeout(openTimer.current);
    clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => setHover(null), 2000);
  };
  const onHover = (ref, el) => {
    if (!ref) return closeLater();
    if (hover?.id === ref && hover.el === el) return keepOpen();
    hide();
    openTimer.current = setTimeout(() => setHover({ id: ref, el }), 250);
  };
  useEffect(() => () => { clearTimeout(openTimer.current); clearTimeout(closeTimer.current); }, []);
  const recenter = (ref) => {
    hide();
    if (ref !== center) setTrail((t) => [...t, ref]);
  };
  const back = () => {
    hide();
    setTrail((t) => (t.length > 1 ? t.slice(0, -1) : t));
  };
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
        <div className="modal-canvas" ref={canvas}>
          {ids.length > 1 ? (
            <ReactFlowProvider>
              <Diagram key={key} doc={doc} page={page} entity={center} hidden={hidden} onPick={recenter} onHover={onHover} />
            </ReactFlowProvider>
          ) : <p className="muted modal-empty">No relations: nothing comes before or after {center}.</p>}
          {hover && hover.el?.isConnected && canvas.current && <NodeTooltip id={hover.id} anchor={hover.el} box={canvas.current} onMouseEnter={keepOpen} onMouseLeave={closeLater} />}
        </div>
      </div>
    </div>
  );
}

function Panel({ doc, page, entity, edit, menu, onFlow }) {
  if (!entity) return <aside className="panel muted">{menu}Click a node to read its doc and jump to the other dimensions it lives in.</aside>;
  if (entity.includes('~')) return <RelationPanel doc={doc} page={page} rel={entity} edit={edit} menu={menu} />;
  const editable = edit && edit.raw.entities?.[entity] !== undefined;
  const dim = dimOf(entity);
  const out = relations.filter(([a]) => a === entity);
  const inc = relations.filter(([, b]) => b === entity);
  const open = (id) => openEntity(doc, page, id);
  const link = (id, label) => (
    <li key={id + label}>
      <a onClick={() => open(id)} style={{ color: DIMENSIONS[dimOf(id)].color }}>{id}</a>
      {label && <span className="muted"> · {label}</span>}
    </li>
  );
  const described = entityDocs(entity);
  return (
    <aside className="panel">
      {menu}
      <div className="badge" style={{ background: DIMENSIONS[dim].color }}>{DIMENSIONS[dim].label}</div>
      <h2>{entity}</h2>
      {onFlow && (
        <div className="flow-buttons">
          <button className="focus-toggle" title="This node with what leads to it and what it leads to" onClick={() => onFlow(entity)}>⇄ Flow</button>
        </div>
      )}
      {edit && <PagesOf doc={doc} page={page} id={entity} edit={edit} />}
      {editable && <EntityEditor key={`${entity}#${edit.restored}`} id={entity} edit={edit} />}
      {edit && !editable && (
        <p className="muted">
          Declared in another diagram, edit it there.{' '}
          <DeleteButton id={entity} edit={edit}>Remove from this diagram</DeleteButton>
        </p>
      )}
      {described.length === 0 && !editable && <p>⚠ Not documented yet.</p>}
      <EntityDocs described={described} skip={editable ? edit.file : undefined} />
      <h3>Appears in</h3>
      <ul>
        {appearances(entity).map(({ doc: d, page: p }) => (
          <li key={`${d.id}/${p.id}`}>
            <a className={p === page ? 'current' : ''} onClick={() => go(d.id, p.id, entity)}>{p.title}</a>
            <span className="muted"> · {d.title} › {p.section}</span>
          </li>
        ))}
      </ul>
      {out.length > 0 && <><h3>Uses ↗</h3><ul>{out.map(([, b, l]) => link(b, l))}</ul></>}
      {inc.length > 0 && <><h3>Used by ↙</h3><ul>{inc.map(([a, , l]) => link(a, l))}</ul></>}
    </aside>
  );
}

// A boolean kept in localStorage; storage may be unavailable (private window), then it is per page load.
function useFold(key) {
  const [on, setOn] = useState(() => {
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

// Grid columns: folded sides shrink to a strip; the panel is one width everywhere.
// The right panel is wide on purpose: node editor and agent chat, entity docs with column tables.
const FOLDED_W = '36px';
// Sidebar menu options: [key, icon, label].
const MENUS = [['browse', '☰', 'Browse']];

const columnsOf = ({ focus, folded, panelFolded, panelMax }) => (focus || panelMax ? '1fr' : [
  folded ? FOLDED_W : '240px',
  '1fr',
  panelFolded ? FOLDED_W : '680px',
].join(' '));

function App() {
  const [route, setRoute] = useState(parseHash);
  const [hidden, setHidden] = useState(new Set());
  const [focus, setFocus] = useState(false);
  // Each side folds on its own (Focus hides both). Remembered per browser.
  // The open sidebar menu ('browse'), '' when folded. Remembered per browser.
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
  const [panelFolded, foldPanel, setPanelFolded] = useFold('panel-folded');
  // ⛶ Full screen panel: the panel alone, its content centered (node, relation or agent chat). Esc leaves it.
  const [panelMax, setPanelMax] = useState(false);
  useEffect(() => {
    if (!panelMax) return;
    const esc = (e) => e.key === 'Escape' && !e.target.closest('input, textarea, select') && setPanelMax(false);
    addEventListener('keydown', esc);
    return () => removeEventListener('keydown', esc);
  }, [panelMax]);
  // Clicking a node (diagram card) brings a folded panel back, even when that node is already
  // selected and the route does not change. A node's own buttons and handles (✕, +, →) leave it folded.
  // On a diagram it also leaves the Agent tab for the 🔎 Node tab, and so does an edge (relation panel).
  const showPanelOnNode = (e) => {
    if (!e.target.closest('.react-flow__node, .react-flow__edge') || e.target.closest('button, .react-flow__handle')) return;
    if (panelFolded) setPanelFolded(false);
    if (side === 'agent') setSide('node');
  };
  useEffect(() => {
    const onHash = () => setRoute(parseHash());
    addEventListener('hashchange', onHash);
    return () => removeEventListener('hashchange', onHash);
  }, []);

  // _sdd.json docs: the bundle holds the build-time copy; the bridge serves the file as saved now (edits, agents,
  // an editor). Read on load and on focus, like the WIP board. No bridge: the bundled copy stays, read-only.
  const [sddError, setSddError] = useState(null);
  const refresh = () => {
    relations = buildRelations();
    setRoute(parseHash());
  };
  // Saves still in flight: a read then could return the file before them and undo an edit on screen
  // (closing a prompt() or confirm() refocuses the window, which reads).
  const saving = useRef(0);
  // Undo/redo stack per diagram file: { past: [raw…], future: [raw…] }. Only the JSON: a request already sent to the
  // web (Save of a narrativeBlock, Sincronitzar) is not undone. A change from outside (agent, editor) empties the stack,
  // since restoring an older snapshot would also wipe that change.
  const history = useRef(new Map());
  // Bumped whenever the JSON changes under an open node form (undo/redo, Sincronitzar, a reload from disk): the form
  // remounts with the stored values instead of keeping, and re-saving, the ones it was opened with.
  const restored = useRef(0);
  const historyOf = (file) => {
    if (!history.current.has(file)) history.current.set(file, { past: [], future: [] });
    return history.current.get(file);
  };
  // The same read, for the orchestrator: the agent edits the file, the diagram follows when a run ends.
  const pullRef = useRef(null);
  // Right panel tab on _sdd.json diagrams ('node' | 'agent'). Remembered per browser, like the sidebar menu.
  const [side, setSideState] = useState(() => {
    try {
      return localStorage.getItem('panel-menu') ?? 'node';
    } catch {
      return 'node';
    }
  });
  const setSide = (m) => {
    setSideState(m);
    try {
      localStorage.setItem('panel-menu', m);
    } catch {}
  };
  useEffect(() => {
    const pull = pullRef.current = () => {
      if (saving.current) return;
      return Promise.all(docs.filter((d) => d.file).map((d) => loadSdd(d.file).then((raw) => {
        if (saving.current || JSON.stringify(raw) === JSON.stringify(docs.find((x) => x.file === d.file)?.raw)) return false;
        replaceSdd(d.file, raw);
        history.current.delete(d.file);
        restored.current++;
        return true;
      })))
        .then((changed) => {
          setSddError(null);
          if (changed.some(Boolean)) refresh();
        }, () => setSddError('Read-only: editing needs the local bridge (npm run dev).'));
    };
    pull();
    addEventListener('focus', pull);
    return () => removeEventListener('focus', pull);
  }, []);

  const { doc, page, entity } = route;
  // RecentVisitedNodes: hash routes of the nodes shown in full screen, browser-history style (a new visit drops the
  // forward branch). Kept in sessionStorage: survives reloads, one stack per tab. Prev/Next move the cursor `at`.
  const [visits, setVisits] = useState(() => {
    try {
      const v = JSON.parse(sessionStorage.getItem('recent-visited-nodes'));
      if (Array.isArray(v?.stack) && Number.isInteger(v.at)) return v;
    } catch {}
    return { stack: [], at: -1 };
  });
  useEffect(() => {
    try {
      sessionStorage.setItem('recent-visited-nodes', JSON.stringify(visits));
    } catch {}
  }, [visits]);
  useEffect(() => {
    if (!panelMax || !entity) return;
    setVisits(({ stack, at }) => {
      if (stack[at] === location.hash) return { stack, at };
      const next = [...stack.slice(0, at + 1), location.hash].slice(-50); // ponytail: capped at 50, raise if needed
      return { stack: next, at: next.length - 1 };
    });
  }, [panelMax, doc.id, page.id, entity]);
  // The cursor moves first: the hashchange comes later and finds stack[at] already equal to the hash, so no push.
  const step = (d) => {
    const at = visits.at + d;
    setVisits({ ...visits, at });
    location.hash = visits.stack[at];
  };
  // Landing on a diagram page shows the canvas: the panel opens only for a node named in the URL, or on a click.
  useEffect(() => {
    setPanelFolded(!entity);
  }, [doc.id, page.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // The node whose flow modal is open (FlowModal), or null.
  const [flow, setFlow] = useState(null);
  const [resume, setResume] = useState(false);
  // A zoom asked from outside the canvas (a pick in the flow modal), consumed by Diagram.
  const [zoomTo, setZoomTo] = useState(null);
  // Diagram search (header input); cleared when the page changes.
  const [query, setQuery] = useState('');
  useEffect(() => setQuery(''), [doc.id, page.id]);
  // Browser tab: the open diagram's title in place of Hugo's "Diagrams", keeping the site name after it.
  useEffect(() => {
    document.title = `${doc.title} – ${SITE_TITLE}`;
  }, [doc.title]);
  // Every change is applied at once, then written; a failed write shows in the toolbar and the next load restores the file.
  // The file as it is now: doc.raw is this render's copy, older than a change made while a web request was pending.
  const current = () => docs.find((d) => d.file === doc.file)?.raw ?? doc.raw;
  // record: false for undo/redo themselves, which move snapshots between the two stacks.
  const commit = (raw, then, { record = true } = {}) => {
    if (record) {
      const h = historyOf(doc.file);
      h.past = [...h.past, current()].slice(-HISTORY_LIMIT);
      h.future = [];
    }
    replaceSdd(doc.file, raw);
    refresh();
    then?.();
    saving.current++;
    saveSdd(doc.file, raw)
      .then(() => setSddError(null), (e) => setSddError(`${e.message}. Not saved: editing needs npm run dev.`))
      .finally(() => saving.current--);
  };
  const h = doc.file ? historyOf(doc.file) : { past: [], future: [] };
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
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.target.closest?.('input, textarea, select, [contenteditable]')) return;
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
    error: sddError,
    move: (moves) => commit(ops.move(doc.raw, page.id, moves)),
    relayout: (moves) => commit(ops.relayout(doc.raw, page.id, moves)),
    nest: (child, parent) => commit(ops.nest(doc.raw, page.id, child, parent)),
    unnest: (child, parent, pos) => commit(ops.unnest(doc.raw, page.id, child, parent, pos)),
    add: (kind, pos) => {
      const { raw, id } = ops.add(doc.raw, page.id, kind, pos);
      commit(raw, () => go(doc.id, page.id, id));
    },
    save: (id, to, value) => commit(ops.rename(ops.describe(doc.raw, id, value), id, to), () => to !== id && go(doc.id, page.id, to)),
    remove: (id) => commit(ops.remove(doc.raw, id), () => go(doc.id, page.id)),
    hide: (id) => commit(ops.hide(doc.raw, page.id, id), () => go(doc.id, page.id)),
    pageTitle: page.title,
    // Onto another page of this file; the glob test says whether the page's pattern already covers it.
    show: (pageId, id) => {
      const p = doc.raw.pages?.find((x) => x.id === pageId);
      const matches = typeof p?.entities === 'string' && sddDoc(doc.file, { ...doc.raw, pages: [{ ...p, exclude: [], include: [] }] }).pages[0].entities.includes(id);
      commit(ops.show(doc.raw, pageId, id, matches));
    },
    // On the current file, not this render's copy: also called when a web request answers.
    field: (id, key, value) => commit(ops.field(current(), id, key, value)),
    // Several fields in one change (one undo step): { status, published } of a narrativeBlock.
    fields: (id, values) => commit(Object.entries(values).reduce((raw, [k, v]) => ops.field(raw, id, k, v), current())),
    link: (rel) => commit(ops.link(doc.raw, rel)),
    unlink: (rel) => commit(ops.unlink(doc.raw, rel)),
    relabel: (rel, label) => commit(ops.relabel(doc.raw, rel, label)),
    side: (rel, end, side) => commit(ops.side(doc.raw, page.id, rel, end, side)),
  };
  // Sincronitzar: narrative_blocks then player_actions (web DB) → this JSON, in one save. Blocks first, so a choice
  // finds its block node. Then the tracking: one page per character with the blocks it can see and its choices.
  const [sync, setSync] = useState({ busy: false, msg: null });
  useEffect(() => setSync({ busy: false, msg: null }), [doc.id]);
  const syncNarrative = async () => {
    setSync({ busy: true, msg: null });
    try {
      const [blocks, actions, players] = await Promise.all([loadNarrativeBlocks(1), loadPlayerActions(1), campaignPlayers().catch(() => [])]);
      // The campaign's characters: the participants', plus any a block is addressed to or a choice was made by.
      const characters = new Map();
      const meet = (id, name) => id != null && !characters.has(String(id)) && characters.set(String(id), { id, name: name || `#${id}` });
      players.forEach((p) => meet(p.character_id, p.character_name));
      blocks.forEach((b) => (b.target_characters ?? []).forEach((t) => meet(t.character_id, t.character_name)));
      actions.forEach((a) => meet(a.character_id, a.character_name));
      const b = ops.sync(doc.raw, blocks);
      const a = ops.syncActions(b.raw, actions);
      const t = ops.track(a.raw, blocks, a.rows, [...characters.values()]);
      if (JSON.stringify(t.raw) !== JSON.stringify(doc.raw)) {
        restored.current++;
        commit(t.raw);
      }
      const line = (c) => `${c.updated} actualitzats · ${c.added} nous · ${c.unchanged} sense canvis`;
      setSync({
        busy: false,
        msg: `✓ Blocs: ${line(b.counts)} — Accions: ${line(a.counts)}${a.counts.orphan ? ` · ${a.counts.orphan} sense bloc` : ''}`
          + ` — Tracking: ${characters.size} personatges${t.counts.pages ? ` (${t.counts.pages} pàgines noves)` : ''}`,
      });
    } catch (err) {
      setSync({ busy: false, msg: `Error sincronitzant: ${err.message}` });
    }
  };
  // Filled by layouts/diagrams.html from the reactflow-* front matter; absent under `npm run dev:diagrams`.
  const home = window.reactflowHomes?.[doc.id];
  const i = doc.pages.indexOf(page);
  const [prev, next] = [doc.pages[i - 1], doc.pages[i + 1]];
  const openMenu = (m) => setMenu(m);
  const toggle = (d) => setHidden((h) => {
    const n = new Set(h);
    n.has(d) ? n.delete(d) : n.add(d);
    return n;
  });

  return (
    <div className={['layout', focus && 'focus', folded && 'folded', panelFolded && 'panel-folded', panelMax && 'panel-max'].filter(Boolean).join(' ')}
      style={{ gridTemplateColumns: columnsOf({ focus, folded, panelFolded, panelMax }) }}>
      <button className="fold-toggle panel-max-toggle" title="Full screen panel"
        onClick={() => {
          setPanelMax(true);
          setPanelFolded(false);
        }}>⛶</button>
      {panelMax && (
        <>
          <button className="fold-toggle panel-prev" title="Prev item" disabled={visits.at <= 0} onClick={() => step(-1)}>‹</button>
          <button className="fold-toggle panel-next" title="Next item" disabled={visits.at >= visits.stack.length - 1} onClick={() => step(1)}>›</button>
        </>
      )}
      {/* In full screen, » leaves it (back to the side panel) instead of folding the only thing on screen. */}
      <button className="fold-toggle panel-fold" title={panelMax ? 'Exit full screen (Esc)' : panelFolded ? 'Unfold panel' : 'Fold panel'}
        onClick={panelMax ? () => setPanelMax(false) : foldPanel}>
        {panelFolded ? '«' : '»'}
      </button>
      <nav className="sidebar">
        <div className="menu">
          {MENUS.map(([m, icon, label]) => (
            <button key={m} className={menu === m ? 'on' : ''} title={label} onClick={() => openMenu(m)}>
              {icon}{!folded && ` ${label}`}
            </button>
          ))}
          {!folded && <button className="fold" title="Fold menu" onClick={() => setMenu('')}>‹</button>}
        </div>
        {menu === 'browse' && (
          <>
            {home && <a className="back" href={home}>← Docs</a>}
            <h1>{doc.title}</h1>
            <DiagramTree route={route} />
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
          </>
        )}
      </nav>
      <main>
        <header>
          <button className="focus-toggle" onClick={() => setFocus(!focus)}>{focus ? '⇤ Panels' : '⤢ Focus'}</button>
          {doc.file && (
            <span className="undo-redo">
              <button className="focus-toggle" title={`Desfés (⌘Z) · ${h.past.length}`} onClick={undo} disabled={!h.past.length}>↶</button>
              <button className="focus-toggle" title={`Refés (⇧⌘Z) · ${h.future.length}`} onClick={redo} disabled={!h.future.length}>↷</button>
            </span>
          )}
          {!page.sequence && (
            <input type="search" className="diagram-search" placeholder="🔍 Search nodes…" value={query}
              onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setQuery('')} />
          )}
          {doc.file && <button className="focus-toggle resume-button" onClick={() => setResume(true)}>📝 Make Resume</button>}
          {doc.file && (
            <button className="focus-toggle sync-button" title="Porta els blocs narratius i les accions dels jugadors de la web (narrative_blocks, player_actions) a aquest JSON, amb una pàgina de tracking per personatge"
              onClick={syncNarrative} disabled={sync.busy}>
              {sync.busy ? 'Sincronitzant…' : '🔄 Sincronitzar'}
            </button>
          )}
          {sync.msg && <span className="sync-msg">{sync.msg}</span>}
          <div className="eyebrow">{doc.title} › {page.section}</div>
          <h2>{page.title}</h2>
        </header>
        <div className="canvas" onClickCapture={showPanelOnNode}>
          {page.sequence ? (
            <Sequence doc={doc} page={page} entity={entity} hidden={hidden} />
          ) : (
            <ReactFlowProvider>
              <Diagram key={`${doc.id}/${page.id}`} doc={doc} page={page} entity={entity} hidden={hidden} edit={edit} zoomTo={zoomTo} query={query} />
            </ReactFlowProvider>
          )}
        </div>
        <footer>
          {prev ? <a onClick={() => go(doc.id, prev.id)}>← {prev.title}</a> : <span />}
          {next && <a onClick={() => go(doc.id, next.id)}>{next.title} →</a>}
        </footer>
      </main>
      {doc.file && side === 'agent' ? (
        <aside className="panel">
          <SideMenu side={side} onSide={setSide} />
          <Orchestrator doc={doc} onReload={() => pullRef.current?.()} />
        </aside>
      ) : (
        <Panel doc={doc} page={page} entity={entity} edit={edit} onFlow={setFlow}
          menu={doc.file && <SideMenu side={side} onSide={setSide} />} />
      )}
      {resume && (
        <ResumeModal key={`${doc.id}/${page.id}`} title={page.title} ids={[...new Set(pageGraph(page).nodes.map((n) => n.ref ?? n.id))]}
          docsOf={entityDocs} relations={relations} colorOf={colorOf} onClose={() => setResume(false)} />
      )}
      {flow && (
        <FlowModal doc={doc} id={flow} hidden={hidden} onClose={() => setFlow(null)}
          onPick={(id) => {
            // A pick leaves the modal for the node itself: zoomed on the main diagram, its panel open on the Node tab.
            setFlow(null);
            setSide('node');
            setPanelFolded(false);
            setZoomTo({ id });
            openEntity(doc, page, id);
          }} />
      )}
    </div>
  );
}

createRoot(document.getElementById('root')).render(<App />);


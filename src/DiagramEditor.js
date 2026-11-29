// Editing a diagram JSON (src/content/index.js):
// every change rewrites the file through agent-bridge.mjs, so it only saves under `npm run dev`.
// Each operation takes the raw file content and returns a new one; positions live on the page that shows them.

export const SDD_BRIDGE = `${process.env.AGENT_BRIDGE_URL}/sdd`;
// Node kinds created from the diagram toolbar, and their empty value.
export const NEW_KINDS = {
  chapter: { text: '', why: '' },
  location: { text: '', why: '' },
  situation: { text: '', why: '' },
  item: { text: '', why: '' },
  narrativeBlock: { text: '', why: '' },
  playerAction: { text: '', why: '' },
  actionSelection: { text: '', why: '' },
};
// Java-like prefix for node IDs
export const prefixOf = (kind) => kind;
export const isUml = (entry) => typeof entry === 'object' && entry?.type === 'uml';
// Status values offered per kind
const STATUSES = ['draft', 'published'];
export const statusesOf = () => STATUSES;
// Any letter, accented too (chapter.LEsclauMésFidel): \w alone is ASCII-only.
export const ID = /^\p{L}[\p{L}\p{N}_.-]*$/u;
// The title a narrative block gets from its id: narrativeBlock.CadenesBlanques -> 'Cadenes Blanques'.
// A narrativeBlock's `actions`, the options the web offers players (narrative_blocks.action_selector):
// [{ id, type?, label, excludes?, hidden_for?, block_id_on_success?, block_id_on_failure?, block_id_on_critical?, block_id_on_slip? }].
// Trimmed; rows without id are dropped; `excludes` keeps only other rows' ids. The block_id_on_* pointers are the
// node_id of the next narrative block per roll outcome (success, failure, critical success, slip); a row whose
// type is not 'roll' keeps only block_id_on_success, its default.
export const OUTCOME_POINTERS = ['block_id_on_success', 'block_id_on_failure', 'block_id_on_critical', 'block_id_on_slip'];
export const cleanActions = (list) => {
  const rows = (Array.isArray(list) ? list : [])
    .filter((a) => a && typeof a === 'object')
    .map((a) => ({
      ...a,
      id: String(a.id ?? '').trim(),
      type: String(a.type ?? a.kind ?? '').trim(),
      label: String(a.label ?? '').trim(),
    }))
    .filter((a) => a.id);
  const ids = new Set(rows.map((a) => a.id));
  return rows.map((a) => {
    const { id, type, label, excludes, hidden_for: hiddenFor } = a;
    const ex = Array.isArray(excludes) ? [...new Set(excludes)].filter((x) => x !== id && ids.has(x)) : [];
    const hidden = cleanCharacterIds(hiddenFor);
    const pointers = Object.fromEntries(OUTCOME_POINTERS
      .filter((k) => type === 'roll' || k === 'block_id_on_success')
      .map((k) => [k, String(a[k] ?? '').trim()])
      .filter(([, v]) => v));
    return { id, ...(type && { type }), label, ...(ex.length && { excludes: ex }), ...(hidden.length && { hidden_for: hidden }), ...pointers };
  });
};

// An action's `hidden_for` (and a block's `characters`): web character ids it is not offered to. Numeric ids as numbers; a comma string works too.
export const cleanCharacterIds = (list) => [...new Set((Array.isArray(list) ? list : String(list ?? '').split(','))
  .map((x) => String(x ?? '').trim()).filter(Boolean))].map((x) => (/^\d+$/.test(x) ? Number(x) : x));

// A narrativeBlock's `characters`: the web character ids it is addressed to (narrative_blocks_to_characters), cleaned by
// cleanCharacterIds; empty or absent = the whole campaign. Older JSONs have `players` instead, the PJs' emails: read
// once (cleanPlayers) and replaced by `characters` on the next Save.
export const cleanPlayers = (list) => [...new Set((Array.isArray(list) ? list : [])
  .map((e) => String(e ?? '').trim().toLowerCase()).filter(Boolean))];

// "Bernat d'Aran" -> 'BernatDAran': a name as an id segment.
const pascal = (name) => name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^A-Za-z0-9]+/)
  .filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join('');
export const titleOf = (id) => id.replace(/^narrativeBlock\./, '').replace(/([A-Z])/g, ' $1').trim() || id;

// A page's entity pattern: "*", "TASK-*" or "COD-*, OP-*" ("*" = any run of characters).
export const glob = (pattern) => new RegExp(`^(${pattern.split(',').map((g) => g.trim().replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')).join('|')})$`);
// Whether a listed page (entities: [...]) shows id through one of its patterns ("narrativeBlock.*") rather than by name.
const globbed = (list, id) => list.some((x) => x.includes('*') && glob(x).test(id));

// The relation that puts a node inside a superblock (dragged onto it): [superblock, node, NEST_LABEL].
export const NEST_LABEL = 'conté';
// The section of the per-character tracking pages (ops.track): the one the narrative blocks page used.
export const TRACKING_SECTION = 'narrativeBlock';
const DEFAULT_PAGE = { id: 'overview', section: 'Home', title: 'Everything', entities: '*' };
const clone = (raw) => structuredClone(raw);
// The raw page behind a page id; a file without pages gets its default overview page written out.
const pageOf = (raw, pageId) => {
  raw.pages ??= [{ ...DEFAULT_PAGE }];
  return raw.pages.find((p) => p.id === pageId);
};
const mapIds = (raw, fn) => {
  raw.relations = (raw.relations ?? []).map(([a, b, ...rest]) => [fn(a), fn(b), ...rest]).filter(([a, b]) => a && b);
  for (const p of raw.pages ?? []) {
    if (Array.isArray(p.entities)) p.entities = p.entities.map(fn).filter(Boolean);
    for (const k of ['include', 'exclude']) if (p[k]) p[k] = p[k].map(fn).filter(Boolean);
    if (p.positions) p.positions = Object.fromEntries(Object.entries(p.positions).map(([k, v]) => [fn(k), v]).filter(([k]) => k));
    if (p.sides) {
      p.sides = Object.fromEntries(Object.entries(p.sides).map(([k, v]) => [k.split('~').map(fn), v])
        .filter(([ends]) => ends.every(Boolean)).map(([ends, v]) => [ends.join('~'), v]));
    }
  }
};
const sameRel = (r, [a, b, label]) => r[0] === a && r[1] === b && (r[2] ?? '') === (label ?? '');

// Sides an arrow end can sit on, in the order "Rotate origin/destination" walks them (as on the WIP board).
export const SIDES = ['right', 'bottom', 'left', 'top'];
export const nextSide = (side) => SIDES[(SIDES.indexOf(side) + 1) % SIDES.length];

// A tracking page's blocks without a position, one column each, in the web's order (then the page's); the new columns
// start right of everything already placed. A choice goes inside its block (a superblock, drawn by main.jsx's layout),
// so it gets no position; only a choice whose block is not on the page gets a column of its own.
// Nodes with a position (dragged, or placed by an earlier sync) stay where they are.
const TRACK_STEP_X = 310;
const TRACK_STEP_Y = 90;
const placeTrack = (raw, page, webOrder) => {
  const positions = page.positions ?? {};
  const isChoice = (x) => x.startsWith('playerAction.');
  // A choice's block: the one linking to it ('to', or the older 'tria').
  const blockOf = (x) => (raw.relations ?? []).find(([a, b, l]) => b === x && (l === 'to' || l === 'tria') && !isChoice(a))?.[0];
  const nestedIn = (x) => (raw.relations ?? []).find(([a, b, l]) => b === x && l === NEST_LABEL && page.entities.includes(a))?.[0];
  const inside = (x) => !!nestedIn(x) || (isChoice(x) && page.entities.includes(blockOf(x)));
  if (!page.entities.some((x) => !positions[x] && !inside(x))) return;
  const rank = (x) => (webOrder.includes(x) ? webOrder.indexOf(x) : webOrder.length + page.entities.indexOf(x));
  const blocks = page.entities.filter((x) => !isChoice(x)).sort((a, b) => rank(a) - rank(b));
  const choices = page.entities.filter(isChoice);
  const placed = Object.entries(positions).filter(([k]) => page.entities.includes(k) && !inside(k)).map(([, p]) => p);
  let x = placed.length ? Math.max(...placed.map((p) => p.x)) + TRACK_STEP_X : 0;
  const y0 = placed.length ? Math.min(...placed.map((p) => p.y)) : 0;
  const put = (id, col, row) => { positions[id] = { x: col, y: y0 + row * TRACK_STEP_Y }; };
  const column = (ids) => {
    const fresh = ids.filter((id) => !positions[id]);
    if (!fresh.length) return;
    fresh.forEach((id, i) => put(id, x, i));
    x += TRACK_STEP_X;
  };
  for (const b of blocks) column([b]);
  column(choices.filter((c) => !inside(c)));
  page.positions = positions;
};

export const ops = {
  // One end of a relation's arrow on this page: page.sides["A~B"] = { from, to } (origin and destination side).
  side: (raw, pageId, rel, end, side) => {
    const next = clone(raw);
    const page = pageOf(next, pageId);
    page.sides = { ...page.sides, [rel]: { ...page.sides?.[rel], [end]: side } };
    return next;
  },
  move: (raw, pageId, moves) => {
    const next = clone(raw);
    const page = pageOf(next, pageId);
    page.positions = { ...page.positions, ...Object.fromEntries(moves.map(({ id, x, y }) => [id, { x: Math.round(x), y: Math.round(y) }])) };
    return next;
  },
  // Dragged onto another node: child inside parent's superblock. A node is inside one superblock at most, so its other
  // NEST_LABEL relations go; its own position goes too (the superblock places it).
  nest: (raw, pageId, child, parent) => {
    const next = clone(raw);
    next.relations = [...(next.relations ?? []).filter(([, b, l]) => !(b === child && l === NEST_LABEL)), [parent, child, NEST_LABEL]];
    const page = pageOf(next, pageId);
    if (page.positions) delete page.positions[child];
    return next;
  },
  // Dragged out of its superblock: back on its own at pos.
  unnest: (raw, pageId, child, parent, pos) => {
    const next = clone(raw);
    next.relations = (next.relations ?? []).filter((r) => !sameRel(r, [parent, child, NEST_LABEL]));
    const page = pageOf(next, pageId);
    page.positions = { ...page.positions, [child]: { x: Math.round(pos.x), y: Math.round(pos.y) } };
    return next;
  },
  // Reorganitza: the page's positions replaced by `moves` (the automatic layout), so every node is placed again and the
  // ones added later fit around them. Positions of nodes not in moves (children of a superblock, gone nodes) drop.
  relayout: (raw, pageId, moves) => {
    const next = clone(raw);
    const page = pageOf(next, pageId);
    page.positions = Object.fromEntries(moves.map(({ id, x, y }) => [id, { x: Math.round(x), y: Math.round(y) }]));
    return next;
  },
  // A new node of `kind` at pos, on this page: kind.New, kind.New2, …
  add: (raw, pageId, kind, pos) => {
    const next = clone(raw);
    next.entities ??= {};
    let id = `${prefixOf(kind)}.New`;
    for (let n = 2; next.entities[id] !== undefined; n++) id = `${prefixOf(kind)}.New${n}`;
    next.entities[id] = clone(NEW_KINDS[kind] ?? { text: '', why: '' });
    const page = pageOf(next, pageId);
    if (Array.isArray(page.entities)) page.entities.push(id);
    page.positions = { ...page.positions, [id]: { x: Math.round(pos.x), y: Math.round(pos.y) } };
    return { raw: next, id };
  },
  // A node with a given id and value at pos, on this page.
  put: (raw, pageId, id, value, pos) => {
    const next = clone(raw);
    next.entities = { ...next.entities, [id]: value };
    const page = pageOf(next, pageId);
    if (Array.isArray(page.entities)) page.entities.push(id);
    page.positions = { ...page.positions, [id]: { x: Math.round(pos.x), y: Math.round(pos.y) } };
    return next;
  },
  // text and why: a plain string when there is no why, else { text, why } keeping any other field (columns, icon).
  // `properties` and `methods` (UML entities) are replaced when given; an empty methods list is dropped.
  // `published` (narrativeBlock) is written when given as a boolean; `actions` (narrativeBlock) when given as an array,
  // an empty one removing it; so is `characters` (narrativeBlock, character ids), which also drops the legacy `players` emails.
  describe: (raw, id, { text, why, properties, methods, published, actions, characters }) => {
    const next = clone(raw);
    const old = next.entities?.[id];
    const rest = { ...(old && typeof old === 'object' ? old : {}), ...(properties && { properties }), ...(typeof published === 'boolean' && { published }) };
    if (methods) {
      if (methods.length) rest.methods = methods;
      else delete rest.methods;
    }
    if (Array.isArray(actions)) {
      if (actions.length) rest.actions = actions;
      else delete rest.actions;
    }
    if (Array.isArray(characters)) {
      delete rest.players;
      if (characters.length) rest.characters = characters;
      else delete rest.characters;
    }
    next.entities = { ...next.entities, [id]: why || Object.keys(rest).some((k) => k !== 'text' && k !== 'why') ? { ...rest, text, why: why || undefined } : text };
    return next;
  },
  // One property of an entity besides its text: `tags` (labels, post-its) or `status` (LED). An empty value removes it;
  // a string entity becomes { text, … }, and turns back into a string when only its text is left.
  field: (raw, id, key, value) => {
    const next = clone(raw);
    const old = next.entities?.[id];
    const { [key]: _, ...rest } = typeof old === 'object' ? old : { text: old ?? '' };
    const empty = value === undefined || value === '' || (Array.isArray(value) && !value.length);
    const entry = empty ? rest : { ...rest, [key]: value };
    next.entities = { ...next.entities, [id]: Object.keys(entry).some((k) => k !== 'text') ? entry : entry.text };
    return next;
  },
  // Narrative blocks from the web's narrative_blocks table, added only: the JSON wins, since blocks are designed here.
  // A node only in the table is added to the entities with its text (content), why (dj_notes), published flag, active
  // flag (is_active), actions (action_selector) and characters (narrative_blocks_to_characters, as character ids);
  // ops.track puts it on its characters' pages. A known node only gets the fields it lacks (an empty text counts as
  // lacking), and its `active` flag: the web's run-time state, which the deck never designs.
  // A title is added only when it differs from the one the id gives. Returns the counts for the toolbar.
  sync: (raw, blocks) => {
    const next = clone(raw);
    next.entities ??= {};
    const counts = { updated: 0, added: 0, unchanged: 0 };
    for (const b of blocks) {
      const id = b.node_id;
      if (typeof id !== 'string' || !ID.test(id)) continue;
      const published = b.published !== false;
      const actions = cleanActions(b.action_selector);
      const characters = cleanCharacterIds((b.target_characters ?? []).map((c) => c.character_id));
      const web = {
        text: b.content ?? '', ...(b.dj_notes && { why: b.dj_notes }), published, status: published ? 'published' : 'draft',
        active: b.is_active === true, ...(b.title && b.title !== titleOf(id) && { title: b.title }),
        ...(actions.length && { actions }), ...(characters.length && { characters }),
      };
      const old = next.entities[id];
      if (old === undefined) {
        next.entities[id] = web;
        counts.added++;
        continue;
      }
      const base = typeof old === 'object' && old ? old : { text: old ?? '' };
      const lacks = (k) => base[k] === undefined || (k === 'text' && base[k] === '');
      // A block addressed by its legacy `players` emails already has its recipients.
      const added = Object.fromEntries(Object.entries(web).filter(([k]) => k !== 'active' && lacks(k) && !(k === 'characters' && base.players)));
      const value = { ...base, ...added, active: web.active };
      if (JSON.stringify(value) === JSON.stringify(base)) counts.unchanged++;
      else {
        next.entities[id] = value;
        counts.updated++;
      }
    }
    return { raw: next, counts };
  },
  // Player choices from the web's player_actions table, added only: one node per row,
  // playerAction.<Block>.<Player>.<option>, linked from its narrative block ('to', or the older 'tria' if already
  // there). A known node only gets the fields it lacks. A row whose block is not in this file is skipped and counted,
  // so a block sync should run first.
  // Returns also `rows`: [{ id, block, characterId }] per synced row, for ops.track.
  syncActions: (raw, actions) => {
    const next = clone(raw);
    next.entities ??= {};
    next.relations ??= [];
    const counts = { updated: 0, added: 0, unchanged: 0, orphan: 0 };
    const rows = [];
    const taken = new Map(); // id -> user_id, so two players with the same name in one block don't collide
    for (const a of actions) {
      const block = a.node_id;
      if (typeof block !== 'string' || next.entities[block] === undefined) {
        counts.orphan++;
        continue;
      }
      const player = a.character_name || a.user_name || `U${a.user_id}`;
      let who = `playerAction.${block.replace(/^narrativeBlock\./, '')}.${pascal(player) || `U${a.user_id}`}`;
      if (taken.has(who) && taken.get(who) !== a.user_id) who += `U${a.user_id}`;
      taken.set(who, a.user_id);
      // One node per choice: the web keeps one row per (block, player, option), so the option ends the id.
      const option = String(a.selected_option_id ?? '').replace(/[^\w-]/g, '_') || `a${a.id}`;
      const id = `${who}.${option}`;
      rows.push({ id, block, characterId: a.character_id ?? null });
      const props = [['Jugador', a.user_name], ['Personatge', a.character_name], ['Tirada', a.dice_roll], ['Opció', a.selected_option_id]]
        .filter(([, v]) => v);
      const web = { text: a.selected_option_text ?? '', ...(a.notes && { why: a.notes }), status: 'published', props };
      const old = next.entities[id];
      let changed = false;
      if (old === undefined) {
        next.entities[id] = web;
        counts.added++;
        changed = true;
      } else {
        const base = typeof old === 'object' && old ? old : { text: old ?? '' };
        const added = Object.fromEntries(Object.entries(web).filter(([k]) => base[k] === undefined || (k === 'text' && base[k] === '')));
        if (Object.keys(added).length) {
          next.entities[id] = { ...base, ...added };
          changed = true;
        }
      }
      const linked = next.relations.some((r) => sameRel(r, [block, id, 'to']) || sameRel(r, [block, id, 'tria']));
      if (!linked) {
        next.relations.push([block, id, 'to']);
        changed = true;
      }
      if (old !== undefined) counts[changed ? 'updated' : 'unchanged']++;
    }
    return { raw: next, counts, rows };
  },
  // Tracking: one page per character (section TRACKING_SECTION, page.character = its web id), listing the published
  // blocks the character can see (no recipients = the whole campaign, else narrative_blocks_to_characters) and its
  // own choices (rows from syncActions). A choice links ('to') to the block its option leads to when that block is on
  // the page: block_id_on_success, or for a roll the one pointer it has, if only one.
  // Added only: nodes already on a page stay, with their positions, even if the web no longer shows them to that
  // character (the DJ moves designed blocks here before publishing or activating them). A page keeps its title.
  // characters: [{ id, name }].
  track: (raw, blocks, rows, characters) => {
    const next = clone(raw);
    next.pages ??= [{ ...DEFAULT_PAGE }];
    next.relations ??= [];
    const counts = { pages: 0, added: 0, links: 0 };
    const published = blocks.filter((b) => b.published !== false && typeof b.node_id === 'string' && next.entities?.[b.node_id] !== undefined);
    const optionOf = (blockId, optionId) => cleanActions(next.entities[blockId]?.actions).find((o) => o.id === optionId);
    for (const ch of characters) {
      const sees = (b) => !(b.target_characters ?? []).length || b.target_characters.some((t) => String(t.character_id) === String(ch.id));
      const blockIds = published.filter(sees).map((b) => b.node_id);
      const mine = rows.filter((r) => String(r.characterId) === String(ch.id) && blockIds.includes(r.block));
      const ids = [...new Set([...blockIds, ...mine.map((r) => r.id)])];
      let page = next.pages.find((p) => p.section === TRACKING_SECTION && String(p.character) === String(ch.id));
      const onPage = new Set([...(Array.isArray(page?.entities) ? page.entities : []), ...ids]);
      for (const r of mine) {
        const option = optionOf(r.block, (next.entities[r.id]?.props ?? []).find(([k]) => k === 'Opció')?.[1]);
        const pointers = option ? OUTCOME_POINTERS.map((k) => option[k]).filter(Boolean) : [];
        const to = option?.block_id_on_success && option.type !== 'roll' ? option.block_id_on_success : pointers.length === 1 ? pointers[0] : null;
        const rel = [r.id, to, 'to'];
        if (to && onPage.has(to) && !next.relations.some((x) => sameRel(x, rel))) {
          next.relations.push(rel);
          counts.links++;
        }
      }
      if (!page) {
        page = { id: `tracking-${ch.id}`, section: TRACKING_SECTION, title: ch.name, character: ch.id, direction: 'LR', entities: [] };
        next.pages.push(page);
        counts.pages++;
      }
      if (!Array.isArray(page.entities)) continue; // a glob page: it shows what it matches
      const missing = ids.filter((x) => !page.entities.includes(x));
      counts.added += missing.length;
      page.entities.push(...missing);
      placeTrack(next, page, blocks.map((b) => b.node_id));
    }
    return { raw: next, counts };
  },
  // Renames the declaration (keeping key order) and every reference in this file.
  rename: (raw, from, to) => {
    const next = clone(raw);
    if (next.entities) next.entities = Object.fromEntries(Object.entries(next.entities).map(([k, v]) => [k === from ? to : k, v]));
    mapIds(next, (x) => (x === from ? to : x));
    return next;
  },
  // Out of this file: its declaration, relations, page lists and positions. Other docs keep theirs.
  remove: (raw, id) => {
    const next = clone(raw);
    if (next.entities) delete next.entities[id];
    mapIds(next, (x) => (x === id ? null : x));
    return next;
  },
  // Off one page only, the declaration and relations stay: out of a listed page, or into a glob page's `exclude`.
  hide: (raw, pageId, id) => {
    const next = clone(raw);
    const page = pageOf(next, pageId);
    if (Array.isArray(page.entities)) {
      page.entities = page.entities.filter((x) => x !== id);
      if (globbed(page.entities, id)) page.exclude = [...new Set([...(page.exclude ?? []), id])];
    } else {
      page.exclude = [...new Set([...(page.exclude ?? []), id])];
      page.include = page.include?.filter((x) => x !== id);
    }
    if (page.positions) delete page.positions[id];
    if (page.sides) page.sides = Object.fromEntries(Object.entries(page.sides).filter(([k]) => !k.split('~').includes(id)));
    return next;
  },
  // Onto another page at pos: a listed page gets the id; a glob page drops it from `exclude`, or adds it to `include` when its glob misses it.
  show: (raw, pageId, id, matches, pos) => {
    const next = clone(raw);
    const page = pageOf(next, pageId);
    if (Array.isArray(page.entities)) {
      page.entities = [...new Set([...page.entities, id])];
      page.exclude = page.exclude?.filter((x) => x !== id);
    } else {
      page.exclude = page.exclude?.filter((x) => x !== id);
      if (!matches) page.include = [...new Set([...(page.include ?? []), id])];
    }
    if (pos) page.positions = { ...page.positions, [id]: { x: Math.round(pos.x), y: Math.round(pos.y) } };
    return next;
  },
  link: (raw, rel) => {
    const next = clone(raw);
    next.relations = [...(next.relations ?? []).filter((r) => !sameRel(r, rel)), rel[2] ? rel : rel.slice(0, 2)];
    return next;
  },
  unlink: (raw, rel) => ({ ...clone(raw), relations: (raw.relations ?? []).filter((r) => !sameRel(r, rel)) }),
  relabel: (raw, rel, label) => ({
    ...clone(raw),
    relations: (raw.relations ?? []).map((r) => (sameRel(r, rel) ? (label ? [r[0], r[1], label] : [r[0], r[1]]) : r)),
  }),
};

// The web's tables, fetched as DJ by agent-bridge.mjs: narrative_blocks and player_actions of a campaign.
const loadWeb = (path, key) => (campaignId = 1) => fetch(`${process.env.AGENT_BRIDGE_URL}/web/${path}?campaignId=${campaignId}`)
  .then(async (r) => {
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || `bridge answered ${r.status}`);
    return data[key];
  });
export const loadNarrativeBlocks = loadWeb('narrative-blocks', 'blocks');
// The campaign's PJs: [{ user_id, email, display_name, character_name }].
export const loadParticipants = loadWeb('participants', 'players');
// Sets a narrative block's is_active on the web, by node; resolves to the stored value.
export const setBlockActive = (nodeId, isActive, campaignId = 1) => fetch(`${process.env.AGENT_BRIDGE_URL}/web/block-active`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ campaignId, nodeId, isActive }),
}).then(async (r) => {
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `bridge answered ${r.status}`);
  return data.narrativeBlock.is_active;
});
export const loadPlayerActions = loadWeb('player-actions', 'actions');
export const loadSdd = (file) => fetch(`${SDD_BRIDGE}?file=${encodeURIComponent(file)}`)
  .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`bridge answered ${r.status}`))));

// ponytail: last write wins, like the board; two tabs editing one file overwrite each other.
export const saveSdd = (file, raw) => fetch(`${SDD_BRIDGE}?file=${encodeURIComponent(file)}`, {
  method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(raw),
}).then((r) => (r.ok ? null : r.text().then((t) => Promise.reject(new Error(t || `save failed: ${r.status}`)))));

// Every src/content/<folder>/**/<doc>.js is a top-level tab under <folder>; tab order = path order.
const modules = import.meta.glob('./*/**/*.js', { eager: true });

// Every docs/**/_sdd.json and docs/**/_ops.json is a doc too, filed under its docs path (docs/_WIP/x/design → wip/x/design), and so is
// the diagram of a root domain folder: docs/<reign>/<folder>/<folder>.json (docs/domains/tender/tender.json), and so
// is a WIP sub-board: docs/_WIP/board/<name>/<name>.json.
// Bundled as the starting point; under `npm run dev` the app reads and saves it live through agent-bridge.mjs (src/diagram.js).
// Raw import: an empty or broken file is skipped instead of breaking the app.
const isDiagram = (path) => {
  const [dir, name] = path.split('/').slice(-2);
  return name === '_sdd.json' || name === '_ops.json' || name === `${dir}.json`;
};
const diagramFiles = Object.fromEntries(Object.entries(
  import.meta.glob(['../../docs/**/_sdd.json', '../../docs/**/_ops.json', '../../docs/*/*/*.json', '../../docs/_WIP/board/*/*.json'], { eager: true, query: '?raw', import: 'default' }),
).filter(([path]) => isDiagram(path)));

// raw: the file content, kept as is for saving. The doc is derived from it: JSON has no Object.keys, so a page's
// `"entities"` may be a glob string over this file's entity ids: "*" (every entity), "TASK-*", or "COD-*, OP-*".
// `"include"` / `"exclude"`: ids a glob page adds or leaves out (from the panel's "Show on page" and "this page only"). No pages means one overview page.
const glob = (pattern) => new RegExp(`^(${pattern.split(',').map((g) => g.trim().replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')).join('|')})$`);
export const diagramDoc = (file, raw) => {
  const dirs = file.split('/').slice(1, -1).map((d, i) => (i === 0 ? d.replace(/^_/, '').toLowerCase() : d));
  const entities = raw.entities ?? {};
  const pages = (raw.pages ?? [{ id: 'overview', section: 'Home', title: 'Everything', entities: '*' }])
    // A WIP board page lists nothing: it shows every entity of its file, like "*".
    .map((p) => (p.board && !p.entities ? { ...p, entities: '*' } : p))
    .map((p) => (typeof p.entities === 'string' ? { ...p, entities: Object.keys(entities).filter((k) => (glob(p.entities).test(k) || p.include?.includes(k)) && !p.exclude?.includes(k)) } : p));
  return {
    id: raw.id ?? dirs.slice(1).join('-').toLowerCase(),
    title: raw.title ?? dirs.at(-1),
    subtitle: raw.subtitle ?? file,
    entities,
    relations: raw.relations ?? [],
    pages,
    dirs,
    file,
    raw,
  };
};

const parse = ([path, text]) => {
  if (!text.trim()) return null;
  try {
    return diagramDoc(path.replace(/^(\.\.\/)+/, ''), JSON.parse(text));
  } catch (e) {
    console.warn(`${path}: ${e.message}`);
    return null;
  }
};

const sortKey = (d) => [...d.dirs, d.file ? '_sdd.json' : d.key].join('/');

export const docs = [
  ...Object.entries(modules).map(([path, mod]) => ({ ...mod, dirs: path.split('/').slice(1, -1), key: path.split('/').at(-1) })),
  ...Object.entries(diagramFiles).map(parse).filter(Boolean),
].sort((a, b) => sortKey(a).localeCompare(sortKey(b)));

// A saved or reloaded _sdd.json replaces its doc in place, so every view reading `docs` sees it.
export const replaceDiagram = (file, raw) => {
  const i = docs.findIndex((d) => d.file === file);
  if (i >= 0) docs[i] = diagramDoc(file, raw);
  return docs[i];
};

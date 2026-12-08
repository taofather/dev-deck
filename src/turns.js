// A chat log ([[role, text]], flat) grouped into turns: a `user` entry and everything after it until the next one.
// Entries before the first `user` form turn 0, with no ask. n: the turn's index, stable since transcripts only append.
export function turnsOf(log) {
  const turns = [];
  log.forEach(([role, text], i) => {
    if (role === 'user' || !turns.length) turns.push({ n: turns.length, ask: role === 'user' ? text : null, start: i, end: i, agent: [], tools: 0, error: false });
    const t = turns.at(-1);
    t.end = i;
    if (role === 'agent') t.agent.push(text);
    if (role === 'tool') t.tools++;
    if (role === 'error') t.error = true;
  });
  return turns.map(({ agent, ...t }) => ({ ...t, agentText: agent.join('\n\n') }));
}

// Per-session turn marks (open, done, follow), the 40 most recent sessions.
// store: { [session]: { at, marks: { [n]: mark } } }.
export function withMark(store, session, n, mark, now = Date.now()) {
  const marks = { ...store[session]?.marks, [n]: mark };
  if (!mark) delete marks[n];
  const next = { ...store, [session]: { at: now, marks } };
  if (!Object.keys(marks).length) delete next[session];
  return Object.fromEntries(Object.entries(next).sort(([, a], [, b]) => b.at - a.at).slice(0, 40));
}

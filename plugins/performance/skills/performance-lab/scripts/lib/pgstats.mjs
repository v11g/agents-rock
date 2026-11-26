export const PG_RESET = 'SELECT pg_stat_statements_reset()';
export const PG_QUERY =
  "SELECT coalesce(json_agg(t), '[]') FROM (SELECT query, calls, total_exec_time, mean_exec_time, rows " +
  "FROM pg_stat_statements WHERE query NOT ILIKE '%pg_stat_statements%' ORDER BY total_exec_time DESC LIMIT 20) t";

// stdout of psql -At: one line of JSON.
export function parsePg(stdout) {
  let rows;
  try {
    rows = JSON.parse(stdout);
  } catch {
    throw new Error(`cannot read query stats from psql: ${JSON.stringify(String(stdout).slice(0, 200))}`);
  }
  return rows.map((q) => ({
    query: q.query, calls: q.calls, totalMs: q.total_exec_time, meanMs: q.mean_exec_time, rows: q.rows,
  }));
}

// Diagnostic ratios only, never a savings ceiling: a query may run outside or beside a request.
export function queryShares(queries, endpoints) {
  const ms = endpoints.reduce((s, e) => s + e.latencySumMs, 0);
  const ok = endpoints.reduce((s, e) => s + e.ok, 0);
  // No latency or no successful request: no ratio rather than NaN/Infinity.
  return queries.map((q) => ({ ...q, share: ms ? q.totalMs / ms : null, callsPerRequest: ok ? q.calls / ok : null, diagnostic: true }));
}

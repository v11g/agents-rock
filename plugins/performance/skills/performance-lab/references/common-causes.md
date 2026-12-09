# Common causes

Each cause lists the refs in `findings` that confirm it. One ref alone is `measured-one-source`.

| Cause | Confirm with |
| --- | --- |
| **N+1 queries**: one query per row in a loop | a `query` with a very high call count and low time each, plus the `fn` that loops; `endpoint` latency grows with items in the `ladder` |
| **Unbounded query**: no LIMIT or paging | a `query` returning rows that grow with scale; `ladder` rising at 10x and 100x |
| **Missing index**: scan on a filter or join | a `query` whose time grows with scale while its call count stays flat |
| **Whole collection loaded to count**: fetch all, then `.length` | an `fn` that serialises or maps big arrays, plus a `query` selecting every row |
| **Startup work done per request**: config, regex, client setup | an `fn` with high CPU share in the request path whose result never changes |
| **Sync I/O in a handler**: `readFileSync`, blocking calls | an `fn` on the sync call; one endpoint slows others under the same workload |
| **Serial awaits**: independent calls one after another | an `endpoint` slower than the sum of its `query` times; low CPU share but high latency |

A cause with no matching ref is `suspected`, not a proposal.

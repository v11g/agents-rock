// The fixed words of each report area. means: one sentence per state. No agent text reaches these.
const LATER = { name: '', means: { 'not run': 'Not measured by this version yet.' }, method: { steps: [], probe: '' } };

export const TEXT = {
  speed: {
    name: 'CPU',
    means: {
      attention: 'Much of the CPU goes to a few functions. Fixing them frees the server for other requests.',
      ok: 'Nothing to do: no single function of yours takes a large share of the CPU.',
      regression: 'The app uses more CPU than you allow, so it can be slowed down while users wait.',
      unavailable: 'A CPU profile could not be read, so we do not know where all the CPU time goes.',
      unjudged: 'The CPU readings were too small or missing, so we do not know whether the app stays within your limit.',
    },
    method: { probe: 'A profiler inside your app', steps: ['A test client sends requests to your app.', 'We note which function is running, many times a second.',
      'A function\'s share is how often it was seen. This run is separate from timing, because noting slows the app.'] },
  },
  latency: {
    name: 'Response time',
    means: {
      attention: 'Users with a lot of data wait longer: at least one route slows down as the data grows.',
      excluded: 'A route was left out because its requests fail, and figures over all requests still include it. Fix the failures first.',
      ok: 'Nothing to do: no route gets much slower as the data grows.',
      unavailable: 'We do not know whether users with more data wait longer: there are not enough timings to compare.',
    },
    method: { probe: 'A stopwatch in the test client', steps: ['A separate test client times each request, from sending it to the last byte of the answer.',
      'Nothing is attached to your app during timing.', 'This is repeated in several rounds at each data size.'] },
  },
  memory: {
    name: 'Memory use',
    means: {
      regression: 'The app goes over the memory it is allowed, so it can be killed and restarted while users wait.',
      ok: 'Nothing to do now: the app never reached a memory limit. Memory growth is a separate check.',
      unavailable: 'Memory could not be read in full, so we do not know whether the app stays within bounds.',
    },
    method: { probe: 'The Linux memory counter', steps: ['A test client sends requests to your app.', 'Linux counts the memory of the whole container, so every worker process is included.',
      'We read the highest point of each round. Each round starts a fresh app, so the peak includes start-up.'] },
  },
  leaks: { ...LATER, name: 'Memory growth' },
  io: {
    name: 'Disk',
    means: {
      regression: 'Requests use more disk than allowed, which can slow the server down for everyone.',
      ok: 'Nothing to do: disk traffic stays within what is allowed.',
      unavailable: 'Disk traffic could not be read in full, so we do not know how much requests use the disk.',
    },
    method: { probe: 'The Linux disk counter', steps: ['A test client sends requests to your app.', 'Linux counts the bytes the container reads from and writes to disk. Reads from the memory cache count as zero.',
      'Writes are counted when Linux actually saves them to disk, so a short window can miss writes still in memory.'] },
  },
  database: {
    name: 'Database',
    means: {
      'n+1': 'One query runs once per item instead of once per request, so the database gets busier as projects grow.',
      attention: 'One query takes a large part of each request, so making it faster makes the request faster.',
      ok: 'Nothing to do: no query repeats within a request or takes a large part of it.',
      unavailable: 'The query counts could not be read, so we do not know how the database is used.',
      script: 'Queries are counted for server apps only.',
      'not run': 'This app has no Postgres database in the run, so there was nothing to count.',
    },
    method: { probe: 'The query counter in Postgres', steps: ['We clear the query counts in Postgres.', 'A test client sends requests to your app.',
      'We read how often each query ran and how long it took.'] },
  },
  size: { ...LATER, name: 'Build size' },
  history: { ...LATER, name: 'Earlier code', means: { ...LATER.means, ok: 'The table shows how each route changed since that run.',
    attention: 'Some routes got slower or started failing since that run. The table shows which.',
    inconclusive: 'No shared routes were measured in both runs, so we do not know whether anything got slower.' } },
};

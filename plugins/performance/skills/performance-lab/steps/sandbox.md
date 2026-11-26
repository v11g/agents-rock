# Fill sandbox.json

Write `<runDir>/sandbox.json`; `lab.mjs config <runDir>` validates it. Read the project's
Dockerfile, compose files, `.env.example`, ORM settings and README first.

## Fields

| Field | Meaning |
| --- | --- |
| `runtime` | `node` or `python` |
| `kind` | `server` (needs `port` and `readyPath`) or `script` (ends by itself) |
| `command` | argv list that starts the app, production mode: no reload, no debug, one worker |
| `env` | object; harmless values for anything pointing outside (keys, hosts, URLs) |
| `services` | list of `{name, image, env?}` the app needs (Postgres, Redis, ...); names `app` and `loader` are reserved |
| `dockerfile` | the project's own, relative to the project; omit to use the generic one |
| `buildArgs` | object of build args for that Dockerfile |
| `bootstrap` | argv run once before the app (migrations) |
| `volumes` | list of `{name, path}`, see below |
| `postgres` | `{service, user, db, password}`, so query stats are collected |
| `exclude` | file names left out of the copy of the project |
| `runtimeBin`, `appDir` | interpreter name and app folder when the image does not use the defaults |
| `python` | `{script|module, args}` when `command` is not a plain python or uvicorn/hypercorn/waitress-serve call |

## Where the app keeps its data

Find every place the app writes local state: SQLite files, uploads, caches, a data folder.
Look in config, env defaults and ORM settings. Declare each as a `volumes` entry. A project
that stores data locally without a declared volume is measured as an empty app.

## Services

Take them from compose files, env variables and ORM config: Postgres, Redis, a queue.
Pin an image tag the project already uses. Outside APIs (payment, mail, SMS) get no service:
the sandbox has no internet, those calls fail and are reported.

## Python

Servers run in one process under `perf_run.py` so the sampler can see them. Use
`python -m uvicorn app:app`, `waitress-serve` or `hypercorn`, no `--workers`, no `--reload`,
no gunicorn. When the command is anything else, set `python`. `requirements.txt` may hold
only plain `name==version` lines.

## Dockerfile

Prefer the project's own. It must build with no network and no remote `ADD`; if `up` says
it cannot be built safely, say what it reported, then drop `dockerfile` (generic build) or ask.

## Seed order

1. The project's own seed script, run against the sandbox database:
   `lab.mjs seed <runDir> -- <argv>` (runs in a one-off app container).
2. The app's own API: write `seed.json` as `{requests: [{method, path, body?}], repeat: N}`
   and run `lab.mjs seed-api <runDir> seed.json`; the first non-2xx stops it.
3. Generated rows, only when neither exists.

## Stop and ask

- `up` reports a credential file or secret in the project: show path:line, let the human fix it or add it to `exclude`.
- `up` reports the sandbox can reach this machine's services, or Docker older than 28: the human decides on `--allow-host-reach`.
- The app needs a service you cannot identify, or a local state folder you cannot find.
- The app never answers: show the log lines `up` printed.

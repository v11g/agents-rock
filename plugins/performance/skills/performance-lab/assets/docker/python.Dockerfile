# syntax=docker/dockerfile:1.10@sha256:865e5dd094beca432e8c0a1d5e1c465db5f998dca4e439981029b3b81fb39ed5
# Generic Python image: dependencies arrive as wheels only; the project's build backend only runs without network.
# The "helpers" build context holds py_deps.py and py_build_reqs.py.
FROM python:3.12-slim AS base
WORKDIR /app

FROM base AS deps
COPY --from=helpers py_deps.py py_build_reqs.py /opt/perf/
COPY . .
RUN python -I /opt/perf/py_deps.py --mode . > /opt/perf/mode \
 && python -I /opt/perf/py_deps.py --deps . > /opt/perf/deps.txt \
 && python -I /opt/perf/py_deps.py --build . > /opt/perf/build.txt \
 && pip download --only-binary=:all: -d /wheels -r /opt/perf/deps.txt

# Build requirements the backend asks for at build time, computed offline.
FROM deps AS hooks
RUN --network=none if [ "$(cat /opt/perf/mode)" = packaged ]; then \
      pip install --no-index --find-links /wheels -r /opt/perf/build.txt \
      && python /opt/perf/py_build_reqs.py /opt/perf/extra.txt; \
    else : > /opt/perf/extra.txt; fi

# The hook's list is untrusted: policy-checked, then fetched as wheels with no project code running.
FROM deps AS fetch
COPY --from=hooks /opt/perf/extra.txt /opt/perf/extra.txt
RUN python -I /opt/perf/py_deps.py --check /opt/perf/extra.txt \
 && if [ -s /opt/perf/extra.txt ]; then pip download --only-binary=:all: -d /wheels -r /opt/perf/extra.txt; fi

FROM base
COPY --from=fetch /wheels /wheels
COPY --from=fetch /opt/perf /opt/perf
COPY . .
RUN --network=none if [ "$(cat /opt/perf/mode)" = packaged ]; then \
      pip install --no-index --find-links /wheels -r /opt/perf/build.txt -r /opt/perf/extra.txt \
      && pip wheel --no-index --no-build-isolation --no-deps --find-links /wheels -w /opt/perf/own . \
      && pip install --no-index --find-links /wheels /opt/perf/own/*.whl; \
    else pip install --no-index --find-links /wheels -r requirements.txt; fi

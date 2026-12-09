ARG BASE
FROM busybox:1.36 AS prep
RUN mkdir -p /out/perf && chmod 777 /out/perf

# No RUN below: shell-free and distroless bases must work. USER/WORKDIR lines are appended per run.
FROM ${BASE}
USER root
# Copying /out/ (not /perf itself) keeps the folder's 777 mode: a non-root app writes profiles there.
COPY --from=prep /out/ /
COPY perf-lib/ /perf-lib/

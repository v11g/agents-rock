# cgroup v2 inside the app container

Spike on 2026-12-30: kernel 6.17.0-41-generic, Docker Engine 29.7.2, overlayfs, cgroup v2 with the
systemd driver. Containers ran as `--user 1000`, images `node:22-alpine` and `python:3.12-slim`.

## Readable files

All four files in `/sys/fs/cgroup` were readable in both images:

| File | Content seen |
|------|--------------|
| `memory.current` | one number (bytes) |
| `memory.peak` | one number (bytes) |
| `cpu.stat` | `usage_usec` and other counters |
| `io.stat` | one line per device with `rbytes=`, `wbytes=` |

## What io.stat counts

A 64 MiB write to `/tmp` (on the overlay), same result in both images for the direct write:

| Write | Counted in `wbytes=` |
|-------|----------------------|
| `dd ... oflag=direct` | yes, at once |
| buffered, read right away (node image only) | no |
| buffered, after `sync` and a 2 s wait (node image only) | yes |

So overlayfs does not hide writes, but a buffered write is counted only once the kernel flushes it
to disk. A window that ends before the flush misses it.

### One write appears on several devices

This machine stacks LVM (252:1) on dm-crypt (252:0) on an NVMe disk (259:0). After the direct write:

    259:0 ... wbytes=0
    252:0 ... wbytes=67309568
    252:1 ... wbytes=67108864

Adding `wbytes=` across devices gives about 128 MiB for a 64 MiB write. The largest single device
matches the real size here.

## Consequences

Decided in the plan; not measured in this spike.

1. **`memory.peak` is not reset.** On kernel 6.12 or later a reset is local to the file descriptor
   that wrote it, so a separate `docker exec` cannot reset it. Every window recreates the app
   container, and `memory.peak` is that window's peak including startup.
2. **No 250 ms `memory.current` sampler.** Each `docker exec` joins the app cgroup and bills its CPU
   to it. Each window reads the cgroup three times (two before, one after) and subtracts the reader's
   own cost.

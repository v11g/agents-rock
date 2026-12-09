"""E2E fixture: a second installed package of the same dist (dropped by --scope src/shop)."""


def other_slow() -> int:
    x = 0
    for i in range(200_000):
        x += i * i
    return x

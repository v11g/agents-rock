import time


def finale():
    end = time.perf_counter() + 0.3
    while time.perf_counter() < end:
        pass


if __name__ == '__main__':
    time.sleep(0.1)
    finale()

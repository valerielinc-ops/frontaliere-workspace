"""Fallback for corpus-clone when the system lockf(1) is unavailable."""

import fcntl
import os
import sys
import time


def run(timeout, path, command):
    deadline = time.monotonic() + timeout
    # Apple's lockf(1) uses open(O_EXLOCK), which shares flock(2) semantics.
    # https://github.com/apple-oss-distributions/shell_cmds/blob/main/lockf/lockf.c
    # https://github.com/apple-oss-distributions/xnu/blob/main/bsd/man/man2/open.2
    # Keep the inode in place, like lockf -k.
    fd = os.open(path, os.O_RDONLY | os.O_CREAT, 0o666)
    try:
        while True:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                remaining = deadline - time.monotonic()
                if remaining > 0:
                    time.sleep(min(remaining, 0.1))
                if time.monotonic() >= deadline:
                    print(f"corpus-clone: lock occupato: {path}", file=sys.stderr)
                    return 75

        # The command and its forked children retain the same open description.
        # The kernel releases the lock when the last inherited fd closes.
        os.set_inheritable(fd, True)
        os.execvp(command[0], command)
    finally:
        os.close(fd)


if __name__ == "__main__":
    try:
        sys.exit(run(int(sys.argv[1]), sys.argv[2], sys.argv[3:]))
    except OSError as error:
        print(f"corpus-clone: {error}", file=sys.stderr)
        sys.exit(1)

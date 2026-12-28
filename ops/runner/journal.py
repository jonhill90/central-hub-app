"""Single-writer journal. Only an incomplete final record may be discarded."""
import fcntl
import hashlib
import json
import os
from contextlib import contextmanager

from .lint import require


@contextmanager
def journal(path):
    with open(path, "a+b", opener=lambda p, flags: os.open(p, flags, 0o600)) as stream:
        fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
        stream.seek(0)
        previous = "0" * 64
        latest = {}
        for line in stream:
            if not line.endswith(b"\n"):
                stream.truncate(stream.tell() - len(line))
                break
            checksum, data = line.rstrip(b"\n").split(b" ", 1)
            previous = hashlib.sha256(previous.encode() + data).hexdigest()
            require(previous.encode() == checksum, "journal integrity")
            row = json.loads(data)
            latest[row["wave"]] = row

        def save(row):
            nonlocal previous
            data = json.dumps(row, sort_keys=True).encode()
            previous = hashlib.sha256(previous.encode() + data).hexdigest()
            stream.write(previous.encode() + b" " + data + b"\n")
            stream.flush()
            os.fsync(stream.fileno())
            latest[row["wave"]] = row.copy()

        yield latest, save

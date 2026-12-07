"""Fetch ttyd's static release binary for the watch sidecar's build stage (spec 0058), checked by SHA-256.

Debian bookworm has no ttyd package, so Dockerfile.watch takes the upstream project's own static build (MIT,
github.com/tsl0922/ttyd), one pinned version, each architecture's file checked against the SHA256SUMS published with that
release (copied here, so a changed file fails the build). Standard library only; run as
`python3 fetch-ttyd.py <docker TARGETARCH> <out path>`.
"""

import hashlib
import os
import sys
import urllib.request

VERSION = "1.7.7"
SHA256 = {  # the release's SHA256SUMS
    "amd64": ("ttyd.x86_64", "8a217c968aba172e0dbf3f34447218dc015bc4d5e59bf51db2f2cd12b7be4f55"),
    "arm64": ("ttyd.aarch64", "b38acadd89d1d396a0f5649aa52c539edbad07f4bc7348b27b4f4b7219dd4165"),
}


def main(arch: str, out: str) -> int:
    if arch not in SHA256:
        print(f"fetch-ttyd: no pinned ttyd {VERSION} for architecture {arch!r}", file=sys.stderr)
        return 1
    name, want = SHA256[arch]
    url = f"https://github.com/tsl0922/ttyd/releases/download/{VERSION}/{name}"
    with urllib.request.urlopen(url, timeout=120) as answer:  # noqa: S310 - a fixed https URL
        data = answer.read(16 * 1024 * 1024)
    got = hashlib.sha256(data).hexdigest()
    if got != want:
        print(f"fetch-ttyd: {name} has sha256 {got}, not the pinned {want}", file=sys.stderr)
        return 1
    with open(out, "wb") as handle:
        handle.write(data)
    os.chmod(out, 0o755)
    print(f"fetch-ttyd: ttyd {VERSION} ({name}) checked by sha256")
    return 0


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:3]) if len(sys.argv) == 3 else 2)

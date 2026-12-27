"""An agent's box as Kubernetes manifests (spec 0042): a hardened Job and its default-deny NetworkPolicy, built from a
`workbench_agents` row, for a person to read and apply. Standard library only; nothing here calls a cluster.

`box_spec(agent)` is deterministic (the same row gives the same bytes, with no time in them) and answers:

- `manifests`: the Job and the NetworkPolicy as JSON, and `manifest_yaml`, the same two as one YAML stream. The pod
  runs as UID 1000 and never root, with a read-only root filesystem, no privilege escalation, every capability dropped, the
  runtime's default seccomp profile and no service account token; it is bounded (`backoffLimit: 0`,
  `activeDeadlineSeconds: 1800`, `ttlSecondsAfterFinished: 3600`, CPU and memory limits) and writes only to two
  `emptyDir` volumes, `/workspace` and `/tmp`. Its environment is configuration only (HUB_AGENT_ID, HUB_BOX_TARGET,
  HUB_BOX_SKILLS_COUNT, HUB_LOOP_ENGINE_URL): no key, no secret reference. The NetworkPolicy denies all ingress and
  allows egress only to cluster DNS (kube-system, port 53) and loop-engine (port 8090).
- Spec 0050: loop-engine's own namespace is LOOP_ENGINE_NAMESPACE (default `loop-engine`, a DNS-1123 label; a value
  that is not one is not used and the default is), named in HUB_LOOP_ENGINE_URL and the NetworkPolicy's egress rule.
  The container runs an argv `command`, never a shell string: `["sleep", "1800"]` unless a template names another, so
  a live box stays Running for the terminal's `exec` instead of exiting at once with the image's own entrypoint.
  `check_command` refuses a shell (`sh`, `bash` and the like) or an interpreter given `-c`/`-e`, a shell
  metacharacter, a control character and anything shaped like a key.
- Spec 0050, a template (`box_templates.py`): its digest-pinned image, argv command, CPU and memory (requests equal to
  limits), ephemeral disk (the limit and the `/workspace` emptyDir's size) and deadline, and its egress policy:
  `deny_all` (no egress rule at all, not even DNS), `loop_engine_only` (DNS and loop-engine, as without a template) or
  `https_allowlist` (DNS, loop-engine and TCP 443 to any global address, every private, shared, loopback and
  link-local range excepted). A NetworkPolicy cannot name a host, so the allowlist itself is in the
  `hub-box/allowed-hosts` annotation and HUB_BOX_ALLOWED_HOSTS, for an egress proxy to enforce; the policy alone
  lets 443 reach any public address.
- `vnc`: with `box_gui_vnc` on, a documented profile, `vncProfile: "opt-in-sidecar-required"`: a desktop sidecar the
  person adds, bound to the pod's loopback (named `loopback`, never an address, so the web app's redaction of its own
  loop-engine host cannot change it) and reached by `kubectl port-forward` only; no port, Service or ingress rule is
  added, so nothing is exposed.
- `readiness`: what can honestly be said of the target. c1 is `manifest_ready_manual_apply` (a person applies it; the
  hub applies nothing), talos `target_cluster_not_attached`, azure `tofu_provider_not_attached`, and a box_runtime of
  `none` is `no_box_configured`, with no manifest.
- `checklist`: each security property, read back from the manifests built (not assumed), passed or not. The image is
  pinned by digest only when the deployment names one in LOOP_ENGINE_BOX_IMAGE; until then that check fails and says so.
- Spec 0058, the agent-box image (`services/agent-box/Dockerfile`): the default image is that image (an unpinned
  placeholder until the deployment names its digest in LOOP_ENGINE_BOX_IMAGE), and an agent-box image (one whose
  repository's last name ends in `agent-box`) runs AGENT_BOX_COMMAND, tini and the image's own entrypoint, which keeps the
  box alive, stops on SIGTERM and sends the box token's heartbeat. Any other image (`image_kind` "stock") keeps the
  legacy `["sleep", "1800"]`, so a deployment that still names a stock image is not broken; it has no tools.
- Spec 0058, `box_token`: the box's token (box_auth.py) as a projected, read-only file at /var/run/secrets/central-hub/
  box-token (mode 0400) from Secret `<job>-token`, which box_live.py creates with the minted token and deletes at stop;
  HUB_BOX_TOKEN_FILE names the path, never the token. The checklist gains `box_token_file_only`.
- Spec 0058, `watch_image`: a `watch` sidecar (`services/agent-box/Dockerfile.watch`, ttyd, read-only) bound to the pod's
  loopback 127.0.0.1:7681 only, with no port, Service or ingress, the same hardened security context and small limits;
  it reads the box terminal's transcript from the `watch` emptyDir, mounted read-only in the sidecar. The checklist
  gains `watch_loopback_only`.
"""

from __future__ import annotations

import hashlib
import ipaddress
import json
import os
import re
from typing import Any, Mapping
from urllib.parse import urlsplit

from .box_auth import looks_like_a_box_token
from .workbench import WorkbenchInvalid, looks_like_a_key

NAMESPACE = "hub-agents"
LOOP_NAMESPACE_ENV = "LOOP_ENGINE_NAMESPACE"  # spec 0050: never a fixed name
DEFAULT_LOOP_NAMESPACE = "loop-engine"
DNS_LABEL = re.compile(r"^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$")
LOOP_ENGINE_PORT = 8090
LEGACY_COMMAND = ("sleep", "1800")  # spec 0050: a stock image's keep-alive argv, so a live box stays Running for exec
# Spec 0058: the agent-box image's own entrypoint under tini (it reaps the terminal's processes and forwards SIGTERM).
AGENT_BOX_COMMAND = ("/usr/bin/tini", "--", "/usr/local/bin/agent-box-entrypoint")
DEFAULT_COMMAND = AGENT_BOX_COMMAND
COMMAND_MAX_ARGS = 16
COMMAND_ARG_MAX = 256
SHELLS = frozenset({"sh", "bash", "ash", "dash", "zsh", "ksh", "mksh", "csh", "tcsh", "fish", "busybox", "env"})
INTERPRETERS = frozenset({"python", "python3", "perl", "ruby", "node", "php", "lua"})
SHELL_CHARS = frozenset(";|&$`<>\\\n\r")
EGRESS_POLICIES = ("deny_all", "loop_engine_only", "https_allowlist")
EGRESS_PROXY_URL_ENV = "HUB_BOX_EGRESS_PROXY_URL"
LOOP_ENGINE_EGRESS_PROXY_URL_ENV = "LOOP_ENGINE_BOX_EGRESS_PROXY_URL"
EGRESS_PROXY_PORT_ENV = "LOOP_ENGINE_EGRESS_PROXY_PORT"
DEFAULT_EGRESS_PROXY_PORT = 8091
EGRESS_NO_PROXY = "loop-engine,localhost,127.0.0.1"
IMAGE_ENV = "LOOP_ENGINE_BOX_IMAGE"
UNPINNED_IMAGE = "registry.invalid/central-hub/agent-box:unpinned"
PINNED_IMAGE = re.compile(r"^[a-z0-9][a-z0-9./:_-]{0,200}@sha256:[0-9a-f]{64}$")
UID = 1000
# Spec 0058: the box token's projected file and the watch sidecar.
TOKEN_MOUNT_DIR = "/var/run/secrets/central-hub"
TOKEN_FILE = f"{TOKEN_MOUNT_DIR}/box-token"
TOKEN_SECRET_KEY = "box-token"
TOKEN_MODE = 0o400
WATCH_IMAGE_ENV = "LOOP_ENGINE_BOX_WATCH_IMAGE"
WATCH_DIR = "/var/run/hub-watch"
WATCH_BIND = "127.0.0.1"
WATCH_PORT = 7681
WATCH_COMMAND = ("/usr/bin/tini", "--", "/usr/local/bin/agent-box-watch")


def is_agent_box_image(image: str) -> bool:
    """Whether the image is the agent-box image: its repository's last name ends in `agent-box` (spec 0058)."""
    repo = str(image or "").split("@", 1)[0].rsplit("/", 1)[-1].split(":", 1)[0]
    return repo.endswith("agent-box")


def default_command(image: str) -> list[str]:
    """The keep-alive argv for an image: the agent-box entrypoint, or a stock image's `sleep 1800`."""
    return list(AGENT_BOX_COMMAND if is_agent_box_image(image) else LEGACY_COMMAND)


def token_secret_name(name: str) -> str:
    return f"{name[:57].rstrip('-')}-token"


def _v4(short: str) -> str:
    """'192.168/16' as '192.168.0.0/16': the short form, its missing octets 0."""
    head, prefix = short.split("/")
    octets = head.split(".")
    return str(ipaddress.IPv4Network(".".join(octets + ["0"] * (4 - len(octets))) + "/" + prefix))


# What https_allowlist's 443 rule never reaches: the private, shared (carrier-grade NAT and overlays), loopback,
# link-local and this-network ranges.
NOT_PUBLIC = tuple(_v4(c) for c in ("0/8", "10/8", "100.64/10", "127/8", "169.254/16", "172.16/12", "192.168/16"))


def loop_namespace(environ: Mapping[str, str] | None = None) -> str:
    """LOOP_ENGINE_NAMESPACE when it is a DNS-1123 label, else `loop-engine`."""
    env = os.environ if environ is None else environ
    value = str(env.get(LOOP_NAMESPACE_ENV, "") or "").strip()
    return value if DNS_LABEL.match(value) else DEFAULT_LOOP_NAMESPACE


def loop_engine_url(namespace: str) -> str:
    return f"http://loop-engine.{namespace}.svc.cluster.local:{LOOP_ENGINE_PORT}"


def _resolve_egress_proxy_url(egress_proxy_url: str | None, environ: Mapping[str, str]) -> str | None:
    raw = egress_proxy_url
    if raw is None:
        raw = environ.get(EGRESS_PROXY_URL_ENV) or environ.get(LOOP_ENGINE_EGRESS_PROXY_URL_ENV) or ""
    value = str(raw).strip()
    return value or None


def _egress_proxy_port(proxy_url: str, environ: Mapping[str, str]) -> int:
    parsed = urlsplit(proxy_url)
    if parsed.port is not None and 1 <= parsed.port <= 65535:
        return parsed.port
    raw_port = str(environ.get(EGRESS_PROXY_PORT_ENV, "") or "").strip()
    if raw_port.isdigit():
        port = int(raw_port)
        if 1 <= port <= 65535:
            return port
    if parsed.scheme.lower() == "https":
        return 443
    if parsed.scheme.lower() == "http":
        return 80
    return DEFAULT_EGRESS_PROXY_PORT


def check_command(value: Any) -> list[str]:
    """An argv: 1 to 16 strings of 1 to 256 printable characters, with no shell metacharacter and nothing shaped like a
    key; its program is not a shell (nor `env` or `busybox`, which start one) and not an interpreter given -c or -e."""
    if not isinstance(value, list) or not 1 <= len(value) <= COMMAND_MAX_ARGS:
        raise WorkbenchInvalid(f"command is an argv: a list of 1 to {COMMAND_MAX_ARGS} strings, never a shell string")
    for arg in value:
        if not isinstance(arg, str) or not 1 <= len(arg) <= COMMAND_ARG_MAX:
            raise WorkbenchInvalid(f"each argument of command is a string of 1 to {COMMAND_ARG_MAX} characters")
        if any(ch in SHELL_CHARS or not ch.isprintable() for ch in arg):
            raise WorkbenchInvalid("command's arguments hold no shell metacharacter (; | & $ ` < > \\) or control character")
        if looks_like_a_key(arg) or "PRIVATE KEY" in arg.upper():
            raise WorkbenchInvalid("command looks like it holds a key; a box's command never holds one")
    program = value[0].rsplit("/", 1)[-1]
    if program in SHELLS:
        raise WorkbenchInvalid("command runs a program, never a shell: an argv such as [\"sleep\", \"1800\"]")
    if program.rstrip("0123456789.") in INTERPRETERS and any(a in ("-c", "-e", "--eval") for a in value[1:]):
        raise WorkbenchInvalid("command does not hand an interpreter code to run (-c, -e)")
    return list(value)


def argv_safe(command: Any) -> bool:
    try:
        check_command(command)
    except WorkbenchInvalid:
        return False
    return True
DEADLINE_SECONDS = 1800
TTL_SECONDS = 3600
VNC_PROFILE = "opt-in-sidecar-required"
VNC_PORT = 5900

TARGET_STATUS = {"c1": "manifest_ready_manual_apply", "talos": "target_cluster_not_attached",
                 "azure": "tofu_provider_not_attached"}
READINESS = {
    "manifest_ready_manual_apply": ("Manifest ready · c1", "Read it, then apply it by hand with kubectl; the hub applies nothing."),
    "target_cluster_not_attached": ("Talos cluster not attached", "No Talos cluster is attached to the hub yet; the manifest is a preview."),
    "tofu_provider_not_attached": ("Azure OpenTofu not attached", "No OpenTofu provider for Azure is attached yet; the manifest is a preview."),
    "no_box_configured": ("No box configured", "box_runtime is none: the agent runs in the engine, with no box."),
}


def box_name(agent_id: str) -> str:
    """A DNS-1123 name for the agent's Job, at most 63 characters: `hub-box-` and the id, '_' as '-', cut and suffixed
    with a hash of the id when it is too long."""
    name = "hub-box-" + agent_id.replace("_", "-")
    if len(name) > 63:
        name = name[:54].rstrip("-") + "-" + hashlib.sha256(agent_id.encode()).hexdigest()[:8]
    return name


def box_spec(agent: dict, *, environ: Mapping[str, str] | None = None, template: dict | None = None,
             box_token: bool = False, watch_image: str | None = None,
             egress_proxy_url: str | None = None, allow_unbrokered_443: bool = False) -> dict:
    """The agent's box, from its row alone or (spec 0050) from a box template's image, command, bounds and egress; with
    (spec 0058) the box token's projected file and the loopback watch sidecar when asked, and (Wave 58/59) mandatory
    brokered egress proxy URL for ``https_allowlist`` (fail-closed unless ``allow_unbrokered_443=True``)."""
    env = os.environ if environ is None else environ
    image = str(env.get(IMAGE_ENV, "") or "").strip() or UNPINNED_IMAGE
    if template is not None:
        image = template["base_image"]
    namespace = loop_namespace(env)
    pinned = bool(PINNED_IMAGE.match(image))
    egress_policy = template["egress_policy"] if template is not None else "loop_engine_only"
    proxy_url = _resolve_egress_proxy_url(egress_proxy_url, env) if egress_policy == "https_allowlist" else None
    if egress_policy == "https_allowlist" and proxy_url is None and not allow_unbrokered_443:
        raise ValueError("https_allowlist requires HUB_BOX_EGRESS_PROXY_URL (fail-closed)")
    proxy_port = _egress_proxy_port(proxy_url, env) if proxy_url is not None else None
    runtime, target, vnc_on = agent["box_runtime"], agent["box_target"], bool(agent["box_gui_vnc"])
    status = "no_box_configured" if runtime == "none" else TARGET_STATUS[target]
    label, detail = READINESS[status]
    if status == "manifest_ready_manual_apply" and not pinned:
        detail += f" Pin the image by digest ({IMAGE_ENV}) before applying."
    if status == "manifest_ready_manual_apply" and not is_agent_box_image(image):
        detail += " A stock image has no agent tools; name the agent-box image's digest (spec 0058)."
    answer: dict[str, Any] = {
        "agent_id": agent["agent_id"], "runtime": runtime, "target": target, "target_status": status,
        "readiness": {"status": status, "label": label, "detail": detail,
                      "apply": "manual" if status == "manifest_ready_manual_apply" else "none"},
        "namespace": NAMESPACE, "loop_namespace": namespace, "image": image, "image_pinned": pinned, "gui_vnc": vnc_on,
        "template_id": template["template_id"] if template is not None else None,
        "command": list(template["command"]) if template is not None else default_command(image),
        "image_kind": "agent-box" if is_agent_box_image(image) else "stock",
        "box_token": bool(box_token), "watch_sidecar": watch_image is not None,
        "egress_policy": egress_policy,
        "egress_proxy_url": proxy_url,
        "vnc": None, "manifests": None, "manifest_yaml": None, "checklist": [], "checks_passed": 0, "checks_total": 0,
    }
    if status == "no_box_configured":
        return answer
    name = box_name(agent["agent_id"])
    job = _job(agent, name, image, vnc_on, namespace, template, box_token=box_token, watch_image=watch_image,
               egress_proxy_url=proxy_url)
    policy = _network_policy(name, namespace, egress_policy, egress_proxy_port=proxy_port)
    checklist = security_checklist(job, policy, vnc_on, egress_policy=egress_policy,
                                   deadline=template["timeout_seconds"] if template is not None else DEADLINE_SECONDS,
                                   box_token=box_token, watch=watch_image is not None,
                                   egress_proxy_port=proxy_port)
    answer.update({
        "vnc": _vnc() if vnc_on else None,
        "manifests": {"job": job, "network_policy": policy},
        "manifest_yaml": _header(agent["agent_id"], template, box_token) + "---\n" + to_yaml(job) + "---\n" + to_yaml(policy),
        "checklist": checklist, "checks_passed": sum(c["ok"] for c in checklist), "checks_total": len(checklist),
    })
    return answer


def _labels(name: str) -> dict:
    return {"app.kubernetes.io/name": "hub-agent-box", "app.kubernetes.io/part-of": "central-hub",
            "app.kubernetes.io/instance": name}


def _hardened() -> dict:
    return {"runAsNonRoot": True, "runAsUser": UID, "readOnlyRootFilesystem": True,
            "allowPrivilegeEscalation": False, "privileged": False,
            "capabilities": {"drop": ["ALL"]}, "seccompProfile": {"type": "RuntimeDefault"}}


def _watch_container(image: str) -> dict:
    """Spec 0058: ttyd on the pod's loopback only, read-only, reading the box terminal's transcript."""
    return {
        "name": "watch", "image": image, "imagePullPolicy": "IfNotPresent", "command": list(WATCH_COMMAND),
        "env": [{"name": "HUB_WATCH_BIND", "value": WATCH_BIND}, {"name": "HUB_WATCH_PORT", "value": str(WATCH_PORT)},
                {"name": "HUB_WATCH_DIR", "value": WATCH_DIR}],
        "resources": {"requests": {"cpu": "20m", "memory": "32Mi"}, "limits": {"cpu": "200m", "memory": "128Mi"}},
        "securityContext": _hardened(),
        "volumeMounts": [{"name": "watch", "mountPath": WATCH_DIR, "readOnly": True},
                         {"name": "watch-tmp", "mountPath": "/tmp"}],
    }


def _job(agent: dict, name: str, image: str, vnc_on: bool, namespace: str = DEFAULT_LOOP_NAMESPACE,
         template: dict | None = None, *, box_token: bool = False, watch_image: str | None = None,
         egress_proxy_url: str | None = None) -> dict:
    env = [
        {"name": "HUB_AGENT_ID", "value": agent["agent_id"]},
        {"name": "HUB_BOX_TARGET", "value": agent["box_target"]},
        {"name": "HUB_BOX_SKILLS_COUNT", "value": str(len(agent.get("skills") or []))},
        {"name": "HUB_LOOP_ENGINE_URL", "value": loop_engine_url(namespace)},
    ]
    if vnc_on:
        env.append({"name": "HUB_BOX_VNC", "value": "loopback-only"})
    metadata: dict[str, Any] = {"labels": _labels(name)}
    annotations: dict[str, str] = {}
    if vnc_on:
        annotations.update({"hub-box/vnc-profile": VNC_PROFILE, "hub-box/vnc-bind": f"loopback:{VNC_PORT}"})
    command = default_command(image)
    resources = {"requests": {"cpu": "250m", "memory": "512Mi"}, "limits": {"cpu": "2", "memory": "2Gi"}}
    workspace, deadline = "2Gi", DEADLINE_SECONDS
    if template is not None:
        command = list(template["command"])
        cpu, memory = f"{template['cpu_millicores']}m", f"{template['memory_mb']}Mi"
        disk = f"{template['ephemeral_mb']}Mi"
        resources = {"requests": {"cpu": cpu, "memory": memory, "ephemeral-storage": disk},
                     "limits": {"cpu": cpu, "memory": memory, "ephemeral-storage": disk}}
        workspace, deadline = disk, template["timeout_seconds"]
        env.append({"name": "HUB_BOX_TEMPLATE_ID", "value": template["template_id"]})
        annotations["hub-box/template-id"] = template["template_id"]
        if template["egress_policy"] == "https_allowlist":
            hosts = ",".join(template["allowed_hosts"])
            env.append({"name": "HUB_BOX_ALLOWED_HOSTS", "value": hosts})
            annotations["hub-box/allowed-hosts"] = hosts
            if egress_proxy_url:
                env.extend([
                    {"name": EGRESS_PROXY_URL_ENV, "value": egress_proxy_url},
                    {"name": "HTTP_PROXY", "value": egress_proxy_url},
                    {"name": "HTTPS_PROXY", "value": egress_proxy_url},
                    {"name": "NO_PROXY", "value": EGRESS_NO_PROXY},
                ])
                annotations["hub-box/egress-proxy"] = "brokered"
    mounts = [{"name": "workspace", "mountPath": "/workspace"}, {"name": "tmp", "mountPath": "/tmp"}]
    volumes: list[dict] = [{"name": "workspace", "emptyDir": {"sizeLimit": workspace}},
                           {"name": "tmp", "emptyDir": {"sizeLimit": "256Mi"}}]
    containers = []
    if box_token:  # spec 0058: a path, never the token
        env.append({"name": "HUB_BOX_TOKEN_FILE", "value": TOKEN_FILE})
        mounts.append({"name": "box-token", "mountPath": TOKEN_MOUNT_DIR, "readOnly": True})
        volumes.append({"name": "box-token", "projected": {"defaultMode": TOKEN_MODE, "sources": [{"secret": {
            "name": token_secret_name(name), "items": [{"key": TOKEN_SECRET_KEY, "path": TOKEN_SECRET_KEY,
                                                        "mode": TOKEN_MODE}]}}]}})
    if watch_image is not None:
        env.append({"name": "HUB_WATCH_DIR", "value": WATCH_DIR})
        mounts.append({"name": "watch", "mountPath": WATCH_DIR})
        volumes += [{"name": "watch", "emptyDir": {"sizeLimit": "64Mi"}},
                    {"name": "watch-tmp", "emptyDir": {"sizeLimit": "16Mi"}}]
        annotations["hub-box/watch-bind"] = f"{WATCH_BIND}:{WATCH_PORT}"
        containers.append(_watch_container(watch_image))
    if annotations:
        metadata["annotations"] = annotations
    return {
        "apiVersion": "batch/v1",
        "kind": "Job",
        "metadata": {"name": name, "namespace": NAMESPACE, "labels": _labels(name)},
        "spec": {
            "backoffLimit": 0,
            "activeDeadlineSeconds": deadline,
            "ttlSecondsAfterFinished": TTL_SECONDS,
            "template": {
                "metadata": metadata,
                "spec": {
                    "restartPolicy": "Never",
                    "automountServiceAccountToken": False,
                    "enableServiceLinks": False,
                    "hostNetwork": False,
                    "hostPID": False,
                    "hostIPC": False,
                    "securityContext": {
                        "runAsNonRoot": True, "runAsUser": UID, "runAsGroup": UID, "fsGroup": UID,
                        "seccompProfile": {"type": "RuntimeDefault"},
                    },
                    "containers": [{
                        "name": "box",
                        "image": image,
                        "imagePullPolicy": "IfNotPresent",
                        "command": command,
                        "env": env,
                        "resources": resources,
                        "securityContext": _hardened(),
                        "volumeMounts": mounts,
                    }, *containers],
                    "volumes": volumes,
                },
            },
        },
    }


def _egress(namespace: str, policy: str, *, egress_proxy_port: int | None = None) -> list[dict]:
    if policy == "deny_all":
        return []
    rules = [
        {"to": [{"namespaceSelector": {"matchLabels": {"kubernetes.io/metadata.name": "kube-system"}},
                 "podSelector": {"matchLabels": {"k8s-app": "kube-dns"}}}],
         "ports": [{"protocol": "UDP", "port": 53}, {"protocol": "TCP", "port": 53}]},
        {"to": [{"namespaceSelector": {"matchLabels": {"kubernetes.io/metadata.name": namespace}},
                 "podSelector": {"matchLabels": {"app.kubernetes.io/name": "loop-engine"}}}],
         "ports": [{"protocol": "TCP", "port": LOOP_ENGINE_PORT}]},
    ]
    if policy == "https_allowlist":
        if egress_proxy_port is not None:
            if egress_proxy_port != LOOP_ENGINE_PORT:
                rules.append({
                    "to": [{"namespaceSelector": {"matchLabels": {"kubernetes.io/metadata.name": namespace}},
                            "podSelector": {"matchLabels": {"app.kubernetes.io/name": "loop-engine"}}}],
                    "ports": [{"protocol": "TCP", "port": egress_proxy_port}],
                })
        else:
            rules.append({"to": [{"ipBlock": {"cidr": _v4("0/0"), "except": list(NOT_PUBLIC)}}],
                          "ports": [{"protocol": "TCP", "port": 443}]})
    return rules


def _network_policy(name: str, namespace: str = DEFAULT_LOOP_NAMESPACE, egress_policy: str = "loop_engine_only",
                    *, egress_proxy_port: int | None = None) -> dict:
    return {
        "apiVersion": "networking.k8s.io/v1",
        "kind": "NetworkPolicy",
        "metadata": {"name": f"{name}-egress"[:63], "namespace": NAMESPACE, "labels": _labels(name)},
        "spec": {
            "podSelector": {"matchLabels": {"app.kubernetes.io/instance": name}},
            "policyTypes": ["Ingress", "Egress"],
            "ingress": [],
            "egress": _egress(namespace, egress_policy, egress_proxy_port=egress_proxy_port),
        },
    }


def _vnc() -> dict:
    return {
        "vncProfile": VNC_PROFILE, "bind": "loopback", "port": VNC_PORT, "exposed": False,
        "access": "kubectl port-forward only: no containerPort, Service or ingress rule is added",
        "sidecar": "not included: add a desktop sidecar that binds the pod's loopback before enabling it",
    }


def _header(agent_id: str, template: dict | None = None, box_token: bool = False) -> str:
    made = f" from box template {template['name']} ({template['template_id']})" if template is not None else ""
    held = ("# It holds no key. Its box token's Secret is made by loop-engine at launch (spec 0058); this file only\n"
            "# names it, mounted read-only, never its value.\n") if box_token else "# It holds no key and no secret reference.\n"
    return (f"# Agent box for {agent_id} (spec 0042){made}, built by loop-engine's box_runner.\n"
            "# Read it, then apply it by hand; the hub applies nothing.\n" + held)


# --- the checklist, read back from the manifests ---------------------------------------------------------------------


EGRESS_PORTS = {  # what each egress policy allows, sorted (protocol, port)
    "deny_all": [],
    "loop_engine_only": [("TCP", 53), ("TCP", LOOP_ENGINE_PORT), ("UDP", 53)],
    "https_allowlist": [("TCP", 53), ("TCP", 443), ("TCP", LOOP_ENGINE_PORT), ("UDP", 53)],
}


def _https_rule_public_only(egress: list[dict]) -> bool:
    """Every ipBlock rule allows 443 alone and excepts every range of NOT_PUBLIC."""
    for rule in egress:
        blocks = [t["ipBlock"] for t in rule.get("to", []) if "ipBlock" in t]
        if blocks and (rule.get("ports") != [{"protocol": "TCP", "port": 443}]
                       or any(not set(NOT_PUBLIC) <= set(b.get("except", [])) for b in blocks)):
            return False
    return True


def _token_volume_ok(volume: dict) -> bool:
    """Spec 0058: the box token's projected Secret, mode 0400, its one key and nothing else."""
    projected = volume.get("projected") or {}
    sources = projected.get("sources") or []
    return (volume.get("name") == "box-token" and projected.get("defaultMode") == TOKEN_MODE and len(sources) == 1
            and set(sources[0]) == {"secret"}
            and sources[0]["secret"].get("items") == [{"key": TOKEN_SECRET_KEY, "path": TOKEN_SECRET_KEY,
                                                        "mode": TOKEN_MODE}])


def _mounted_read_only(containers: list[dict], volume: str) -> bool:
    mounts = [m for c in containers for m in c.get("volumeMounts", []) if m.get("name") == volume]
    return bool(mounts) and all(m.get("readOnly") is True for m in mounts)


def security_checklist(job: dict, policy: dict, vnc_on: bool = False, *, egress_policy: str = "loop_engine_only",
                       deadline: int = DEADLINE_SECONDS, box_token: bool = False, watch: bool = False,
                       egress_proxy_port: int | None = None) -> list[dict]:
    pod = job["spec"]["template"]["spec"]
    psc = pod.get("securityContext", {})
    containers = pod.get("containers", [])
    csc = [c.get("securityContext", {}) for c in containers]
    env_values = [e.get("value", "") for c in containers for e in c.get("env", [])]
    egress = policy["spec"].get("egress", [])
    allowed_ports = sorted((p["protocol"], p["port"]) for rule in egress for p in rule.get("ports", []))
    has_ip_block = any("ipBlock" in t for rule in egress for t in rule.get("to", []))
    if egress_policy == "https_allowlist" and egress_proxy_port is not None:
        expected_ports = sorted({("TCP", 53), ("UDP", 53), ("TCP", LOOP_ENGINE_PORT), ("TCP", egress_proxy_port)})
        egress_ok = allowed_ports == expected_ports and not has_ip_block
    else:
        egress_ok = allowed_ports == EGRESS_PORTS[egress_policy] and _https_rule_public_only(egress)
    image_ok = all(PINNED_IMAGE.match(c.get("image", "")) for c in containers)
    checks = [
        ("non_root", "non-root · UID 1000", psc.get("runAsNonRoot") is True and psc.get("runAsUser") == UID
         and all(s.get("runAsNonRoot") is True and s.get("runAsUser") == UID for s in csc)),
        ("read_only_rootfs", "read-only rootfs", all(s.get("readOnlyRootFilesystem") is True for s in csc)),
        ("no_privilege_escalation", "no privilege escalation",
         all(s.get("allowPrivilegeEscalation") is False and s.get("privileged") is not True for s in csc)),
        ("drop_all_capabilities", "all capabilities dropped",
         all(s.get("capabilities", {}).get("drop") == ["ALL"] and not s.get("capabilities", {}).get("add") for s in csc)),
        ("seccomp_runtime_default", "seccomp RuntimeDefault",
         psc.get("seccompProfile", {}).get("type") == "RuntimeDefault"),
        ("no_service_account_token", "no kube token", pod.get("automountServiceAccountToken") is False),
        ("no_host_namespaces", "no host network, PID or IPC",
         not any(pod.get(k) for k in ("hostNetwork", "hostPID", "hostIPC"))),
        ("no_exposed_ports", "no exposed port", not any(c.get("ports") for c in containers)),
        ("default_deny_netpol", "default-deny NetPol",
         policy["spec"].get("policyTypes") == ["Ingress", "Egress"] and policy["spec"].get("ingress") == []
         and egress_ok),
        ("argv_command", "argv command, no shell",
         all(argv_safe(c.get("command")) and not c.get("args") for c in containers)),
        ("no_raw_keys_in_env", "no key in env",
         not any(looks_like_a_key(v) or looks_like_a_box_token(v) for v in env_values)
         and not any("valueFrom" in e for c in containers for e in c.get("env", []))),
        ("writable_only_emptydir", "writes only to emptyDir",
         all("emptyDir" in v or (_token_volume_ok(v) and _mounted_read_only(containers, v["name"]))
             for v in pod.get("volumes", []))),
        ("resource_limits", "CPU and memory limits",
         all({"cpu", "memory"} <= set(c.get("resources", {}).get("limits", {})) for c in containers)),
        ("bounded_run", f"backoff 0 · {_minutes(deadline)} deadline · 1 h TTL",
         job["spec"].get("backoffLimit") == 0 and job["spec"].get("activeDeadlineSeconds") == deadline
         and job["spec"].get("ttlSecondsAfterFinished") == TTL_SECONDS),
        ("image_pinned_by_digest", "image pinned by digest", image_ok),
    ]
    if box_token:
        volumes = [v for v in pod.get("volumes", []) if v.get("name") == "box-token"]
        box = next((c for c in containers if c.get("name") == "box"), {})
        checks.append(("box_token_file_only", "box token: read-only 0400 file, never env",
                       len(volumes) == 1 and _token_volume_ok(volumes[0]) and _mounted_read_only(containers, "box-token")
                       and any(m.get("mountPath") == TOKEN_MOUNT_DIR for m in box.get("volumeMounts", []))
                       and not any(looks_like_a_box_token(v) for v in env_values)))
    if watch:
        side = [c for c in containers if c.get("name") == "watch"]
        env_of = {e.get("name"): e.get("value") for c in side for e in c.get("env", [])}
        checks.append(("watch_loopback_only", "watch sidecar: loopback only, read-only",
                       len(side) == 1 and env_of.get("HUB_WATCH_BIND") == WATCH_BIND and not side[0].get("ports")
                       and all(m.get("readOnly") is True for m in side[0].get("volumeMounts", [])
                               if m.get("name") == "watch")))
    if egress_policy == "https_allowlist" and egress_proxy_port is not None:
        notes = job["spec"]["template"]["metadata"].get("annotations", {})
        box = next((c for c in containers if c.get("name") == "box"), {})
        box_env = {e.get("name"): e.get("value", "") for e in box.get("env", [])}
        no_raw_secrets = (not any(looks_like_a_key(v) or looks_like_a_box_token(v) for v in env_values)
                          and not any("valueFrom" in e for c in containers for e in c.get("env", [])))
        proxy_env_ok = all(box_env.get(k) for k in (EGRESS_PROXY_URL_ENV, "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY"))
        checks.append(("brokered_egress_no_direct_443", "brokered egress: no direct 443, no raw secrets",
                       notes.get("hub-box/egress-proxy") == "brokered" and proxy_env_ok
                       and no_raw_secrets and not has_ip_block))
    if vnc_on:
        notes = job["spec"]["template"]["metadata"].get("annotations", {})
        checks.append(("vnc_loopback_only", "VNC loopback only",
                       notes.get("hub-box/vnc-bind", "").startswith("loopback:") and not any(c.get("ports") for c in containers)))
    return [{"id": i, "label": label, "ok": bool(ok)} for i, label, ok in checks]


def _minutes(seconds: int) -> str:
    return f"{seconds // 60} min" if seconds % 60 == 0 else f"{seconds} s"


# --- YAML, the subset these manifests need ---------------------------------------------------------------------------

_PLAIN_KEY = re.compile(r"^[A-Za-z][A-Za-z0-9_./-]*$")


def to_yaml(value: Any) -> str:
    """Block YAML for mappings, sequences and scalars; every string double-quoted as JSON writes it (valid YAML), so
    no value is read back as another type."""
    lines: list[str] = []
    _emit(value, 0, lines)
    return "\n".join(lines) + "\n"


def _scalar(value: Any) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    if value is None:
        return "null"
    if isinstance(value, int):
        return str(value)
    if isinstance(value, str):
        return json.dumps(value)
    if value == {}:
        return "{}"
    if value == []:
        return "[]"
    raise TypeError("to_yaml takes mappings, sequences, strings, whole numbers, booleans and null")


def _nested(value: Any) -> bool:
    return isinstance(value, (dict, list)) and len(value) > 0


def _emit(value: Any, indent: int, out: list[str]) -> None:
    pad = " " * indent
    if isinstance(value, dict):
        for key, item in value.items():
            k = key if _PLAIN_KEY.match(key) else json.dumps(key)
            if _nested(item):
                out.append(f"{pad}{k}:")
                _emit(item, indent + 2, out)
            else:
                out.append(f"{pad}{k}: {_scalar(item)}")
    elif isinstance(value, list):
        for item in value:
            if _nested(item):
                sub: list[str] = []
                _emit(item, indent + 2, sub)
                sub[0] = pad + "- " + sub[0][indent + 2:]
                out.extend(sub)
            else:
                out.append(f"{pad}- {_scalar(item)}")
    else:
        out.append(pad + _scalar(value))

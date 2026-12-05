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
- `vnc`: with `box_gui_vnc` on, a documented profile, `vncProfile: "opt-in-sidecar-required"`: a desktop sidecar the
  person adds, bound to the pod's loopback (named `loopback`, never an address, so the web app's redaction of its own
  loop-engine host cannot change it) and reached by `kubectl port-forward` only; no port, Service or ingress rule is
  added, so nothing is exposed.
- `readiness`: what can honestly be said of the target. c1 is `manifest_ready_manual_apply` (a person applies it; the
  hub applies nothing), talos `target_cluster_not_attached`, azure `tofu_provider_not_attached`, and a box_runtime of
  `none` is `no_box_configured`, with no manifest.
- `checklist`: each security property, read back from the manifests built (not assumed), passed or not. The image is
  pinned by digest only when the deployment names one in LOOP_ENGINE_BOX_IMAGE; until then that check fails and says so.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
from typing import Any, Mapping

from .workbench import looks_like_a_key

NAMESPACE = "hub-agents"
LOOP_NAMESPACE = "central-hub"
LOOP_ENGINE_PORT = 8090
LOOP_ENGINE_URL = f"http://loop-engine.{LOOP_NAMESPACE}.svc.cluster.local:{LOOP_ENGINE_PORT}"
IMAGE_ENV = "LOOP_ENGINE_BOX_IMAGE"
UNPINNED_IMAGE = "registry.invalid/central-hub/agent-box:unpinned"
PINNED_IMAGE = re.compile(r"^[a-z0-9][a-z0-9./:_-]{0,200}@sha256:[0-9a-f]{64}$")
UID = 1000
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


def box_spec(agent: dict, *, environ: Mapping[str, str] | None = None) -> dict:
    env = os.environ if environ is None else environ
    image = str(env.get(IMAGE_ENV, "") or "").strip() or UNPINNED_IMAGE
    pinned = bool(PINNED_IMAGE.match(image))
    runtime, target, vnc_on = agent["box_runtime"], agent["box_target"], bool(agent["box_gui_vnc"])
    status = "no_box_configured" if runtime == "none" else TARGET_STATUS[target]
    label, detail = READINESS[status]
    if status == "manifest_ready_manual_apply" and not pinned:
        detail += f" Pin the image by digest ({IMAGE_ENV}) before applying."
    answer: dict[str, Any] = {
        "agent_id": agent["agent_id"], "runtime": runtime, "target": target, "target_status": status,
        "readiness": {"status": status, "label": label, "detail": detail,
                      "apply": "manual" if status == "manifest_ready_manual_apply" else "none"},
        "namespace": NAMESPACE, "image": image, "image_pinned": pinned, "gui_vnc": vnc_on,
        "vnc": None, "manifests": None, "manifest_yaml": None, "checklist": [], "checks_passed": 0, "checks_total": 0,
    }
    if status == "no_box_configured":
        return answer
    name = box_name(agent["agent_id"])
    job, policy = _job(agent, name, image, vnc_on), _network_policy(name)
    checklist = security_checklist(job, policy, vnc_on)
    answer.update({
        "vnc": _vnc() if vnc_on else None,
        "manifests": {"job": job, "network_policy": policy},
        "manifest_yaml": _header(agent["agent_id"]) + "---\n" + to_yaml(job) + "---\n" + to_yaml(policy),
        "checklist": checklist, "checks_passed": sum(c["ok"] for c in checklist), "checks_total": len(checklist),
    })
    return answer


def _labels(name: str) -> dict:
    return {"app.kubernetes.io/name": "hub-agent-box", "app.kubernetes.io/part-of": "central-hub",
            "app.kubernetes.io/instance": name}


def _job(agent: dict, name: str, image: str, vnc_on: bool) -> dict:
    env = [
        {"name": "HUB_AGENT_ID", "value": agent["agent_id"]},
        {"name": "HUB_BOX_TARGET", "value": agent["box_target"]},
        {"name": "HUB_BOX_SKILLS_COUNT", "value": str(len(agent.get("skills") or []))},
        {"name": "HUB_LOOP_ENGINE_URL", "value": LOOP_ENGINE_URL},
    ]
    if vnc_on:
        env.append({"name": "HUB_BOX_VNC", "value": "loopback-only"})
    metadata: dict[str, Any] = {"labels": _labels(name)}
    if vnc_on:
        metadata["annotations"] = {"hub-box/vnc-profile": VNC_PROFILE, "hub-box/vnc-bind": f"loopback:{VNC_PORT}"}
    return {
        "apiVersion": "batch/v1",
        "kind": "Job",
        "metadata": {"name": name, "namespace": NAMESPACE, "labels": _labels(name)},
        "spec": {
            "backoffLimit": 0,
            "activeDeadlineSeconds": DEADLINE_SECONDS,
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
                        "env": env,
                        "resources": {"requests": {"cpu": "250m", "memory": "512Mi"},
                                      "limits": {"cpu": "2", "memory": "2Gi"}},
                        "securityContext": {
                            "runAsNonRoot": True, "runAsUser": UID, "readOnlyRootFilesystem": True,
                            "allowPrivilegeEscalation": False, "privileged": False,
                            "capabilities": {"drop": ["ALL"]}, "seccompProfile": {"type": "RuntimeDefault"},
                        },
                        "volumeMounts": [{"name": "workspace", "mountPath": "/workspace"},
                                         {"name": "tmp", "mountPath": "/tmp"}],
                    }],
                    "volumes": [{"name": "workspace", "emptyDir": {"sizeLimit": "2Gi"}},
                                {"name": "tmp", "emptyDir": {"sizeLimit": "256Mi"}}],
                },
            },
        },
    }


def _network_policy(name: str) -> dict:
    return {
        "apiVersion": "networking.k8s.io/v1",
        "kind": "NetworkPolicy",
        "metadata": {"name": f"{name}-egress"[:63], "namespace": NAMESPACE, "labels": _labels(name)},
        "spec": {
            "podSelector": {"matchLabels": {"app.kubernetes.io/instance": name}},
            "policyTypes": ["Ingress", "Egress"],
            "ingress": [],
            "egress": [
                {"to": [{"namespaceSelector": {"matchLabels": {"kubernetes.io/metadata.name": "kube-system"}},
                         "podSelector": {"matchLabels": {"k8s-app": "kube-dns"}}}],
                 "ports": [{"protocol": "UDP", "port": 53}, {"protocol": "TCP", "port": 53}]},
                {"to": [{"namespaceSelector": {"matchLabels": {"kubernetes.io/metadata.name": LOOP_NAMESPACE}},
                         "podSelector": {"matchLabels": {"app.kubernetes.io/name": "loop-engine"}}}],
                 "ports": [{"protocol": "TCP", "port": LOOP_ENGINE_PORT}]},
            ],
        },
    }


def _vnc() -> dict:
    return {
        "vncProfile": VNC_PROFILE, "bind": "loopback", "port": VNC_PORT, "exposed": False,
        "access": "kubectl port-forward only: no containerPort, Service or ingress rule is added",
        "sidecar": "not included: add a desktop sidecar that binds the pod's loopback before enabling it",
    }


def _header(agent_id: str) -> str:
    return (f"# Agent box for {agent_id} (spec 0042), built by loop-engine's box_runner.\n"
            "# Read it, then apply it by hand; the hub applies nothing.\n"
            "# It holds no key and no secret reference.\n")


# --- the checklist, read back from the manifests ---------------------------------------------------------------------


def security_checklist(job: dict, policy: dict, vnc_on: bool = False) -> list[dict]:
    pod = job["spec"]["template"]["spec"]
    psc = pod.get("securityContext", {})
    containers = pod.get("containers", [])
    csc = [c.get("securityContext", {}) for c in containers]
    env_values = [e.get("value", "") for c in containers for e in c.get("env", [])]
    egress = policy["spec"].get("egress", [])
    allowed_ports = sorted((p["protocol"], p["port"]) for rule in egress for p in rule.get("ports", []))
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
         and allowed_ports == [("TCP", 53), ("TCP", LOOP_ENGINE_PORT), ("UDP", 53)]),
        ("no_raw_keys_in_env", "no key in env",
         not any(looks_like_a_key(v) for v in env_values)
         and not any("valueFrom" in e for c in containers for e in c.get("env", []))),
        ("writable_only_emptydir", "writes only to emptyDir",
         all("emptyDir" in v for v in pod.get("volumes", []))),
        ("resource_limits", "CPU and memory limits",
         all({"cpu", "memory"} <= set(c.get("resources", {}).get("limits", {})) for c in containers)),
        ("bounded_run", "backoff 0 · 30 min deadline · 1 h TTL",
         job["spec"].get("backoffLimit") == 0 and job["spec"].get("activeDeadlineSeconds") == DEADLINE_SECONDS
         and job["spec"].get("ttlSecondsAfterFinished") == TTL_SECONDS),
        ("image_pinned_by_digest", "image pinned by digest", image_ok),
    ]
    if vnc_on:
        notes = job["spec"]["template"]["metadata"].get("annotations", {})
        checks.append(("vnc_loopback_only", "VNC loopback only",
                       notes.get("hub-box/vnc-bind", "").startswith("loopback:") and not any(c.get("ports") for c in containers)))
    return [{"id": i, "label": label, "ok": bool(ok)} for i, label, ok in checks]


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

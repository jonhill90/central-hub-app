# Kubernetes Pack (`kubernetes`)

Connect an existing Kubernetes cluster in read-only mode using a scoped viewer ServiceAccount or kubeconfig.

## Quick Start (Connect Existing)

1. Set environment variables:
   - `KUBECONFIG` (path to read-only kubeconfig) or `KUBE_API_TOKEN`
2. Default read-only actions:
   - `k8s_nodes` — read node readiness and capacity summaries.
   - `k8s_workloads` — list pods and deployments in permitted namespaces.

## Security Notes

- Use RBAC `view`-scoped credentials only; never grant `cluster-admin`.
- Zero kubeconfig contents or bearer tokens stored in pack manifests.

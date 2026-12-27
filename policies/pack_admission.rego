package central_hub.pack_admission

import rego.v1

strict_foss_licenses := {
	"MIT",
	"Apache-2.0",
	"BSD-2-Clause",
	"BSD-3-Clause",
	"GPL-2.0",
	"GPL-3.0",
	"LGPL-2.1",
	"LGPL-3.0",
	"MPL-2.0",
	"ISC",
	"Unlicense",
	"CC0-1.0",
	"AGPL-3.0",
	"AGPL-3.0-only",
	"AGPL-3.0-or-later",
}

allowed_connector_keys := {
	"mode",
	"read_only",
	"probe",
	"auth",
	"actions",
}

allowed_capability_keys := {
	"read_probe",
	"widget_render",
	"mcp_read_tool",
	"infra_claim_pr",
}

allowed_infra_targets := {
	"c1-helm",
	"proxmox-vm",
	"vps-compose",
}

allowed_core_slots := {
	"compute-provider",
	"screen-provider",
	"browser-zone",
	"identity-zone",
}

tier3_core_slots := {
	"screen-provider",
	"browser-zone",
	"compute-provider",
}

metadata_hosts := {
	"169.254.169.254",
	"fd00:ec2::254",
	"metadata.google.internal",
	"metadata.goog",
}

default allow := false

allow if {
	count(deny) == 0
}

status := "admitted" if {
	allow
} else := "quarantined_draft"

isolation_tier := "tier3-isolated-box" if {
	input.core_slot in tier3_core_slots
} else := "tier3-isolated-box" if {
	input.has_python_files == true
} else := "tier2-wasm-wasi" if {
	input.has_wasm_files == true
} else := "tier1-declarative"

# Layer 1: Schema & structural integrity
deny contains msg if {
	object.get(input, "schema_version", "") != "1"
	msg := "L1:invalid_schema_version: schema_version must be '1'"
}

deny contains msg if {
	not is_string(input.id)
	msg := "L1:invalid_id: id is required and must be a string"
}

deny contains msg if {
	is_string(input.id)
	not regex.match(`^[a-z0-9][a-z0-9-]{1,62}$`, input.id)
	msg := sprintf("L1:invalid_id: id '%s' must match slug regex", [input.id])
}

deny contains msg if {
	not is_object(input.connector)
	msg := "L1:missing_connector: connector object is required"
}

deny contains msg if {
	is_object(input.connector)
	some key in object.keys(input.connector)
	not key in allowed_connector_keys
	msg := sprintf("L1:connector_additional_properties: unexpected connector key '%s'", [key])
}

deny contains msg if {
	is_string(input.skill_path)
	input.skill_path != ""
	startswith(input.skill_path, "/")
	msg := sprintf("L1:skill_path_traversal: skill_path '%s' must be relative", [input.skill_path])
}

deny contains msg if {
	is_string(input.skill_path)
	input.skill_path != ""
	contains(input.skill_path, "..")
	msg := sprintf("L1:skill_path_traversal: skill_path '%s' must not contain '..'", [input.skill_path])
}

deny contains msg if {
	input.core_slot != null
	not input.core_slot in allowed_core_slots
	msg := sprintf("L1:invalid_core_slot: core_slot '%s' is not allowed", [input.core_slot])
}

# Layer 2: STD-0006 strict-FOSS SPDX allowlist & capability bounds
deny contains msg if {
	lic := object.get(input, "license", "")
	not lic in strict_foss_licenses
	msg := sprintf("L2:non_foss_license: license '%v' is not in STD-0006 strict-FOSS allowlist", [lic])
}

deny contains msg if {
	input.capabilities != null
	not is_object(input.capabilities)
	msg := "L2:invalid_capabilities: capabilities must be an object"
}

deny contains msg if {
	is_object(input.capabilities)
	some key in object.keys(input.capabilities)
	not key in allowed_capability_keys
	msg := sprintf("L2:capability_additional_properties: unexpected capability key '%s'", [key])
}

deny contains msg if {
	input.infra_claim != null
	not is_object(input.infra_claim)
	msg := "L2:invalid_infra_claim: infra_claim must be an object"
}

deny contains msg if {
	is_object(input.infra_claim)
	object.get(input.infra_claim, "gitops_pr_only", false) != true
	msg := "L2:infra_claim_direct_mutation: infra_claim.gitops_pr_only must be true"
}

deny contains msg if {
	is_object(input.infra_claim)
	target := object.get(input.infra_claim, "target", "")
	not target in allowed_infra_targets
	msg := sprintf("L2:invalid_infra_target: infra_claim.target '%v' is not allowed", [target])
}

# Layer 3: SSRF guard on connector probe URL
deny contains msg if {
	is_object(input.connector)
	is_object(input.connector.probe)
	url := input.connector.probe.url
	is_string(url)
	not startswith(url, "${")
	some host in metadata_hosts
	contains(lower(url), host)
	msg := sprintf("L3:ssrf_unsafe_url: probe URL targets forbidden metadata host '%s'", [host])
}

# Layer 1 (D-0013 hygiene): private hostnames, RFC1918/Tailscale IPs, and local user paths
_text_blobs contains input.description if {
	is_string(input.description)
}

_text_blobs contains input.skill_content if {
	is_string(input.skill_content)
}

deny contains msg if {
	some blob in _text_blobs
	regex.match(`(?i)\b[A-Za-z0-9-]+\.ts\.net\b`, blob)
	msg := "L1:d0013_private_host: content contains a private tailnet hostname"
}

deny contains msg if {
	some blob in _text_blobs
	regex.match(`\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3})\b`, blob)
	msg := "L1:d0013_private_ip: content contains a private RFC1918/Tailscale IP"
}

deny contains msg if {
	some blob in _text_blobs
	regex.match(`(?:/Users/[A-Za-z0-9._-]+|/home/[A-Za-z0-9._-]+)`, blob)
	msg := "L1:d0013_user_path: content contains a local user directory path"
}

# Layer 3: Secret literal guard
deny contains msg if {
	some blob in _text_blobs
	contains(blob, "PRIVATE KEY")
	msg := "L3:secret_literal: content contains a private key literal"
}

deny contains msg if {
	some blob in _text_blobs
	regex.match(`sk-[A-Za-z0-9_-]{16,}`, blob)
	msg := "L3:secret_literal: content contains an API key literal (sk-)"
}

deny contains msg if {
	some blob in _text_blobs
	regex.match(`ghp_[A-Za-z0-9]{20,}`, blob)
	msg := "L3:secret_literal: content contains a GitHub token literal (ghp_)"
}

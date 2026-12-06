"""Spec 0038: a provider's key, found from its secret_ref at the call and never kept. The env allowlist, the secrets
directory with its nested and flat names, a Kubernetes Secret volume's own links, and the attacks: a variable off the
allowlist, a link or segment that leaves the directory, a file too large, not text or not one line. No refusal names a
path, a variable's value or the key.
"""

import os

import pytest

from loop_engine.secret_resolver import (
    ALLOWED_ENV_EXACT,
    MAX_KEY_BYTES,
    SECRET_STATUSES,
    SECRETS_DIR_ENV,
    SecretResolutionError,
    describe_provider_secret_status,
    resolve_provider_secret,
)

KEY = "demo-provider-key-7Q2f"  # what a mounted key looks like here; not a real one
PUBLIC = ("anthropic", "https://api.anthropic.com")


def refused(code, *args, **kwargs):
    with pytest.raises(SecretResolutionError) as caught:
        resolve_provider_secret(*args, **kwargs)
    assert caught.value.code == code
    return caught.value


def no_leak(err, *values):
    text = f"{err} {err.detail} {err.code} {err!r}"
    for value in values:
        assert str(value) not in text


# --- no secret_ref -------------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("kind, url", [
    ("ollama", "http://127.0.0.1:11434"), ("ollama", "https://ollama.example.com"),
    ("openai_compatible", "http://localhost:8000/v1"), ("openai_compatible", "http://127.0.0.1:9/v1"),
    ("openai_compatible", "http://[::1]:8000"), ("openai_compatible", "http://gw.ai.svc.cluster.local/v1"),
])
def test_a_keyless_provider_needs_no_secret_ref(kind, url):
    assert resolve_provider_secret(kind, url, None, environ={}) is None
    assert describe_provider_secret_status(kind, url, None, environ={}) == "not_required"


@pytest.mark.parametrize("kind, url", [
    ("anthropic", "https://api.anthropic.com"), ("openai", "https://api.openai.com/v1"),
    ("openai_compatible", "https://openrouter.ai/api/v1"), ("openai_compatible", "not a url"),
])
def test_any_other_provider_without_a_secret_ref_is_refused_before_a_call(kind, url):
    err = refused("secret_ref_missing", kind, url, None, environ={})
    assert err.detail == "provider requires a secret_ref before live calls"
    assert describe_provider_secret_status(kind, url, None, environ={}) == "missing_ref"


# --- env: ----------------------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("variable", sorted(ALLOWED_ENV_EXACT) + ["LOOP_ENGINE_PROVIDER_DEMO_KEY", "HUB_PROVIDER_X"])
def test_an_allowed_env_variable_is_read_and_trimmed(variable):
    assert resolve_provider_secret(*PUBLIC, f"env:{variable}", environ={variable: f"  {KEY}\n"}) == KEY
    assert describe_provider_secret_status(*PUBLIC, f"env:{variable}", environ={variable: KEY}) == "ready"


@pytest.mark.parametrize("variable", [
    "LOOP_ENGINE_API_TOKEN", "LOOP_ENGINE_PG_DSN", "PGPASSWORD", "HOME", "AWS_SECRET_ACCESS_KEY", "GITHUB_TOKEN",
    "LOOP_ENGINE_OMNIROUTE_API_KEY", "LOOP_ENGINE_PROVIDER", "XLOOP_ENGINE_PROVIDER_KEY", "OPENAI_API_KEY_2",
])
def test_an_env_variable_off_the_allowlist_is_never_read_so_no_row_can_exfiltrate_another_secret(variable):
    environ = {variable: "postgresql://user:pw@db/x"}
    err = refused("secret_ref_disallowed", *PUBLIC, f"env:{variable}", environ=environ)
    no_leak(err, "postgresql://user:pw@db/x", "pw@db")
    assert describe_provider_secret_status(*PUBLIC, f"env:{variable}", environ=environ) == "disallowed"


@pytest.mark.parametrize("value", ["", "   ", "\n"])
def test_an_allowed_env_variable_that_is_unset_or_blank_is_not_mounted(value):
    refused("secret_not_mounted", *PUBLIC, "env:ANTHROPIC_API_KEY", environ={"ANTHROPIC_API_KEY": value})
    refused("secret_not_mounted", *PUBLIC, "env:ANTHROPIC_API_KEY", environ={})
    assert describe_provider_secret_status(*PUBLIC, "env:ANTHROPIC_API_KEY", environ={}) == "not_mounted"


def test_a_key_of_more_than_one_line_is_refused_so_it_can_never_fold_a_header():
    err = refused("secret_invalid", *PUBLIC, "env:ANTHROPIC_API_KEY", environ={"ANTHROPIC_API_KEY": f"{KEY}\r\nX: y"})
    no_leak(err, KEY)


def test_an_env_key_is_held_to_the_same_4096_bytes_as_a_file():
    assert resolve_provider_secret(*PUBLIC, "env:ANTHROPIC_API_KEY", environ={"ANTHROPIC_API_KEY": "k" * MAX_KEY_BYTES})
    refused("secret_invalid", *PUBLIC, "env:ANTHROPIC_API_KEY", environ={"ANTHROPIC_API_KEY": "k" * (MAX_KEY_BYTES + 1)})
    refused("secret_invalid", *PUBLIC, "env:ANTHROPIC_API_KEY", environ={"ANTHROPIC_API_KEY": "é" * 2049})  # 4,098 bytes


@pytest.mark.parametrize("ref", ["sk-ant-api03-" + "Zq9" * 20, "env:lower", "env:A B", "vault:x", "openbao:../etc",
                                 "openbao:a/../../b", "openbao:", "env:"])
def test_a_stored_ref_that_is_not_a_reference_is_refused_and_not_echoed(ref):
    err = refused("secret_ref_disallowed", *PUBLIC, ref, environ={})
    no_leak(err, ref)


def test_the_process_environment_is_the_default(monkeypatch):
    monkeypatch.setenv("LOOP_ENGINE_PROVIDER_DEMO_KEY", KEY)
    assert resolve_provider_secret(*PUBLIC, "env:LOOP_ENGINE_PROVIDER_DEMO_KEY") == KEY


# --- openbao: ------------------------------------------------------------------------------------------------------------


@pytest.fixture
def secrets(tmp_path):
    root = tmp_path / "secrets"
    root.mkdir()
    return root


def test_a_nested_or_flat_file_under_the_directory_is_read(secrets):
    (secrets / "c1" / "providers").mkdir(parents=True)
    (secrets / "c1" / "providers" / "anthropic").write_text(KEY + "\n")
    (secrets / "c1__providers__openai").write_text(KEY.upper())
    ref = "openbao:c1/providers/anthropic"
    assert resolve_provider_secret(*PUBLIC, ref, secrets_dir=str(secrets)) == KEY
    assert resolve_provider_secret(*PUBLIC, "openbao:c1/providers/openai", secrets_dir=str(secrets)) == KEY.upper()
    assert describe_provider_secret_status(*PUBLIC, ref, secrets_dir=str(secrets)) == "ready"


def test_the_directory_comes_from_its_variable_and_is_not_mounted_when_unset_or_missing(secrets, tmp_path):
    (secrets / "k").write_text(KEY)
    assert resolve_provider_secret(*PUBLIC, "openbao:k", environ={SECRETS_DIR_ENV: f" {secrets} "}) == KEY
    for environ in ({}, {SECRETS_DIR_ENV: ""}, {SECRETS_DIR_ENV: str(tmp_path / "nowhere")},
                    {SECRETS_DIR_ENV: str(secrets / "k")}):
        err = refused("secret_not_mounted", *PUBLIC, "openbao:k", environ=environ)
        assert err.detail == "provider secrets directory is not mounted"
        no_leak(err, str(tmp_path))


def test_a_ref_with_no_file_is_not_mounted_and_names_no_path(secrets):
    (secrets / "c1").mkdir()
    err = refused("secret_not_mounted", *PUBLIC, "openbao:c1/providers/anthropic", secrets_dir=str(secrets))
    no_leak(err, str(secrets), "c1/providers")
    assert describe_provider_secret_status(*PUBLIC, "openbao:c1/providers/anthropic", secrets_dir=str(secrets)) == (
        "not_mounted")


def test_a_kubernetes_secret_volume_with_its_own_data_links_is_read(secrets):
    # What the kubelet writes: the files in a timestamped directory, `..data` a link to it, each key a link through it.
    stamped = secrets / "..2026_12_05_10_00_00.000000001"
    stamped.mkdir()
    (stamped / "c1__providers__anthropic").write_text(KEY)
    os.symlink(stamped.name, secrets / "..data")
    os.symlink("..data/c1__providers__anthropic", secrets / "c1__providers__anthropic")
    assert resolve_provider_secret(*PUBLIC, "openbao:c1/providers/anthropic", secrets_dir=str(secrets)) == KEY


def test_a_link_that_leaves_the_directory_is_refused_and_the_target_never_read(secrets, tmp_path):
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "token").write_text("the-api-token-of-another-service")
    os.symlink(outside / "token", secrets / "c1__providers__anthropic")
    err = refused("secret_ref_disallowed", *PUBLIC, "openbao:c1/providers/anthropic", secrets_dir=str(secrets))
    no_leak(err, "the-api-token-of-another-service", str(outside))
    # A link to a directory outside, as a middle segment, is refused the same way.
    os.symlink(outside, secrets / "c1")
    refused("secret_ref_disallowed", *PUBLIC, "openbao:c1/token", secrets_dir=str(secrets))
    os.symlink("/etc", secrets / "etc")
    refused("secret_ref_disallowed", *PUBLIC, "openbao:etc/passwd", secrets_dir=str(secrets))
    assert describe_provider_secret_status(*PUBLIC, "openbao:etc/passwd", secrets_dir=str(secrets)) == "disallowed"
    # A relative link that climbs out, or climbs at all, is refused the same way, as is one to an absolute path inside.
    os.symlink("../outside/token", secrets / "climbs")
    refused("secret_ref_disallowed", *PUBLIC, "openbao:climbs", secrets_dir=str(secrets))
    (secrets / "inside").mkdir()
    (secrets / "inside" / "k").write_text(KEY)
    os.symlink("inside/../inside/k", secrets / "wanders")
    refused("secret_ref_disallowed", *PUBLIC, "openbao:wanders", secrets_dir=str(secrets))
    os.symlink(secrets / "inside" / "k", secrets / "absolute")
    refused("secret_ref_disallowed", *PUBLIC, "openbao:absolute", secrets_dir=str(secrets))
    os.symlink("inside/k", secrets / "descends")
    assert resolve_provider_secret(*PUBLIC, "openbao:descends", secrets_dir=str(secrets)) == KEY


def test_a_link_loop_is_refused_not_followed_forever(secrets):
    os.symlink("b", secrets / "a")
    os.symlink("a", secrets / "b")
    refused("secret_ref_disallowed", *PUBLIC, "openbao:a", secrets_dir=str(secrets))


def test_a_directory_where_the_key_should_be_is_not_mounted(secrets):
    (secrets / "c1" / "providers" / "anthropic").mkdir(parents=True)
    refused("secret_not_mounted", *PUBLIC, "openbao:c1/providers/anthropic", secrets_dir=str(secrets))


@pytest.mark.parametrize("content, code", [
    (b"", "secret_not_mounted"), (b"  \n\n", "secret_not_mounted"), (b"\xff\xfe\x00k", "secret_invalid"),
    (b"a" * (MAX_KEY_BYTES + 1), "secret_invalid"), (b"two\nlines", "secret_invalid"), (b"a b", "secret_invalid"),
])
def test_a_file_that_is_empty_too_large_not_text_or_not_one_line_is_refused(secrets, content, code):
    (secrets / "k").write_bytes(content)
    err = refused(code, *PUBLIC, "openbao:k", secrets_dir=str(secrets))
    no_leak(err, str(secrets))
    assert describe_provider_secret_status(*PUBLIC, "openbao:k", secrets_dir=str(secrets)) == "not_mounted"


def test_a_file_of_exactly_the_limit_is_read(secrets):
    (secrets / "k").write_bytes(b"k" * MAX_KEY_BYTES)
    assert resolve_provider_secret(*PUBLIC, "openbao:k", secrets_dir=str(secrets)) == "k" * MAX_KEY_BYTES


def test_a_ref_is_resolved_even_for_a_keyless_kind_when_it_names_one(secrets):
    (secrets / "ollama").write_text(KEY)
    assert resolve_provider_secret("ollama", "http://127.0.0.1:11434", "openbao:ollama", secrets_dir=str(secrets)) == KEY


def test_the_status_is_only_ever_one_of_five_words(secrets):
    seen = {
        describe_provider_secret_status("ollama", "http://127.0.0.1:1", None),
        describe_provider_secret_status(*PUBLIC, None),
        describe_provider_secret_status(*PUBLIC, "env:ANTHROPIC_API_KEY", environ={"ANTHROPIC_API_KEY": KEY}),
        describe_provider_secret_status(*PUBLIC, "env:PGPASSWORD", environ={"PGPASSWORD": KEY}),
        describe_provider_secret_status(*PUBLIC, "openbao:x", secrets_dir=str(secrets)),
    }
    # Spec 0044's sixth, subscription_harness, is an acpx_harness provider's only (test_spec0044.py).
    assert seen == set(SECRET_STATUSES) - {"subscription_harness"}
    assert KEY not in seen

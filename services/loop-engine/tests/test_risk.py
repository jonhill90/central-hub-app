"""Spec 0019: risk facts come from the changed paths, computed by the engine, never a model."""

import pytest
from conftest import node, starter

from loop_engine import risk
from loop_engine.schema import KNOWN_FACTS

PATH_FACTS = [
    ("hosts/kubernetes/home/c1/root/values.yaml", {"touches.hosts"}),
    ("HOSTS/x.yaml", {"touches.hosts"}),
    ("./hosts/a", {"touches.hosts"}),
    (".github/workflows/ci.yml", {"touches.ci"}),
    ("services/mcp/migrations/0002_add.py", {"touches.migrations"}),
    ("migrations/0001.py", {"touches.migrations"}),
    ("services/loop-engine/sql/loop_schema.sql", {"touches.migrations"}),
    ("apps/facts-db/files/init.sql", {"touches.migrations"}),
    ("apps/x/external-secret.yaml", {"touches.secrets"}),
    ("apps/openbao/values.yaml", {"touches.secrets"}),
    ("charts/vault/x.yaml", {"touches.secrets"}),
    (".sops.yaml", {"touches.secrets"}),
    ("services/web/.env", {"touches.secrets"}),
    (".env.local", {"touches.secrets"}),
    ("deploy/prod.env", {"touches.secrets"}),
    ("config/credentials.json", {"touches.secrets"}),
    ("services/web/src/lib/auth.ts", {"touches.secrets"}),
    ("docs/standards/components.md", {"touches.foss_register"}),
    ("docs/standards/components.yaml", {"touches.foss_register"}),
    ("docs/standards/0001-components.md", {"touches.foss_register"}),
    ("docs/standards/foss-exceptions.yaml", {"touches.foss_register"}),
    ("hosts/c1/apps/openbao/secret.sql", {"touches.hosts", "touches.secrets", "touches.migrations"}),
    ("docs/README.md", set()),
    ("services/web/src/app/page.tsx", set()),
    ("services/loop-engine/graphs/pr-review-loop.json", set()),
    ("ghosts/hosts.md", set()),
    ("docs/standards/components-guide/readme.md", set()),
]


def true_facts(facts: risk.RiskFacts) -> set:
    return {name for name, value in facts.as_facts().items() if value}


@pytest.mark.parametrize("path,expected", PATH_FACTS, ids=[p for p, _ in PATH_FACTS])
def test_each_path_sets_exactly_its_facts(path, expected):
    assert true_facts(risk.facts_for([path])) == expected


def test_a_plain_diff_sets_no_fact():
    facts = risk.facts_for(["services/web/src/app/page.tsx", "docs/README.md"])
    assert not facts.any_high_risk
    assert true_facts(facts) == set()


def test_an_empty_diff_sets_no_fact():
    assert not risk.facts_for([]).any_high_risk


@pytest.mark.parametrize("path", ["../outside", "/etc/passwd", "", "a/../../b", "C:/x", "a\x00b"])
def test_a_path_that_is_not_plain_sets_every_fact(path):
    facts = risk.facts_for(["docs/README.md", path])
    assert true_facts(facts) == set(KNOWN_FACTS)


def test_every_known_fact_has_a_rule():
    assert set(risk.RULES) == set(KNOWN_FACTS)
    assert set(risk.RiskFacts().as_facts()) == set(KNOWN_FACTS)


def test_evaluate_any_and_all():
    facts = risk.facts_for(["hosts/a", ".github/b"])
    assert risk.evaluate({"any": ["touches.hosts", "touches.secrets"]}, facts) == "YES"
    assert risk.evaluate({"any": ["touches.secrets", "touches.migrations"]}, facts) == "NO"
    assert risk.evaluate({"all": ["touches.hosts", "touches.ci"]}, facts) == "YES"
    assert risk.evaluate({"all": ["touches.hosts", "touches.secrets"]}, facts) == "NO"


@pytest.mark.parametrize(
    "condition", [{"any": ["touches.nothing"]}, {"none": ["touches.hosts"]}, {}, {"any": []}, "touches.hosts"]
)
def test_evaluate_refuses_a_malformed_condition(condition):
    with pytest.raises(ValueError):
        risk.evaluate(condition, risk.RiskFacts())


@pytest.mark.parametrize(
    "path,answer",
    [
        ("hosts/c1/values.yaml", "YES"),
        (".github/workflows/ci.yml", "YES"),
        ("services/x/migrations/1.py", "YES"),
        ("apps/x/sops-secret.yaml", "YES"),
        ("docs/standards/components.md", "NO"),  # the starter graph's diamond does not test touches.foss_register
        ("services/web/src/app/page.tsx", "NO"),
    ],
)
def test_the_pr_review_diamond(path, answer):
    condition = node(starter("pr-review-loop"), "risk")["condition"]
    assert risk.evaluate(condition, risk.facts_for([path])) == answer

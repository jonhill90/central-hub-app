-- The fact graph's three tables, copied unchanged from facts-db's init.sql in the platform repository
-- (jonhill90/central-hub, hosts/kubernetes/home/c1/apps/facts-db/files/init.sql at e9e2e85b), without its roles and
-- grants. Spec 0021's emit-facts tests load a run's facts into these, so every REFERENCES and CHECK there holds here.
CREATE TABLE public.entities (
    entity_id  TEXT PRIMARY KEY,
    kind       TEXT NOT NULL,
    label      TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE TABLE public.evidence (
    evidence_id    TEXT PRIMARY KEY,
    source_kind    TEXT NOT NULL,
    source_ref     TEXT NOT NULL,
    content_sha256 TEXT,
    observed_at    TEXT NOT NULL,
    notes          TEXT
);
CREATE TABLE public.facts (
    fact_id       TEXT PRIMARY KEY,
    subject_id    TEXT NOT NULL REFERENCES public.entities(entity_id),
    predicate     TEXT NOT NULL,
    object_value  TEXT NOT NULL,
    trust_grade   TEXT NOT NULL CHECK (trust_grade IN ('measured_live', 'sourced', 'inferred', 'not_tested')),
    evidence_id   TEXT NOT NULL REFERENCES public.evidence(evidence_id),
    valid_from    TEXT NOT NULL,
    valid_to      TEXT,
    recorded_at   TEXT NOT NULL,
    superseded_at TEXT,
    superseded_by TEXT REFERENCES public.facts(fact_id)
);

-- realdata-harness-sample.sql: a made-up dump in facts-graph.sql's shape, for scripts/test_realdata_visual_harness.py only.
-- It is not data and never a proof: the harness's proof runs load the notebook's real dump, named with --facts-sql.
-- Rows: 2 entities, 1 evidence, 3 facts (all trust_grade 'sourced').
-- Loaded by psql -X --single-transaction -v ON_ERROR_STOP=1 as facts_loader: one transaction.
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
TRUNCATE TABLE public.facts, public.evidence, public.entities;
INSERT INTO public.entities (entity_id, kind, label, created_at) VALUES
('project:sample', 'project', 'Sample project', '2026-12-01T00:00:00Z'),
('note:sample', 'note', 'Sample note', '2026-12-01T00:00:00Z');
INSERT INTO public.evidence (evidence_id, source_kind, source_ref, content_sha256, observed_at, notes) VALUES
('evidence:sample', 'notebook_note', 'sample.md', NULL, '2026-12-01T00:00:00Z', NULL);
INSERT INTO public.facts (fact_id, subject_id, predicate, object_value, trust_grade, evidence_id, valid_from, valid_to, recorded_at, superseded_at, superseded_by) VALUES
('fact:sample-1', 'note:sample', 'in_project', 'project:sample', 'sourced', 'evidence:sample', '2026-12-01T00:00:00Z', NULL, '2026-12-01T00:00:00Z', NULL, NULL),
('fact:sample-2', 'note:sample', 'status', 'current', 'sourced', 'evidence:sample', '2026-12-01T00:00:00Z', NULL, '2026-12-01T00:00:00Z', NULL, NULL),
('fact:sample-3', 'project:sample', 'description', 'A made-up project', 'sourced', 'evidence:sample', '2026-12-01T00:00:00Z', NULL, '2026-12-01T00:00:00Z', NULL, NULL);

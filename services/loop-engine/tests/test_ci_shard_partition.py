"""Verify CI loop-engine 2-way shard partition covers all test files without overlap or drops."""

from pathlib import Path


def _partition_files(files: list[str], shard: int, total: int = 2) -> list[str]:
    ordered = sorted(files)
    return [f for i, f in enumerate(ordered) if i % total == (shard - 1)]


def test_ci_shard_partition_covers_all_test_files_disjointly() -> None:
    tests_dir = Path(__file__).resolve().parent
    all_files = sorted(f"tests/{p.name}" for p in tests_dir.glob("test_*.py"))
    assert len(all_files) >= 2

    shard_1 = _partition_files(all_files, shard=1, total=2)
    shard_2 = _partition_files(all_files, shard=2, total=2)

    assert shard_1
    assert shard_2
    assert set(shard_1).isdisjoint(set(shard_2))
    assert sorted(shard_1 + shard_2) == all_files

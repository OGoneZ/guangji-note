"""A developer's exported database must not become the test fixture's target."""
import json
import os
from pathlib import Path
import subprocess
import sys


def test_default_test_environment_overrides_exported_user_data(tmp_path):
    sentinel = tmp_path / "personal.db"
    sentinel.write_text("do not touch")
    env = dict(os.environ, DATABASE_URL=f"sqlite:///{sentinel}",
               LIBRARY_ARCHIVE_DIR=str(tmp_path / "personal-archive"),
               LIBRARY_WORK_DIR=str(tmp_path / "personal-work"))
    env.pop("TEST_DATABASE_READY", None)
    conftest = Path(__file__).with_name("conftest.py")
    result = subprocess.run(
        [sys.executable, "-c", (
            "import json,os,runpy,sys; runpy.run_path(sys.argv[1]); "
            "print(json.dumps({key:os.environ[key] for key in "
            "['DATABASE_URL','LIBRARY_ARCHIVE_DIR','LIBRARY_WORK_DIR','TEST_DATABASE_READY']}))"
        ), str(conftest)], env=env, text=True, capture_output=True, check=True,
    )
    actual = json.loads(result.stdout)
    for key in ("DATABASE_URL", "LIBRARY_ARCHIVE_DIR", "LIBRARY_WORK_DIR"):
        assert actual[key] != env[key]
    assert actual["TEST_DATABASE_READY"] == "1"
    assert sentinel.read_text() == "do not touch"

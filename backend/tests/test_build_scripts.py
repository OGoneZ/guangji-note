"""Exercise sidecar packaging without PyInstaller, Rust, or developer secrets."""

import json
import os
from pathlib import Path
import shutil
import subprocess

import pytest


@pytest.mark.skipif(os.name == "nt", reason="build.sh requires Bash; Windows uses build.bat")
@pytest.mark.parametrize("fail", [False, True])
def test_sidecar_build_stages_only_template_and_preserves_real_env(tmp_path, fail):
    repo = tmp_path / "checkout with spaces"
    backend = repo / "backend"
    (backend / "app/db").mkdir(parents=True)
    shutil.copyfile(Path(__file__).resolve().parents[1] / "build.sh", backend / "build.sh")
    (repo / ".env.example").write_text("PUBLIC_TEMPLATE=1\n")
    (repo / ".env").write_text("ROOT_PRIVATE_SENTINEL=untouched\n")
    (backend / ".env").write_text("BACKEND_PRIVATE_SENTINEL=untouched\n")
    (backend / "app/db/builtin_providers.json").write_text("[]")
    (backend / "main.py").write_text("# packaging fixture\n")
    mock_bin = tmp_path / "mock-bin"
    mock_bin.mkdir()
    rustc = mock_bin / "rustc"
    rustc.write_text("#!/bin/sh\nprintf 'host: aarch64-apple-darwin\\n'\n")
    rustc.chmod(0o755)
    pyinstaller = mock_bin / "pyinstaller"
    pyinstaller.write_text('''#!/usr/bin/env python3
import json, os, pathlib, sys
args = sys.argv[1:]
pathlib.Path('build-arguments.json').write_text(json.dumps(args))
for index, arg in enumerate(args):
    if arg == '--add-data':
        source, destination = args[index + 1].rsplit(':', 1)
        source = pathlib.Path(source)
        assert source.is_file(), source
        if source.name == '.env':
            assert source.parent != pathlib.Path.cwd()
            assert source.parent != pathlib.Path.cwd() / 'backend'
            assert source.read_text() == 'PUBLIC_TEMPLATE=1\\n'
if os.getenv('MOCK_BUILD_FAIL') == '1':
    sys.exit(23)
bundle = pathlib.Path(args[args.index('--distpath') + 1]) / 'GuangjiBackend'
bundle.mkdir(parents=True)
(bundle / 'GuangjiBackend').write_text('binary fixture')
''')
    pyinstaller.chmod(0o755)
    staging_root = tmp_path / "temp with spaces"
    staging_root.mkdir()
    result = subprocess.run(
        ["bash", str(backend / "build.sh")],
        cwd=tmp_path,
        env={**os.environ, "PATH": f"{mock_bin}{os.pathsep}{os.environ['PATH']}",
             "TMPDIR": str(staging_root), "MOCK_BUILD_FAIL": "1" if fail else "0"},
        text=True, capture_output=True,
    )
    assert result.returncode == (23 if fail else 0), result.stderr
    assert (repo / ".env").read_text() == "ROOT_PRIVATE_SENTINEL=untouched\n"
    assert (backend / ".env").read_text() == "BACKEND_PRIVATE_SENTINEL=untouched\n"
    args = json.loads((repo / "build-arguments.json").read_text())
    data = [args[i + 1] for i, arg in enumerate(args) if arg == "--add-data"]
    assert f"{backend}/app/db/builtin_providers.json:." in data
    assert f"{backend}/app/db/builtin_providers.json:app/db" in data
    assert not list(staging_root.iterdir()), "staging directory must be removed even when packaging fails"
    if not fail:
        assert (repo / "guangji_frontend/src-tauri/bin/GuangjiBackend/GuangjiBackend-aarch64-apple-darwin").is_file()

#!/usr/bin/env python3
"""Opt-in live acceptance: empty isolated DB → collect → transcript → note/archive.

Calls the configured ASR/summary services and downloads real media. Never uses
or changes the production library. Temporary media is removed on completion.
Usage: uv run --project backend python scripts/validate-collection.py <video URL> --report /tmp/report.json
"""
import argparse
from contextlib import asynccontextmanager
import json
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import time

ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('url')
    parser.add_argument('--report', type=Path, required=True)
    args = parser.parse_args()
    args.report = args.report.expanduser().resolve()
    from dotenv import load_dotenv
    load_dotenv(ROOT / '.env')
    required = ('SUMMARY_BASE_URL', 'SUMMARY_API_KEY', 'SUMMARY_MODEL', 'REMOTE_ASR_URL')
    if not all(os.getenv(key) for key in required):
        parser.error('Configure summary and ASR services in the repository .env first')
    started = time.monotonic()
    with TemporaryDirectory(prefix='guangji-live-validation-') as temporary:
        scratch = Path(temporary)
        os.environ.update(DATABASE_URL=f'sqlite:///{scratch / "library.db"}',
                          LIBRARY_ARCHIVE_DIR=str(scratch / 'archive'),
                          LIBRARY_WORK_DIR=str(scratch / 'work'), TRANSCRIBER_TYPE='remote-asr')
        # Relative config/db files must never resolve into the user's library.
        os.chdir(scratch)
        sys.path.insert(0, str(ROOT / 'backend'))
        from alembic import command
        from alembic.config import Config
        cfg = Config(str(ROOT / 'backend/alembic.ini'))
        cfg.set_main_option('script_location', str(ROOT / 'backend/alembic'))
        cfg.set_main_option('sqlalchemy.url', os.environ['DATABASE_URL'])
        command.upgrade(cfg, 'head')
        from app import create_app
        from app.db.engine import SessionLocal
        from app.db.models.providers import Provider
        from app.db.models.models import Model
        from app.db.models.library import Job, NoteVersion, Transcript
        from app.services import archive_service, job_service, storage
        from fastapi.testclient import TestClient
        from sqlalchemy import select
        with SessionLocal() as db:
            db.add(Provider(id='validation', name='Validation', logo='', type='custom',
                            api_key=os.environ['SUMMARY_API_KEY'], base_url=os.environ['SUMMARY_BASE_URL'], enabled=1))
            db.add(Model(provider_id='validation', model_name=os.environ['SUMMARY_MODEL']))
            db.commit()

        @asynccontextmanager
        async def lifespan(_app):
            yield

        report = {'passed': False, 'jobs': [], 'production_data_touched': False}
        with TestClient(create_app(lifespan)) as client:
            response = client.post('/api/library/items', json={
                'url': args.url, 'archive': True, 'note': True,
                'provider_id': 'validation', 'model_name': os.environ['SUMMARY_MODEL'],
            })
            response.raise_for_status()
            item_id = response.json()['data']['item']['id']
            # Use the exact worker claim/dispatch logic, with no pre-seeded
            # transcript, media or note, and commit every scheduling iteration.
            for _ in range(20):
                with SessionLocal() as db:
                    job = job_service._claim(db)
                    key, kind = (job.id, job.kind) if job else (None, None)
                    db.commit()
                if key is None:
                    break
                print(f'Running real {kind} job', flush=True)
                step = time.monotonic()
                job_service.execute_job(key)
                report['jobs'].append({'kind': kind, 'seconds': round(time.monotonic() - step, 2)})
            detail = client.get(f'/api/library/items/{item_id}').json()['data']
            report['states'] = {key: detail[key] for key in ('archive_status', 'transcript_status', 'note_status')}
            with SessionLocal() as db:
                transcript = db.get(Transcript, item_id)
                report['transcript_source'] = transcript.source if transcript else None
                report['transcript_characters'] = len(transcript.full_text) if transcript else 0
                report['notes'] = len(list(db.execute(select(NoteVersion).where(NoteVersion.item_id == item_id)).scalars()))
                report['errors'] = [{'kind': job.kind, 'code': job.error_code}
                                    for job in db.execute(select(Job)).scalars() if job.status != 'ready']
            video = storage.item_dir(item_id) / 'media/video.mp4'
            if video.is_file():
                manifest = json.loads((storage.item_dir(item_id) / 'manifest.json').read_text())
                report['media_bytes'] = video.stat().st_size
                report['hash_matches'] = archive_service.sha256_of(video) == manifest['files']['media/video.mp4']['sha256']
            report['passed'] = (all(value == 'ready' for value in report['states'].values())
                                and report['notes'] > 0 and report.get('hash_matches', False) and not report['errors'])
        report['total_seconds'] = round(time.monotonic() - started, 2)
        args.report.expanduser().resolve().write_text(json.dumps(report, ensure_ascii=False, indent=2))
        print(json.dumps(report, ensure_ascii=False, indent=2), flush=True)
        if not report['passed']:
            raise SystemExit(1)


if __name__ == '__main__':
    main()

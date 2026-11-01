"""Local-first personal video library. Run: python -m collection.server."""
import asyncio
from contextlib import asynccontextmanager, suppress
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
from urllib.parse import parse_qs, urlparse

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
import requests

ROOT = Path(__file__).resolve().parents[2]
load_dotenv(ROOT / '.env')
STAGES = {'queued': '等待处理', 'downloading': '提取音轨', 'transcribing': '语音转写',
          'summarizing': '生成解读', 'archiving': '归档完整视频', 'ready': '已完成', 'failed': '处理失败'}


def now():
    return datetime.now(timezone.utc).isoformat()


def canonical_url(text):
    """Accept BV/share text; never pass an arbitrary host to the downloader."""
    match = re.search(r'BV[0-9A-Za-z]{10}(?![0-9A-Za-z])', text)
    if not match:
        short = re.search(r'https?://b23\.tv/[A-Za-z0-9]+', text)
        if short:
            url = short[0]
            for _ in range(5):
                parsed = urlparse(url)
                if parsed.scheme not in ('http', 'https') or parsed.hostname not in ('b23.tv', 'www.bilibili.com', 'bilibili.com'):
                    break
                if parsed.hostname != 'b23.tv':
                    return canonical_url(url)
                with requests.head(url, allow_redirects=False, timeout=10) as response:
                    from urllib.parse import urljoin
                    url = urljoin(url, response.headers.get('Location', ''))
            raise ValueError('短链接未能解析，请粘贴视频的 BV 链接')
        raise ValueError('请输入 Bilibili 视频链接或 BV 号')
    part = re.search(r'[?&]p=(\d+)', text)
    p = int(part[1]) if part else 1
    if not 1 <= p <= 10000:
        raise ValueError('分 P 序号无效')
    key = match[0] + (f'_p{p}' if p > 1 else '')
    return key, f'https://www.bilibili.com/video/{match[0]}' + (f'?p={p}' if p > 1 else '')


class Library:
    def __init__(self, data, archive, results):
        self.data, self.archive, self.results = map(Path, (data, archive, results))
        self.data.mkdir(parents=True, exist_ok=True)
        self.archive.mkdir(parents=True, exist_ok=True)
        self.results.mkdir(parents=True, exist_ok=True)
        self.db = self.data / 'library.sqlite3'
        with self.connect() as con:
            con.executescript('''
            PRAGMA journal_mode=WAL;
            CREATE TABLE IF NOT EXISTS collections(id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL);
            CREATE TABLE IF NOT EXISTS items(
              id TEXT PRIMARY KEY, url TEXT NOT NULL, title TEXT NOT NULL, author TEXT DEFAULT '',
              duration REAL DEFAULT 0, bytes INTEGER DEFAULT 0, created_at TEXT NOT NULL,
              status TEXT NOT NULL, error TEXT DEFAULT '', summary TEXT DEFAULT '',
              transcript TEXT DEFAULT '', excerpt TEXT DEFAULT '', tags TEXT DEFAULT '[]',
              starred INTEGER DEFAULT 0, reviewed INTEGER DEFAULT 0, trashed INTEGER DEFAULT 0,
              collection_id INTEGER REFERENCES collections(id), progress REAL DEFAULT 0,
              note TEXT DEFAULT '', height INTEGER DEFAULT 0);
            ''')
            con.execute("UPDATE items SET status='queued' WHERE status IN ('downloading','transcribing','summarizing','archiving')")
        self.import_archives()

    def connect(self):
        con = sqlite3.connect(self.db, timeout=15)
        con.row_factory = sqlite3.Row
        con.execute('PRAGMA foreign_keys=ON')
        return con

    def update(self, key, **values):
        with self.connect() as con:
            con.execute('UPDATE items SET ' + ','.join(f'{k}=?' for k in values) + ' WHERE id=?', [*values.values(), key])

    def get(self, key):
        with self.connect() as con:
            row = con.execute('SELECT * FROM items WHERE id=?', (key,)).fetchone()
        if row is None:
            raise HTTPException(404, '收藏不存在')
        return dict(row)

    @staticmethod
    def public(row, detail=False):
        item = dict(row)
        item['tags'] = json.loads(item['tags'])
        for field in ('starred', 'reviewed', 'trashed'):
            item[field] = bool(item[field])
        item['stage_label'] = STAGES[item['status']]
        if not detail:
            item.pop('summary')
            item.pop('transcript')
            item.pop('note')
        return item

    def import_one(self, key):
        if not re.fullmatch(r'BV[A-Za-z0-9]{10}(?:_p\d+)?', key):
            return
        folder = self.archive / key
        manifest = json.loads((folder / 'manifest.json').read_text())
        summary = (folder / 'summary.md').read_text()
        transcript = (folder / 'transcript.txt').read_text()
        quote = re.search(r'^>\s*(.+)', summary, re.M)
        excerpt = quote[1].removeprefix('主题：') if quote else re.sub(r'[#*\[\]>]', '', summary)[:180]
        with self.connect() as con:
            con.execute('INSERT OR IGNORE INTO items(id,url,title,created_at,status) VALUES(?,?,?,?,?)',
                        (key, manifest['source_url'], manifest['title'], manifest['archived_at'], 'ready'))
        self.update(key, title=manifest['title'], url=manifest['source_url'], author=manifest.get('uploader') or '',
                    duration=manifest['media']['duration'], height=manifest['media'].get('height') or 0,
                    bytes=manifest['files']['video.mp4']['bytes'], summary=summary, transcript=transcript,
                    excerpt=excerpt, status='ready', error='')
        poster = folder / 'poster.jpg'
        if not poster.exists():
            result = subprocess.run(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-ss', '2', '-i',
                                    str(folder / 'video.mp4'), '-frames:v', '1', '-vf', 'scale=960:-2',
                                    '-y', str(folder / 'poster.tmp.jpg')], capture_output=True, timeout=30)
            if result.returncode == 0:
                (folder / 'poster.tmp.jpg').replace(poster)

    def import_archives(self):
        for path in self.archive.glob('*/manifest.json'):
            try:
                self.import_one(path.parent.name)
            except (ValueError, OSError, KeyError, subprocess.TimeoutExpired):
                # A partial archive must not prevent opening the rest of the library.
                continue

    async def worker(self):
        while True:
            with self.connect() as con:
                row = con.execute("SELECT * FROM items WHERE status='queued' ORDER BY created_at LIMIT 1").fetchone()
            if row is None:
                await asyncio.sleep(1)
                continue
            key = row['id']
            self.update(key, status='downloading', error='')
            log = self.data / f'{key}.log'
            process = None
            try:
                env = {**os.environ, 'ARCHIVE_VIDEO': 'true', 'VIDEO_ARCHIVE_DIR': str(self.archive),
                       'PYTHONUNBUFFERED': '1'}
                process = await asyncio.create_subprocess_exec(
                    sys.executable, str(ROOT / 'backend/verify_bilibili.py'), row['url'],
                    cwd=ROOT / 'backend', env=env, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT)
                with log.open('w') as handle:
                    async for raw in process.stdout:
                        line = raw.decode(errors='replace')
                        handle.write(line)
                        handle.flush()
                        for marker, stage in [('[1/3]', 'downloading'), ('[2/3]', 'transcribing'),
                                              ('[3/3]', 'summarizing'), ('[archive]', 'archiving')]:
                            if marker in line:
                                self.update(key, status=stage)
                if await process.wait() != 0:
                    raise RuntimeError('pipeline failed')
                await asyncio.to_thread(self.import_one, key)
                if self.get(key)['status'] != 'ready':
                    raise RuntimeError('archive missing')
            except asyncio.CancelledError:
                if process and process.returncode is None:
                    process.terminate()
                    try:
                        await asyncio.wait_for(process.wait(), 8)
                    except asyncio.TimeoutError:
                        process.kill()
                        await process.wait()
                self.update(key, status='queued')
                raise
            except Exception:
                stage = STAGES.get(self.get(key)['status'], '处理')
                self.update(key, status='failed', error=f'{stage}未完成，请检查网络与服务配置后重试。详细日志保存在本机 data/library 中。')


class AddItem(BaseModel):
    url: str = Field(min_length=1, max_length=3000)
    collection_id: int | None = None


class EditItem(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=200)
    tags: list[str] | None = Field(default=None, max_length=20)
    starred: bool | None = None
    reviewed: bool | None = None
    trashed: bool | None = None
    collection_id: int | None = None
    note: str | None = Field(default=None, max_length=30000)
    progress: float | None = Field(default=None, ge=0, allow_inf_nan=False)


class CollectionName(BaseModel):
    name: str = Field(min_length=1, max_length=40)


def create_app(data=None, archive=None, results=None, run_worker=True):
    data = Path(data or ROOT / 'data/library')
    archive = Path(archive or os.getenv('VIDEO_ARCHIVE_DIR') or ROOT / 'archive').expanduser().resolve()
    results = Path(results or ROOT / 'backend/note_results')
    library = Library(data, archive, results)

    @asynccontextmanager
    async def lifespan(app):
        task = asyncio.create_task(library.worker()) if run_worker else None
        yield
        if task:
            task.cancel()
            with suppress(asyncio.CancelledError):
                await task

    app = FastAPI(title='拾光 · Personal library', lifespan=lifespan)
    app.state.library = library

    @app.middleware('http')
    async def local_mutations(request: Request, call_next):
        if request.method in ('POST', 'PATCH', 'DELETE'):
            # JSON-only mutations + loopback service prevent cross-site form writes.
            origin = request.headers.get('origin')
            if origin and urlparse(origin).netloc != request.headers.get('host'):
                from fastapi.responses import JSONResponse
                return JSONResponse({'detail': '请求来源不匹配'}, status_code=403)
            if request.headers.get('content-type', '').split(';')[0] != 'application/json':
                from fastapi.responses import JSONResponse
                return JSONResponse({'detail': '需要 JSON 请求'}, status_code=415)
        return await call_next(request)

    @app.get('/api/library')
    def list_library():
        with library.connect() as con:
            items = [library.public(row) for row in con.execute('SELECT * FROM items ORDER BY created_at DESC')]
            collections = [dict(row) for row in con.execute('SELECT * FROM collections ORDER BY id')]
        return {'items': items, 'collections': collections,
                'config': {'asr_configured': bool(os.getenv('REMOTE_ASR_URL')),
                           'summary_configured': all(os.getenv(k) for k in ('SUMMARY_BASE_URL', 'SUMMARY_API_KEY', 'SUMMARY_MODEL')),
                           'archive_max_height': int(os.getenv('VIDEO_ARCHIVE_MAX_HEIGHT', '1080'))}}

    @app.get('/api/library/search')
    def search(q: str = ''):
        with library.connect() as con:
            rows = con.execute("SELECT id FROM items WHERE instr(lower(title||' '||author||' '||summary||' '||transcript||' '||tags||' '||note),lower(?))>0", (q[:500],)).fetchall()
        return {'ids': [row['id'] for row in rows]}

    @app.post('/api/library/items')
    def add_item(body: AddItem):
        try:
            key, url = canonical_url(body.url)
        except (ValueError, requests.RequestException) as exc:
            raise HTTPException(400, str(exc) if isinstance(exc, ValueError) else '短链接解析失败，请使用 BV 链接')
        with library.connect() as con:
            existing = con.execute('SELECT id,trashed FROM items WHERE id=?', (key,)).fetchone()
            if existing:
                con.execute('UPDATE items SET trashed=0 WHERE id=?', (key,))
                return {'id': key, 'existing': True}
            required = ('SUMMARY_BASE_URL', 'SUMMARY_API_KEY', 'SUMMARY_MODEL', 'REMOTE_ASR_URL')
            if not all(os.getenv(k) for k in required):
                raise HTTPException(409, '请先在本机 .env 中配置 ASR 和总结服务')
            try:
                con.execute('INSERT INTO items(id,url,title,created_at,status,collection_id) VALUES(?,?,?,?,?,?)',
                            (key, url, '正在读取视频信息…', now(), 'queued', body.collection_id))
            except sqlite3.IntegrityError:
                raise HTTPException(400, '收藏夹不存在')
        return {'id': key, 'existing': False}

    @app.get('/api/library/items/{key}')
    def detail(key: str):
        item = library.public(library.get(key), detail=True)
        item['segments'] = []
        path = library.archive / key / 'transcript.json'
        if item['status'] == 'ready' and path.exists():
            data = json.loads(path.read_text())
            if (data.get('raw') or {}).get('_guangji', {}).get('timestamps_available'):
                item['segments'] = data.get('segments', [])
        return item

    @app.patch('/api/library/items/{key}')
    def edit(key: str, body: EditItem):
        item = library.get(key)
        values = body.model_dump(exclude_unset=True)
        if any(v is None and k != 'collection_id' for k, v in values.items()):
            raise HTTPException(400, '字段不能为空')
        if 'tags' in values:
            values['tags'] = json.dumps(list(dict.fromkeys(t.strip()[:40] for t in values['tags'] if t.strip())), ensure_ascii=False)
        if 'progress' in values:
            values['progress'] = min(values['progress'], item['duration'])
        if values:
            try:
                library.update(key, **values)
            except sqlite3.IntegrityError:
                raise HTTPException(400, '收藏夹不存在')
        return library.public(library.get(key))

    @app.post('/api/library/items/{key}/retry')
    def retry(key: str):
        if library.get(key)['status'] != 'failed':
            raise HTTPException(409, '只有失败的任务可以重试')
        library.update(key, status='queued', error='')
        return {'ok': True}

    @app.post('/api/library/collections')
    def add_collection(body: CollectionName):
        name = body.name.strip()
        if not name:
            raise HTTPException(400, '请输入收藏夹名称')
        with library.connect() as con:
            try:
                cursor = con.execute('INSERT INTO collections(name) VALUES(?)', (name,))
            except sqlite3.IntegrityError:
                raise HTTPException(409, '同名收藏夹已经存在')
        return {'id': cursor.lastrowid, 'name': name}

    @app.get('/api/library/media/{key}/{name}')
    def media(key: str, name: str):
        library.get(key)
        allowed = {'video.mp4': 'video/mp4', 'poster.jpg': 'image/jpeg', 'summary.md': 'text/markdown',
                   'transcript.txt': 'text/plain', 'subtitles.srt': 'application/x-subrip', 'manifest.json': 'application/json'}
        if name not in allowed:
            raise HTTPException(404)
        path = library.archive / key / name
        if not path.is_file():
            raise HTTPException(404)
        return FileResponse(path, media_type=allowed[name], filename=name if name not in ('video.mp4', 'poster.jpg') else None)

    dist = ROOT / 'guangji_frontend/dist'
    if dist.exists():
        app.mount('/', StaticFiles(directory=dist, html=True), name='frontend')
    return app


if __name__ == '__main__':
    import uvicorn
    uvicorn.run(create_app(), host='127.0.0.1', port=int(os.getenv('LIBRARY_PORT', '3015')))

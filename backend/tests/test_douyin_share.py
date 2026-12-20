"""Public Douyin shares, exercised offline with the real archive worker and FFmpeg."""
import json
from unittest.mock import Mock

import ffmpeg
import pytest
import requests

from app.downloaders import douyin_share as share
from app.services import archive_service, storage, transcript_service
from app.services.processing_progress import reporting
from tests.test_archive_jobs import make_mp4
from tests.test_review_regressions import drain, text

SHORT = "https://v.douyin.com/Example/"
PAGE = "https://www.iesdouyin.com/share/video/12345678/"
PLAY = "https://aweme.snssdk.com/aweme/v1/playwm/?video_id=example"
EDGE = "https://example.douyinvod.com/clip?token=sensitive"


def page(**changes):
    item = {
        "aweme_id": "12345678", "desc": "一段分享", "author": {"nickname": "测试作者"},
        "video": {"duration": 2000, "play_addr": {"url_list": [PLAY]}},
        **changes,
    }
    info = {"status_code": 0, "item_list": [item]}
    data = {"loaderData": {"layout": None, "video_(id)/page": {"videoInfoRes": info}}}
    return ("<script>window._ROUTER_DATA = " + json.dumps(data) + ";</script>").encode()


def response(url, status, body=b"", **headers):
    result = requests.Response()
    result.url = url
    result.status_code = status
    result._content = body
    result._content_consumed = True
    result.headers.update(headers)
    return result


@pytest.fixture
def network(monkeypatch):
    calls = []
    routes = {SHORT: response(SHORT, 302, Location=PAGE), PAGE: response(PAGE, 200, page()),
              PLAY: response(PLAY, 302, Location=EDGE)}

    def get(self, url, **kwargs):
        assert kwargs["allow_redirects"] is False and kwargs["stream"] is True
        assert "Cookie" not in kwargs["headers"]
        calls.append((url, kwargs["headers"].get("Range")))
        route = routes[url]
        return route() if callable(route) else route

    monkeypatch.setattr(requests.Session, "get", get)
    monkeypatch.setattr(share.article_service, "_assert_public_host", lambda url: None)
    monkeypatch.setattr(share, "sleep", lambda _: None)
    monkeypatch.setattr(archive_service.CookieConfigManager, "get", lambda *_: pytest.fail("unexpected Cookie access"))
    return routes, calls


def mp4(data, start=0, total=None):
    end = start + len(data)
    return response(EDGE, 206, data, **{
        "Content-Type": "video/mp4", "Content-Range": f"bytes {start}-{end - 1}/{total or end}",
    })


def test_share_archive_and_asr_only(network, tmp_path, client):
    routes, calls = network
    routes[EDGE] = mp4(make_mp4(tmp_path / "fixture.mp4").read_bytes())
    item = client.post("/api/library/items", json={"url": SHORT, "archive": True}).json()["data"]["item"]
    drain()
    detail = client.get(f"/api/library/items/{item['id']}").json()["data"]
    assert detail["archive_status"] == "ready"
    assert (detail["title"], detail["author"], detail["duration_seconds"]) == ("一段分享", "测试作者", 2)
    assert [url for url, _ in calls] == [SHORT, PAGE, PLAY, EDGE]
    manifest = (storage.item_dir(item["id"]) / "manifest.json").read_text()
    assert "sensitive" not in manifest and "playwm" not in manifest
    audio = archive_service.download_audio("douyin", SHORT, tmp_path / "asr")
    assert [stream["codec_type"] for stream in ffmpeg.probe(str(audio))["streams"]] == ["audio"]


def test_desktop_url_metadata_and_quality_limit(network, tmp_path):
    routes, _ = network
    routes[EDGE] = mp4(make_mp4(tmp_path / "fixture.mp4").read_bytes())
    url = "https://www.douyin.com/video/12345678?from=share"
    assert archive_service.fetch_metadata("douyin", url, tmp_path)["duration"] == 2
    output = archive_service.download_media("douyin", url, tmp_path, max_height=90)
    assert archive_service.validate_media(output, 2)["height"] == 90


def test_resume_is_contiguous_and_does_not_log_urls(network, tmp_path):
    routes, calls = network
    first = mp4(b"abc", total=6)

    def interrupted(_):
        yield b"ab"
        raise requests.ConnectionError("connection closed")

    first.iter_content = interrupted
    responses = iter([first, mp4(b"cd", 2, 6), mp4(b"ef", 4, 6)])
    routes[EDGE] = lambda: next(responses)
    target = tmp_path / "video.mp4"
    progress = []
    with reporting(lambda _, data: progress.append(data)):
        share.download(share.resolve(SHORT), target)
    assert target.read_bytes() == b"abcdef"
    assert [r.split("-")[0] for u, r in calls if u == EDGE] == ["bytes=0", "bytes=2", "bytes=4"]
    assert progress[-1]["percent"] == 100 and "sensitive" not in json.dumps(progress)


@pytest.mark.parametrize("broken", [
    mp4(b"bc", 1, 3),
    response(EDGE, 206, b"ab", **{"Content-Type": "video/mp4", "Content-Range": "bytes 0-2/3"}),
    response(EDGE, 200, b"<html>", **{"Content-Type": "text/html"}),
    response(EDGE, 403),
    response(EDGE, 302, Location="https://127.0.0.1/admin"),
    response(EDGE, 302, Location="https://foo.douyinvod.com.example.com/"),
    response(EDGE, 302, Location="https://example.douyinvod.com:9999/"),
])
def test_rejects_invalid_downloads(network, tmp_path, broken):
    routes, _ = network
    routes[EDGE] = broken
    with pytest.raises(archive_service.ArchiveError) as exc:
        archive_service.download_media("douyin", SHORT, tmp_path)
    assert "sensitive" not in str(exc.value)
    assert not list(tmp_path.iterdir())


@pytest.mark.parametrize("changes", [
    {"aweme_id": "87654321"}, {"is_preview": True}, {"video_control": {"allow_download": False}},
    {"risk_infos": {"reflow_unplayable": 1}}, {"images": [{}]},
])
def test_rejects_wrong_video_preview_and_restricted_shares(network, changes):
    routes, _ = network
    routes[PAGE] = response(PAGE, 200, page(**changes))
    with pytest.raises(share.ShareError):
        share.resolve(SHORT)


def test_unknown_page_layout_keeps_configured_extractor(network, tmp_path, monkeypatch):
    routes, _ = network
    routes[PAGE] = response(PAGE, 200, b"<html></html>")
    monkeypatch.setattr(archive_service.CookieConfigManager, "get", lambda *_: "test=dummy")

    def extract(ydl, url, download):
        assert not download and url == SHORT
        assert ydl.cookiejar.get_cookie_header("https://www.douyin.com/") == "test=dummy"
        return {"title": "原下载器结果"}

    monkeypatch.setattr(archive_service.yt_dlp.YoutubeDL, "extract_info", extract)
    assert archive_service.fetch_metadata("douyin", SHORT, tmp_path)["title"] == "原下载器结果"


@pytest.mark.parametrize("archive_succeeds", [True, False])
def test_parallel_collection_shares_one_transfer_without_blocking_asr_on_failure(
    network, client, tmp_path, monkeypatch, archive_succeeds,
):
    routes, calls = network
    routes[EDGE] = mp4(make_mp4(tmp_path / "fixture.mp4").read_bytes())
    asr = Mock()
    asr.transcript.return_value = text("remote-asr")
    monkeypatch.setattr(transcript_service, "get_transcriber", lambda **_: asr)
    if not archive_succeeds:
        def fail(*args, **kwargs):
            raise archive_service.ArchiveError("archive_error", "测试保存失败")
        monkeypatch.setattr(archive_service, "download_media", fail)

    item = client.post("/api/library/items", json={"url": SHORT, "archive": True}).json()["data"]["item"]
    path = f"/api/library/items/{item['id']}"
    client.post(path + "/transcript")
    drain()
    detail = client.get(path).json()["data"]
    assert detail["archive_status"] == ("ready" if archive_succeeds else "failed")
    assert detail["transcript_status"] == "ready"
    assert [url for url, _ in calls].count(PLAY) == 1
    asr.transcript.assert_called_once()
    assert asr.transcript.call_args.args[0].endswith(".wav" if archive_succeeds else ".m4a")


def test_share_rejects_redirect_to_different_id(network):
    routes, _ = network
    routes[PAGE] = response(PAGE.replace("12345678", "87654321"), 200, page(aweme_id="87654321"))
    with pytest.raises(share.ShareError):
        share.resolve(PAGE)


def test_media_rejects_changed_total_between_ranges(network, tmp_path):
    routes, _ = network
    parts = iter([mp4(b"abc", 0, 6), mp4(b"def", 3, 7)])
    routes[EDGE] = lambda: next(parts)
    with pytest.raises(share.ShareError):
        share.download(share.resolve(SHORT), tmp_path / "video.mp4")
    assert not list(tmp_path.iterdir())


def test_cdn_transient_failure_retries_from_public_play_url(network, tmp_path):
    routes, calls = network
    parts = iter([response(EDGE, 502), mp4(b"abc")])
    routes[EDGE] = lambda: next(parts)
    target = tmp_path / "video.mp4"
    share.download(share.resolve(SHORT), target)
    assert target.read_bytes() == b"abc"
    assert [url for url, _ in calls].count(PLAY) == 2


@pytest.mark.parametrize("host", ["a.ydycdn.cn:58001", "b.qtaeixd.com:18043"])
def test_trusted_media_edge_ports_only_on_matching_hosts(network, tmp_path, host):
    routes, _ = network
    url = "https://" + host + "/clip"
    routes[EDGE] = response(EDGE, 302, Location=url)
    routes[url] = response(url, 200, b"abc", **{"Content-Type": "video/mp4", "Content-Length": "3"})
    target = tmp_path / "video.mp4"
    share.download(share.resolve(SHORT), target)
    assert target.read_bytes() == b"abc"


def test_arbitrary_hosts_cannot_use_a_cdn_port(network, tmp_path):
    routes, _ = network
    routes[EDGE] = response(EDGE, 302, Location="https://www.douyin.com:58001/other")
    with pytest.raises(share.ShareError):
        share.download(share.resolve(SHORT), tmp_path / "video.mp4")


def test_legacy_downloader_never_logs_or_caches_the_account_cookie(monkeypatch, capsys):
    from app.downloaders import douyin_downloader

    monkeypatch.setattr(douyin_downloader.cfm, "get", lambda _: "session=dummy")
    downloader = douyin_downloader.DouyinDownloader()
    assert not downloader.headers_config.get("Cookie")
    assert "session=dummy" not in capsys.readouterr().out


def test_creator_card_is_accepted_on_archive_and_reuse(network, tmp_path, client):
    routes, _ = network
    # The share fixture advertises 2 seconds, but the MP4 ends with 3 more.
    routes[EDGE] = mp4(make_mp4(tmp_path / "with-outro.mp4", seconds=5).read_bytes())
    item = client.post("/api/library/items", json={"url": SHORT, "archive": True}).json()["data"]["item"]
    drain()
    detail = client.get(f"/api/library/items/{item['id']}").json()["data"]
    assert detail["archive_status"] == "ready"
    assert detail["duration_seconds"] == pytest.approx(5)
    # A worker restarted before the database update still sees the shorter duration.
    reused = archive_service.existing_archive(item["id"], 2)
    assert reused and reused["media"]["douyin_watermarked"] is True
    assert archive_service.existing_archive(item["id"], 8) is None


@pytest.mark.parametrize(("delta", "valid"), [
    (0, True), (2.5, True), (3.018011, True), (3.5, True),
    (-3.018011, False), (2.4, False), (3.6, False), (30, False),
])
def test_creator_card_tolerance_is_one_sided_and_bounded(monkeypatch, tmp_path, delta, valid):
    expected = 158.407
    monkeypatch.setattr(archive_service, "probe_media", lambda _: {"duration": expected + delta})
    decode = Mock(return_value=Mock(returncode=0))
    monkeypatch.setattr(archive_service.subprocess, "run", decode)
    path = tmp_path / "clip.mp4"
    if valid:
        archive_service.validate_media(path, expected, douyin_watermarked=True)
        decode.assert_called_once()
    else:
        with pytest.raises(archive_service.ArchiveError) as exc:
            archive_service.validate_media(path, expected, douyin_watermarked=True)
        assert exc.value.code == "media_duration_mismatch"
        decode.assert_not_called()


def test_other_downloads_do_not_inherit_the_creator_card_allowance(network, tmp_path):
    routes, _ = network
    ordinary = PLAY.replace("/playwm/", "/play/")
    routes[PAGE] = response(PAGE, 200, page().replace(PLAY.encode(), ordinary.encode()))
    routes[ordinary] = mp4(make_mp4(tmp_path / "long.mp4", seconds=5).read_bytes())
    path = archive_service.download_media("douyin", SHORT, tmp_path)
    assert not json.loads((tmp_path / "source.json").read_text()).get("douyin_watermarked")
    with pytest.raises(archive_service.ArchiveError) as exc:
        archive_service.validate_media(path, 2)
    assert exc.value.code == "media_duration_mismatch"


def test_creator_card_still_requires_decodable_tracks(tmp_path):
    path = make_mp4(tmp_path / "broken.mp4", seconds=5)
    with path.open("r+b") as handle:
        handle.truncate(path.stat().st_size // 2)
    assert archive_service.probe_media(path)["duration"] == pytest.approx(5)
    with pytest.raises(archive_service.ArchiveError) as exc:
        archive_service.validate_media(path, 2, douyin_watermarked=True)
    assert exc.value.code == "media_decode_failed"

"""Timestamps remain readable without redistributing a system font."""

from pathlib import Path

from PIL import Image
import pytest

from app.utils.video_reader import VideoReader


@pytest.mark.parametrize("font_case", ["default", "missing", "invalid"])
@pytest.mark.parametrize("size", [24, 48])
def test_timestamp_default_and_failed_custom_fonts_keep_requested_size(tmp_path, font_case, size):
    custom = None
    if font_case != "default":
        custom = tmp_path / "custom.ttf"
        if font_case == "invalid":
            custom.write_bytes(b"not a font")
    reader = VideoReader(
        video_path="unused.mp4", grid_size=(1, 1), unit_width=320, unit_height=180,
        frame_dir=str(tmp_path / "frames"), grid_dir=str(tmp_path / "grids"),
        font_path=str(custom) if custom else None, font_size=size,
    )
    font = reader._timestamp_font()
    assert font.size == size
    bbox = font.getbbox("01:23")
    assert bbox[2] > bbox[0] and bbox[3] > bbox[1]

    frame = tmp_path / "frame_01_23.jpg"
    Image.new("RGB", (320, 180), "black").save(frame)
    output = Path(reader.concat_images([str(frame)], "grid"))
    with Image.open(output) as rendered:
        assert rendered.size == (320, 180)
        assert rendered.getbbox() is not None, "the timestamp must actually draw onto the black frame"

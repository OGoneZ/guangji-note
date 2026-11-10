#!/usr/bin/env python3
"""Generate every published Guangji icon from branding/guangji-mark.svg.

Requirements: Python 3.10+, Pillow and librsvg's rsvg-convert.
All output paths are repository-relative. No network access is required.
"""
from __future__ import annotations

import argparse
import io
import shutil
import subprocess
import sys
from pathlib import Path

try:
    from PIL import Image
except ImportError:
    sys.exit("Install the asset dependency first: python3 -m pip install Pillow")

ROOT = Path(__file__).resolve().parents[1]
MASTER = ROOT / "branding/guangji-mark.svg"
SVG_COPIES = (
    "doc/icon.svg",
    "guangji_frontend/public/icon.svg",
    "guangji_frontend/src/assets/icon.svg",
    "guangji_extension/src/assets/logo.svg",
    "guangji_extension/extension/assets/icon.svg",
)
PNG_OUTPUTS = {
    **{f"guangji_frontend/public/favicon-{size}.png": size for size in (16, 32, 48)},
    "guangji_frontend/public/apple-touch-icon.png": 180,
    "guangji_frontend/src-tauri/icons/icon.png": 1024,
    **{f"guangji_extension/extension/assets/icon-{size}.png": size for size in (16, 32, 48, 128, 256, 512)},
}


def generate() -> dict[str, bytes]:
    renderer = shutil.which("rsvg-convert")
    if renderer is None:
        sys.exit("Install librsvg (rsvg-convert): brew install librsvg, or apt install librsvg2-bin")
    master = MASTER.read_bytes()
    outputs = {path: master for path in SVG_COPIES}
    # Alternate treatments retain the exact same hand-drawn paths.
    outputs["branding/guangji-mark-light.svg"] = master.replace(b'#25352E', b'#TEMP').replace(b'#F5F6F3', b'#25352E').replace(b'#TEMP', b'#F5F6F3')
    mono = master
    for color in (b'#25352E', b'#35745D', b'#DCE7DC'):
        mono = mono.replace(b'fill="' + color + b'"', b'fill="currentColor"')
    outputs["branding/guangji-mark-mono.svg"] = mono.replace(b'fill="#F5F6F3"', b'fill="white"')
    sizes = set(PNG_OUTPUTS.values()) | {16, 24, 32, 48, 64, 128, 256, 512, 1024}
    rendered = {
        size: subprocess.run(
            [renderer, "--width", str(size), "--height", str(size), str(MASTER)],
            check=True, capture_output=True,
        ).stdout
        for size in sorted(sizes)
    }
    outputs.update({path: rendered[size] for path, size in PNG_OUTPUTS.items()})
    images = {size: Image.open(io.BytesIO(data)).convert("RGBA") for size, data in rendered.items()}
    for path, sizes in (
        ("guangji_frontend/public/favicon.ico", (16, 32, 48)),
        ("guangji_frontend/src-tauri/icons/icon.ico", (16, 24, 32, 48, 64, 128, 256)),
    ):
        target = io.BytesIO()
        images[max(sizes)].save(target, format="ICO", sizes=[(size, size) for size in sizes],
                                append_images=[images[size] for size in sizes])
        outputs[path] = target.getvalue()
    target = io.BytesIO()
    images[1024].save(target, format="ICNS", append_images=[images[size] for size in (32, 64, 128, 256, 512)])
    outputs["guangji_frontend/src-tauri/icons/icon.icns"] = target.getvalue()
    return outputs


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Check generated files without changing them")
    args = parser.parse_args()
    outputs = generate()
    outdated = []
    for relative, data in outputs.items():
        path = ROOT / relative
        if args.check:
            if not path.exists() or path.read_bytes() != data:
                outdated.append(relative)
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
    if outdated:
        print("Brand assets need regeneration:\n" + "\n".join(outdated), file=sys.stderr)
        return 1
    print(f"{'Verified' if args.check else 'Generated'} {len(outputs)} brand assets from {MASTER.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

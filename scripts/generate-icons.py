#!/usr/bin/env python3
"""
Generuje kompletne, ostre ikony Androida (Adaptive Icon foreground z ciemnym tłem
gradientowym, legacy squircle z prawdziwą alfą, legacy round oraz splash logo)
dla klienckiej aplikacji AKB na podstawie web/favicon.svg.
"""
import re
import subprocess
import tempfile
from pathlib import Path
from PIL import Image, ImageDraw

REPO_ROOT = Path(__file__).resolve().parent.parent
WEB_DIR = REPO_ROOT / "web"
ANDROID_MAIN_RES = REPO_ROOT / "android" / "app" / "src" / "main" / "res"

LEGACY_SIZES = {
    "mipmap-mdpi": 48,
    "mipmap-hdpi": 72,
    "mipmap-xhdpi": 96,
    "mipmap-xxhdpi": 144,
    "mipmap-xxxhdpi": 192,
}

FOREGROUND_SIZES = {
    "mipmap-mdpi": 108,
    "mipmap-hdpi": 162,
    "mipmap-xhdpi": 216,
    "mipmap-xxhdpi": 324,
    "mipmap-xxxhdpi": 432,
}


def render_svg_to_png(svg_text: str, size: int, tmp_dir: Path, name: str) -> Image.Image:
    svg_path = tmp_dir / f"{name}.svg"
    svg_path.write_text(svg_text, encoding="utf-8")
    subprocess.run(
        ["qlmanage", "-t", "-s", str(size), "-o", str(tmp_dir), str(svg_path)],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    png_path = tmp_dir / f"{name}.svg.png"
    img = Image.open(png_path).convert("RGBA")
    if img.size != (size, size):
        img = img.resize((size, size), Image.Resampling.LANCZOS)
    return img


def make_adaptive_foreground_svg(svg_text: str) -> str:
    """
    Pełne ciemnogranatowe tło gradientowe od krawędzi do krawędzi na płótnie 108dp
    (zero białych rogów z qlmanage) + grafika wycentrowana w strefie bezpiecznej Adaptive Icon.
    """
    cleaned = re.sub(r'<rect\s+x="1"\s+y="1"\s+width="62"\s+height="62"[^>]*/>\s*', "", svg_text)
    cleaned = re.sub(
        r'<rect\s+x="0"\s+y="0"\s+width="64"\s+height="64"\s+rx="16"\s+ry="16"',
        '<rect x="-16" y="-16" width="96" height="96" rx="0" ry="0"',
        cleaned,
        count=1,
    )
    cleaned = re.sub(
        r'viewBox="0 0 64 64"(\s+width="64"\s+height="64")?',
        'viewBox="-16 -16 96 96" width="1024" height="1024"',
        cleaned,
        count=1,
    )
    return cleaned


def make_fullbleed_svg(svg_text: str, keep_border: bool = False) -> str:
    """Wersja pełnoklatkowa (rx=0) do czystego wycięcia koła lub zaokrąglonego kwadratu z alfą."""
    cleaned = re.sub(r'rx="16"\s+ry="16"', 'rx="0" ry="0"', svg_text)
    if not keep_border:
        cleaned = re.sub(r'<rect\s+x="1"\s+y="1"\s+width="62"\s+height="62"[^>]*/>\s*', "", cleaned)
    cleaned = re.sub(
        r'viewBox="0 0 64 64"(\s+width="64"\s+height="64")?',
        'viewBox="0 0 64 64" width="1024" height="1024"',
        cleaned,
        count=1,
    )
    return cleaned


def apply_circle_mask(img: Image.Image) -> Image.Image:
    size = img.size[0]
    mask = Image.new("L", (size * 4, size * 4), 0)
    draw = ImageDraw.Draw(mask)
    draw.ellipse((0, 0, size * 4 - 1, size * 4 - 1), fill=255)
    mask = mask.resize((size, size), Image.Resampling.LANCZOS)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(img, (0, 0), mask)
    return out


def apply_squircle_mask(img: Image.Image) -> Image.Image:
    """Prawdziwa przezroczysta maska zaokrąglonego kwadratu (rx=16/64 = 25%)."""
    size = img.size[0]
    ss = size * 4
    radius = int(round(ss * 0.25))
    mask = Image.new("L", (ss, ss), 0)
    draw = ImageDraw.Draw(mask)
    draw.rounded_rectangle((0, 0, ss - 1, ss - 1), radius=radius, fill=255)
    mask = mask.resize((size, size), Image.Resampling.LANCZOS)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(img, (0, 0), mask)
    return out


def generate_icons(svg_path: Path, res_dir: Path) -> None:
    svg_text = svg_path.read_text(encoding="utf-8")
    with tempfile.TemporaryDirectory() as td:
        tmp = Path(td)
        fullbleed_master = render_svg_to_png(make_fullbleed_svg(svg_text, keep_border=False), 1024, tmp, "akb_fb")
        squircle_master = apply_squircle_mask(fullbleed_master)
        round_master = apply_circle_mask(fullbleed_master)
        fg_master = render_svg_to_png(make_adaptive_foreground_svg(svg_text), 1024, tmp, "akb_fg")

        for folder, px in LEGACY_SIZES.items():
            out_dir = res_dir / folder
            out_dir.mkdir(parents=True, exist_ok=True)
            squircle_master.resize((px, px), Image.Resampling.LANCZOS).save(out_dir / "ic_launcher.png", "PNG", optimize=True)
            round_master.resize((px, px), Image.Resampling.LANCZOS).save(out_dir / "ic_launcher_round.png", "PNG", optimize=True)

        for folder, px in FOREGROUND_SIZES.items():
            out_dir = res_dir / folder
            out_dir.mkdir(parents=True, exist_ok=True)
            fg_master.resize((px, px), Image.Resampling.LANCZOS).save(out_dir / "ic_launcher_foreground.png", "PNG", optimize=True)

        splash_dir = res_dir / "drawable-nodpi"
        splash_dir.mkdir(parents=True, exist_ok=True)
        squircle_master.resize((512, 512), Image.Resampling.LANCZOS).save(splash_dir / "akb_splash_logo.png", "PNG", optimize=True)

    print(f"[icons] Wygenerowano ikony AKB -> {res_dir}")


if __name__ == "__main__":
    generate_icons(WEB_DIR / "favicon.svg", ANDROID_MAIN_RES)

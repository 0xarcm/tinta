#!/usr/bin/env python3
"""Generate crisp PNG application icons, tray icons, and Windows .ico for Tinta."""
import shutil
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "src" / "assets"
ASSETS.mkdir(parents=True, exist_ok=True)

TRAY_SVGS = {
    "tray-idle.svg": """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64">
  <circle cx="32" cy="32" r="28" fill="#000000" stroke="#3A3A3A" stroke-width="2.5"/>
  <path d="M32 13 L45 34 C43 40 40 44 38.5 46.5 L25.5 46.5 C24 44 21 40 19 34 Z" fill="#FFFFFF"/>
  <rect x="25" y="49" width="14" height="4.5" rx="2.25" fill="#FFFFFF"/>
  <line x1="32" y1="13" x2="32" y2="31" stroke="#000000" stroke-width="2.5" stroke-linecap="round"/>
  <circle cx="32" cy="33" r="3.4" fill="#000000"/>
</svg>""",
    "tray-rec.svg": """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64">
  <circle cx="32" cy="32" r="29" fill="#C93B00"/>
  <path d="M32 13 L45 34 C43 40 40 44 38.5 46.5 L25.5 46.5 C24 44 21 40 19 34 Z" fill="#FFFFFF"/>
  <rect x="25" y="49" width="14" height="4.5" rx="2.25" fill="#FFFFFF"/>
  <line x1="32" y1="13" x2="32" y2="31" stroke="#C93B00" stroke-width="2.5" stroke-linecap="round"/>
  <circle cx="32" cy="33" r="3.4" fill="#C93B00"/>
</svg>""",
    "tray-busy.svg": """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64">
  <circle cx="32" cy="32" r="28" fill="#000000" stroke="#3A3A3A" stroke-width="2.5"/>
  <circle cx="21" cy="32" r="4.2" fill="#FFFFFF"/>
  <circle cx="32" cy="32" r="4.2" fill="#FFFFFF"/>
  <circle cx="43" cy="32" r="4.2" fill="#FFFFFF"/>
</svg>""",
}


def render_with_rsvg(src: Path, dst: Path, size: int):
    subprocess.run(
        ["rsvg-convert", "-w", str(size), "-h", str(size), str(src), "-o", str(dst)],
        check=True,
    )


def _draw_nib(draw, s, color_bg, color_fg, cx, cy, scale):
    def pt(x, y):
        return (cx + (x - 256) * scale, cy + (y - 256) * scale)

    poly = [
        pt(256, 100),
        pt(356, 270),
        pt(338, 320),
        pt(318, 355),
        pt(308, 372),
        pt(204, 372),
        pt(194, 355),
        pt(174, 320),
        pt(156, 270),
    ]
    draw.polygon(poly, fill=color_fg)
    b0, b1 = pt(200, 388), pt(312, 420)
    draw.rounded_rectangle([b0[0], b0[1], b1[0], b1[1]], radius=16 * scale, fill=color_fg)
    l0, l1 = pt(256, 100), pt(256, 252)
    draw.line([l0, l1], fill=color_bg, width=max(1, round(18 * scale)))
    r = 24 * scale
    hc = pt(256, 264)
    draw.ellipse([hc[0] - r, hc[1] - r, hc[0] + r, hc[1] + r], fill=color_bg)


def render_with_pillow():
    from PIL import Image, ImageDraw

    ss = 4
    base_size = 512 * ss
    img = Image.new("RGBA", (base_size, base_size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    pad = 24 * ss
    d.rounded_rectangle(
        [pad, pad, base_size - pad, base_size - pad],
        radius=112 * ss,
        fill=(0, 0, 0, 255),
        outline=(38, 38, 38, 255),
        width=4 * ss,
    )
    _draw_nib(d, base_size, (0, 0, 0, 255), (255, 255, 255, 255), base_size / 2, base_size / 2, ss)

    for sz in (512, 256, 128, 64):
        img.resize((sz, sz), Image.LANCZOS).save(ASSETS / f"icon-{sz}.png", "PNG")

    def make_tray(name, bg, kind):
        ts = 64 * ss
        ti = Image.new("RGBA", (ts, ts), (0, 0, 0, 0))
        td = ImageDraw.Draw(ti)
        margin = 4 * ss
        td.ellipse([margin, margin, ts - margin, ts - margin], fill=bg)
        if kind != "rec":
            td.ellipse([margin, margin, ts - margin, ts - margin], outline=(58, 58, 58, 255), width=round(2.5 * ss))
        if kind == "busy":
            r = 4.2 * ss
            for cx in (21 * ss, 32 * ss, 43 * ss):
                td.ellipse([cx - r, 32 * ss - r, cx + r, 32 * ss + r], fill=(255, 255, 255, 255))
        else:
            _draw_nib(td, ts, bg, (255, 255, 255, 255), ts / 2, ts / 2 + 1 * ss, 0.125 * ss)
        ti.resize((64, 64), Image.LANCZOS).save(ASSETS / f"{name}.png", "PNG")

    make_tray("tray-idle", (0, 0, 0, 255), "idle")
    make_tray("tray-rec", (201, 59, 0, 255), "rec")
    make_tray("tray-busy", (0, 0, 0, 255), "busy")


def main():
    has_rsvg = shutil.which("rsvg-convert") is not None
    if has_rsvg:
        icon_svg = ASSETS / "icon.svg"
        for sz in (512, 256, 128, 64):
            render_with_rsvg(icon_svg, ASSETS / f"icon-{sz}.png", sz)
        for name, svg in TRAY_SVGS.items():
            tmp = ASSETS / name
            tmp.write_text(svg, encoding="utf-8")
            render_with_rsvg(tmp, ASSETS / name.replace(".svg", ".png"), 64)
            tmp.unlink()
    else:
        render_with_pillow()

    try:
        from PIL import Image
        base = Image.open(ASSETS / "icon-256.png").convert("RGBA")
        base.save(
            ASSETS / "icon.ico",
            format="ICO",
            sizes=[(256, 256), (128, 128), (64, 64), (48, 48), (32, 32), (16, 16)],
        )
        print("Generated icon.ico for Windows")
    except Exception as e:
        print("Skipping icon.ico:", e)
    print("Generated icons in", ASSETS, "(backend:", "rsvg-convert" if has_rsvg else "Pillow", ")")


if __name__ == "__main__":
    main()

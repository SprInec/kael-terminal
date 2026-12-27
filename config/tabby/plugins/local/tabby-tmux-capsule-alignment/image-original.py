"""Find a unique visual match in recent local Codex image references."""

from contextlib import closing
import json
import filecmp
import os
from pathlib import Path
import re
import sqlite3
import sys
from urllib.parse import unquote
from PIL import Image, ImageChops, ImageOps, ImageStat

RESAMPLE = getattr(Image, "Resampling", Image)
HOME = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex")
EXT = {".png", ".jpeg", ".jpg", ".webp", ".gif", ".bmp", ".tiff", ".tif", ".avif", ".ico"}
MARKDOWN = re.compile(r"!\[[^\]]*\]\(<?(.+?\.(?:png|jpe?g|gif|bmp|webp|tiff?|avif|ico))>?\s*\)", re.I)


def database(prefix):
    files = [p for p in HOME.glob(prefix + "*.sqlite") if p.stem[len(prefix) :].isdigit()]
    path = max(files, key=lambda p: int(p.stem[len(prefix) :]))
    return closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=0.15))


def references():
    with database("state_") as state, database("thread_history_") as db:
        for uid, cwd in state.execute("""select id,cwd from threads where archived=0
            and source in ('cli','vscode') order by updated_at desc limit 12"""):
            for kind, raw in db.execute(
                """select item_type,case when item_type='imageGeneration'
                then json_extract(item_json,'$.savedPath') else item_json end
                from thread_items where thread_id=? and item_type in
                ('userMessage','agentMessage','imageView','imageGeneration')
                order by rollout_ordinal desc limit 160""",
                (uid,),
            ):
                if kind == "imageGeneration":
                    if raw:
                        yield cwd, raw
                    continue
                if len(raw) > 2000000:
                    continue
                item = json.loads(raw)
                if kind == "imageView":
                    yield cwd, item.get("path")
                for part in item.get("content", []):
                    if part.get("type") == "localImage":
                        yield cwd, part.get("path")
                for path in MARKDOWN.findall(item.get("text") or ""):
                    yield cwd, unquote(path.removeprefix("file://"))


def candidates():
    seen = set()
    for cwd, name in references():
        if not name or "://" in name or any(ord(c) < 32 for c in name):
            continue
        try:
            path = Path(cwd) / Path(name).expanduser()
            if path.suffix.lower() not in EXT or not path.is_absolute() or not path.is_file():
                continue
            st = path.stat()
            key = (st.st_dev, st.st_ino)
            if key in seen or st.st_size > 80000000:
                continue
            seen.add(key)
            yield path
            if len(seen) >= 48:
                break
        except (OSError, RuntimeError, ValueError):
            continue


def sample(img):
    img = img.convert("RGBA")
    img.thumbnail((80, 80), RESAMPLE.LANCZOS)
    return img.resize((48, 48), RESAMPLE.BILINEAR)


def find(preview, paths):
    with Image.open(preview) as image:
        if image.width * image.height > 16000000:
            return
        w, h = image.size
        target = sample(image)
    scores = []
    for path in paths:
        try:
            with Image.open(path) as im:
                if im.width * im.height > 45000000:
                    continue
                iw, ih = im.size
                if im.getexif().get(274) in (5, 6, 7, 8):
                    iw, ih = ih, iw
                if abs(iw * h - ih * w) > max(0.035 * iw * h, 6 * iw + 2 * ih):
                    continue
                im.draft("RGB", (256, 256))
                src = sample(ImageOps.exif_transpose(im))
            for bg in (22, 255):
                base = Image.new("RGB", target.size, (bg,) * 3)

                def flat(pic):
                    return Image.composite(pic.convert("RGB"), base, pic.getchannel("A"))

                a, b = flat(target), flat(src)
                diff = ImageStat.Stat(ImageChops.difference(a, b))
                contrast = sum(ImageStat.Stat(a).stddev) / 3
                error = sum(diff.rms) / 3
                if error < min(19, max(2, contrast * 0.42)) and sum(diff.mean) / 3 < 11:
                    scores.append((error, path))
                    break
        except (OSError, ValueError, SyntaxError, Image.DecompressionBombError):
            continue
    scores.sort(key=lambda pair: pair[0])
    if scores and all(
        error > scores[0][0] * 1.6 + 2 or filecmp.cmp(scores[0][1], other, shallow=False)
        for error, other in scores[1:]
    ):
        return scores[0][1]


if __name__ == "__main__":
    result = find(sys.argv[1], candidates())
    if result:
        sys.stdout.write(str(result))

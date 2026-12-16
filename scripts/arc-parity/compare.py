"""Compare two 2x captures after colour conversion, without scaling or masking."""
import argparse
import io
import json
from pathlib import Path
from PIL import Image, ImageChops, ImageCms, ImageStat


def crop(path, origin, width, height):
    with Image.open(path) as src:
        x, y = origin
        if x < 0 or y < 0 or x + width > src.width or y + height > src.height:
            raise ValueError(f"{path}: requested region exceeds {src.size}")
        region = src.crop((x, y, x + width, y + height)).convert("RGB")
        profile = src.info.get("icc_profile")
        if profile:
            return ImageCms.profileToProfile(
                region, ImageCms.ImageCmsProfile(io.BytesIO(profile)),
                ImageCms.createProfile("sRGB"), outputMode="RGB",
            )
        return region


def compare(reference, actual, output):
    if reference.size != actual.size:
        raise ValueError("Both crops must have the same size")
    diff = ImageChops.difference(reference, actual)
    r, g, b = diff.split()
    counts = ImageChops.lighter(r, ImageChops.lighter(g, b)).histogram()
    total = sum(counts)
    report = {
        "width": reference.width, "height": reference.height,
        "pixels": total, "exact": counts[0], "within8": sum(counts[:9]),
        "meanAbsoluteChannelError": sum(ImageStat.Stat(diff).mean) / 3,
    }
    output.parent.mkdir(parents=True, exist_ok=True)
    diff.point(lambda v: min(255, v * 4)).save(str(output) + "-diff.png")
    pair = Image.new("RGB", (reference.width * 2, reference.height))
    pair.paste(reference)
    pair.paste(actual, (reference.width, 0))
    pair.save(str(output) + "-pair.png")
    output.with_suffix(".json").write_text(json.dumps(report, indent=2) + "\n")
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("reference", type=Path)
    parser.add_argument("actual", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--size", type=int, nargs=2, required=True, metavar=("WIDTH", "HEIGHT"))
    parser.add_argument("--ref", type=int, nargs=2, default=(0, 0), metavar=("X", "Y"))
    parser.add_argument("--at", type=int, nargs=2, default=(0, 0), metavar=("X", "Y"))
    parser.add_argument("--max-mae", type=float)
    args = parser.parse_args()
    if min(args.size) < 1:
        parser.error("Both dimensions must be positive")
    result = compare(crop(args.reference, args.ref, *args.size),
                     crop(args.actual, args.at, *args.size), args.output)
    print(json.dumps(result))
    if args.max_mae is not None and result["meanAbsoluteChannelError"] > args.max_mae:
        raise SystemExit(1)

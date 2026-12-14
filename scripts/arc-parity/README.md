# Arc visual checks

From the repository root, run `bun scripts/arc-parity/harness.ts`. Set `CHROME` to
a Chromium executable if the macOS Playwright headless shell or Chrome is absent.
Use `--no-build` only with a current UI build. The harness runs Bark’s built UI with
a synthetic preload, a temporary profile and no live tabs. Results go to `out/`.
Set `ARC_PARITY_ICONS` to a local folder with eight PNGs named 1.png through 8.png
to replace the dark fixture’s letter fallbacks. Keep local inputs in `references/`.

The spec checks layout in CSS pixels. Entry checks seek the rendered animation
at 0, 25, 50, 75 and 100 percent and save a midpoint and a settled image.
The durations are Bark targets. Measuring Arc’s timings requires separate frame
samples. A pass cannot establish native motion or image fidelity.

## Compare actual pixels

Use Python with Pillow. Supply the reference images locally. The examples below
use the original 2× captures and include all pixels in each crop. For a different
capture, align by the address field or palette border and adjust the origins.
The tool converts tagged captures to sRGB and assumes sRGB for untagged ones.
The output includes counts of exact matches and pixels within 8 on every channel,
mean absolute RGB channel error (0–255), a pair and a 4× difference image.
Use `--max-mae` to enforce a limit on a fixed scene. Changes in titles, icons,
selection, text caret and annotations also count.

```sh
cd scripts/arc-parity
python3 compare.py references/arc-sidebar-dark.png out/01-sidebar-hover.png out/sidebar \
  --ref 0 29 --at 0 92 --size 504 650
python3 compare.py references/arc-palette-site-search.png out/03-palette-site-search.png out/search \
  --ref 75 152 --at 50 48 --size 1530 355
```

For the close control, align the centres of the two hovered rows at y=163
and y=634. Check the entire button separately from the row to catch changes
in corner shape, bar thickness and colour at the crossing.

```sh
python3 compare.py references/arc-close.png out/01-close-hover.png out/close \
  --ref 0 0 --at 0 471 --size 504 209
python3 compare.py references/arc-close.png out/01-close-hover.png out/cross \
  --ref 428 139 --at 428 610 --size 48 48 --max-mae 1
```

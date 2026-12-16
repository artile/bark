# Compare the Rune sidebar and command bar with Arc

From the repository root, run `bun run build` then `bun scripts/arc-parity/harness.ts`.
The harness runs the ArcParity Vitest fixture against the built Rune renderer in
its offscreen mode. It uses synthetic tabs, no profile directory and no live pages.
The regular test run checks the projected layout and input identity without a GPU.

The harness writes eight 2× PNGs and their scene trees to `scripts/arc-parity/out`.
It captures light and dark sidebars at rest and after hovering a Today row,
plus the new-tab and current-tab palettes before and after editing. The window
is 1440 × 900 points with a 252-point sidebar. Keep personal samples in
`references/`. Both directories are ignored.

To compare a matching pair of captures, install Pillow and run from this directory:

```sh
python3 compare.py references/arc-sidebar-dark.png out/hover-Dark.png out/sidebar \
  --ref 0 29 --at 0 92 --size 504 650
```

Choose the origins in physical pixels so the same control lines up in both
images. The tool converts tagged images to sRGB, assumes untagged ones are sRGB,
and writes a pair, a 4× amplified difference image and JSON counts. For a fixed
fixture, use `--max-mae 1` to fail when the mean absolute channel error exceeds 1.
Different icons, text, backgrounds and pointer states count toward the error.
These snapshots do not measure display timing or the macOS window compositor.

# Brand

The mark is the runner alone, in pixels, taken from the project's wordmark.

| File | What it is | Where it is used |
|---|---|---|
| [`running-man-icon.svg`](./running-man-icon.svg) | the runner on a rounded midnight-navy tile | an app grid or launcher tile |
| [`running-man-icon-512.png`](./running-man-icon-512.png) | the same, 512 px | where a tile needs a PNG |
| [`running-man-mark.svg`](./running-man-mark.svg) | the runner alone, no tile | on a background of your own |
| `frontend/public/favicon.svg`, `favicon-32.png` | the tile, the runner slightly larger | the browser tab |
| `frontend/public/apple-touch-icon.png`, `icon-192.png`, `icon-512.png` | the tile at 180, 192 and 512 px | a phone's home screen; `/icon-512.png` on a running server |

## Colours

| Name | Value | Use |
|---|---|---|
| Electric cyan | `#35D9F4` | the mark |
| Midnight navy | `#101A30` | the tile behind it, dark backgrounds |
| Ice white | `#F2F6FC` | light backgrounds |
| Arcade pink | `#FF5277` | an occasional accent; never in the mark |

The mark is one colour. The runner's outline is not on an even grid (the
wordmark's is not either), so the SVGs are the source: scale them, do not redraw.

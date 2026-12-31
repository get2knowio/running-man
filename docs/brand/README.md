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

| Name | Value | In the app |
|---|---|---|
| Electric cyan | `#35D9F4` | the mark and the name; **at work**: a busy runner, the busy part of a meter and of the graph; links and the focus ring on navy |
| Midnight navy | `#101A30` | the page of the dark theme, the header in both, the tile behind the mark; text in the light theme |
| Ice white | `#F2F6FC` | text in the dark theme; the page of the light theme |
| Arcade pink | `#FF5277` | the brand only: the line under the open page in the header. Never a state, never in the mark |
| Electric violet | `#8474E8` | **coming or waiting**: a starting runner, a waiting job |
| Phosphor green | `#61DAA0` | **ready**: an idle runner, an account being served |
| Steel blue | `#65789A` | **not here**: offline, out of contact, finished, paused; outlines of fields |

The mark is one colour. The runner's outline is not on an even grid (the
wordmark's is not either), so the SVGs are the source: scale them, do not redraw.
The wordmark's letters are a face of their own that the app does not ship: the
header sets the name in the interface's font, heavy, upper case and leaning.

## In the dashboard

Every colour is a token in `frontend/src/index.css`; a component names a token,
never a value.

- **Two themes.** Dark is the designed one and the default; the button in the
  header changes to light and the choice is kept in the browser. The system's
  setting is not followed. The header is navy in both.
- **A state is never colour alone.** Each has its word, and a busy runner's chip
  is filled where an idle one's is tinted. Cyan and green are close for a reader
  who does not tell blue from yellow; the word and the fill tell them apart.
- **Amber is a warning and red a failure.** Neither is a brand colour. The red
  (`#FF7A61` on dark, hue 9°) stands 22° from the pink (347°) and the amber
  (`#F6B94A`, 39°) 30° further; pink is never text, a chip or a dot.
- **Cyan is text only on navy.** On white it is 1.7 to 1. On a light surface a
  raw brand colour is a fill with navy text on it (the busy chip), and text
  takes the darkened variant below.

Derived values:

| Token | Dark | Light |
|---|---|---|
| page / card / table head, hover / pop-up | `#101A30` / `#1A2440` / `#212C4C` / `#283459` | `#F2F6FC` / `#FFFFFF` / `#F2F6FC` / `#FFFFFF` |
| text / secondary / muted | `#F2F6FC` / `#C8D2E4` / `#A0B0CC` | `#101A30` / `#34425F` / `#51617F` |
| hairlines / outline of a field | `#313E62`, `#283354` / `#65789A` | `#D5DDEA`, `#E6ECF4` / `#7A8BA8` |
| busy / ready / waiting, as text | `#35D9F4` / `#61DAA0` / `#A69AF2` | `#0A6F84` / `#17704A` / `#5746C7` |
| busy / ready / starting, as a fill | `#35D9F4` / `#61DAA0` / `#8474E8` | `#1296B0` / `#27925F` / `#8474E8` |
| warning / failure, as text | `#F6B94A` / `#FF7A61` | `#7A4D00` / `#A3261D` |

Measured contrast (WCAG 2; text needs 4.5 to 1, an outline or a filled mark 3
to 1). `tests/brand.test.ts` computes the same from the tokens and fails when
one falls short.

| Pair | Dark | Light | Least |
|---|---|---|---|
| text on the page | 15.97 (#F2F6FC on #101A30) | 15.97 (#101A30 on #F2F6FC) | 4.5 |
| text on a card | 14.13 (#F2F6FC on #1A2440) | 17.32 (#101A30 on #FFFFFF) | 4.5 |
| text in a pop-up | 11.22 (#F2F6FC on #283459) | 17.32 (#101A30 on #FFFFFF) | 4.5 |
| secondary text on a card | 10.07 (#C8D2E4 on #1A2440) | 10.05 (#34425F on #FFFFFF) | 4.5 |
| secondary text on a table head / hover | 9.02 (#C8D2E4 on #212C4C) | 9.26 (#34425F on #F2F6FC) | 4.5 |
| muted text on the page | 7.90 (#A0B0CC on #101A30) | 5.75 (#51617F on #F2F6FC) | 4.5 |
| muted text on a card | 6.99 (#A0B0CC on #1A2440) | 6.24 (#51617F on #FFFFFF) | 4.5 |
| muted text on a table head | 6.26 (#A0B0CC on #212C4C) | 5.75 (#51617F on #F2F6FC) | 4.5 |
| muted text in a pop-up | 5.55 (#A0B0CC on #283459) | 6.24 (#51617F on #FFFFFF) | 4.5 |
| link on the page | 10.21 (#35D9F4 on #101A30) | 5.35 (#0A6F84 on #F2F6FC) | 4.5 |
| link / focus ring on a card | 9.04 (#35D9F4 on #1A2440) | 5.80 (#0A6F84 on #FFFFFF) | 4.5 |
| link on a hovered row | 8.10 (#35D9F4 on #212C4C) | 5.35 (#0A6F84 on #F2F6FC) | 4.5 |
| primary button | 10.21 (#101A30 on #35D9F4) | 17.32 (#FFFFFF on #101A30) | 4.5 |
| primary button, hovered | 11.97 (#101A30 on #7BE6F8) | 11.21 (#FFFFFF on #2A3A60) | 4.5 |
| busy count, 'updating' | 9.04 (#35D9F4 on #1A2440) | 5.80 (#0A6F84 on #FFFFFF) | 4.5 |
| info chip | 6.29 (#35D9F4 on #1E415D) | 5.11 (#0A6F84 on #E1F4F8) | 4.5 |
| info message | 9.07 (#CFF3FB on #1E415D) | 6.39 (#0A5F72 on #E1F4F8) | 4.5 |
| idle count | 8.79 (#61DAA0 on #1A2440) | 6.08 (#17704A on #FFFFFF) | 4.5 |
| idle / serving chip, success message | 6.18 (#61DAA0 on #25414F) | 5.26 (#17704A on #E0F3E9) | 4.5 |
| waiting count | 6.22 (#A69AF2 on #1A2440) | 6.76 (#5746C7 on #FFFFFF) | 4.5 |
| starting / waiting chip | 5.04 (#A69AF2 on #2B315B) | 5.71 (#5746C7 on #ECEAFB) | 4.5 |
| offline / finished chip | 5.45 (#A0B0CC on #2B3654) | 5.21 (#51617F on #E6EBF3) | 4.5 |
| warning text | 8.73 (#F6B94A on #1A2440) | 7.27 (#7A4D00 on #FFFFFF) | 4.5 |
| warning chip | 6.22 (#F6B94A on #3D3C42) | 6.48 (#7A4D00 on #FFF1CF) | 4.5 |
| warning message | 6.22 (#F6B94A on #3D3C42) | 11.16 (#3A2A00 on #FDE68A) | 4.5 |
| failure text | 5.99 (#FF7A61 on #1A2440) | 7.36 (#A3261D on #FFFFFF) | 4.5 |
| failed chip, error message | 4.68 (#FF7A61 on #3F3245) | 6.28 (#A3261D on #FBE9E7) | 4.5 |
| 'needs a look' strip, signed-out notice, Drain | 10.04 (#2B1E00 on #F6C453) | 11.16 (#3A2A00 on #FDE68A) | 4.5 |
| busy chip (navy on cyan) | 10.21 (#101A30 on #35D9F4) | 10.21 (#101A30 on #35D9F4) | 4.5 |
| command block | 14.82 (#DCE5F3 on #0A1122) | 14.86 (#E8EEF8 on #101A30) | 4.5 |
| header: open page, hover | 15.97 (#F2F6FC on #101A30) | 15.97 (#F2F6FC on #101A30) | 4.5 |
| header: other pages, sign out | 7.90 (#A0B0CC on #101A30) | 7.90 (#A0B0CC on #101A30) | 4.5 |
| header: the mark and the name | 10.21 (#35D9F4 on #101A30) | 10.21 (#35D9F4 on #101A30) | 4.5 |
| header: line under the open page | 5.55 (#FF5277 on #101A30) | 5.55 (#FF5277 on #101A30) | 3 |
| field and button outline | 3.43 (#65789A on #1A2440) | 3.45 (#7A8BA8 on #FFFFFF) | 3 |
| busy fill (meter, graph) | 9.04 (#35D9F4 on #1A2440) | 3.49 (#1296B0 on #FFFFFF) | 3 |
| idle fill (meter) | 8.79 (#61DAA0 on #1A2440) | 3.92 (#27925F on #FFFFFF) | 3 |
| starting fill | 4.12 (#8474E8 on #1A2440) | 3.72 (#8474E8 on #FFFFFF) | 3 |
| out-of-contact ring, wanted slot | 3.43 (#65789A on #1A2440) | 4.46 (#65789A on #FFFFFF) | 3 |
| graph line, host 1 | 5.61 (#9D90F0 on #1A2440) | 5.97 (#5F4FD0 on #FFFFFF) | 3 |
| graph line, host 2 | 8.79 (#61DAA0 on #1A2440) | 4.33 (#1F8A5B on #FFFFFF) | 3 |
| graph line, host 3 | 14.13 (#F2F6FC on #1A2440) | 17.32 (#101A30 on #FFFFFF) | 3 |

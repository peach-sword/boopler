# The Boopler's rooms

Eight rooms in which everything is white or grey, so the only color comes from his ring. A child recognizes each one by the things in it. The
software in [`boopler/`](../../boopler/README.md) hangs every Boopler into one of them, and the phone's app can take the same pictures.

![All eight rooms by day and in the evening. His ring has another color in each one, and its light falls on the wall and on the things around him](overview.webp)

| Path         | What it is                                                                                                 |
| ------------ | ---------------------------------------------------------------------------------------------------------- |
| `pictures/`  | What the apps load, as AVIF: 2400 × 1600 pixels, and 360 × 240 (`-small`) for tiles. All 48 take up 2.3 MB |
| `rooms.ts`   | The shape of the pictures, and where he hangs in them                                                      |
| `originals/` | The same pictures without any loss, in Git LFS. No app loads them                                          |
| `pack.sh`    | Makes `pictures/` from `originals/`                                                                        |

## Each room has three pictures

- **`kitchen-day`** is for light mode, and **`kitchen-evening`** for dark mode. Every thing is in the same place in both.
- **`kitchen-his-light`** is the light of his ring alone. It's black, and how much one can see of it says how much of his light falls there. So
  it's a mask that an app fills with whatever color people have picked.

## How to show one

1. The picture of the day or of the evening, with him in front of its `spot` (see `rooms.ts`). He looks right if he's a bit less than a fifth as
   wide as the picture.
2. His light exactly on top of it, in the color of his ring. By day it's multiplied, in a lighter tone of the color, because a white wall can't
   get any brighter. In the evening it's added.
3. It's as bright as his ring: a bit more than half while nobody talks to him, all of it while he listens.

The software does this in [`looks.ts`](../../boopler/app/actions/public/looks.ts) (`scenery` and `hisLight`).

## Change a picture, or add a room

Put the new PNG into `originals/` and run `./pack.sh kitchen`. The pictures come from an image model, and [PROMPTS.md](PROMPTS.md) has everything
that it was told. A new room also needs its name in `boopler/app/state.ts` (`rooms`) and in the two languages in `boopler/app/locales/`.

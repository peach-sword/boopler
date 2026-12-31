/** What all pictures in `pictures/` have in common. */
export const roomPictures = {
  /** Their width, compared with their height. */
  ratio: 1.5,
  /**
   * Where the Boopler hangs, from the left and from the top, each from 0 to 1. The wall is empty there, and in the pictures of his light,
   * that's where it comes from.
   */
  spot: { x: 0.5, y: 0.41 },
} as const;

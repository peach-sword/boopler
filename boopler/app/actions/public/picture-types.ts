import type { Room, Spot } from "../../state.ts";

/** A picture for light and one for dark. */
export interface Picture {
  day: string;
  night: string;
}

/** One of our rooms, in one size. */
export interface RoomPicture extends Picture {
  /** How much of his light falls where. It has no color, because everybody picks their own. */
  hisLight: string;
}

/** The addresses of all pictures. Only the program knows them, because each one has its content in it. */
export interface Pictures {
  /** Our rooms, and the same ones for the tiles. All of them have the same shape, and his light comes from the same spot. */
  rooms: Record<"large" | "small", Record<Room, RoomPicture>> & { ratio: number; spot: Spot };
  /** He himself, the light of his ring, and a grain for both. */
  him: { body: Picture; glow: Picture; grain: string };
  /** Google's sign, for its button. */
  google: string;
}

import { roomPictures } from "../../shared/rooms/rooms.ts";
import type { Picture, Pictures, RoomPicture } from "./actions/public/picture-types.ts";
import { assets } from "./assets.ts";
import { rooms, type Room } from "./state.ts";

const address = (name: string) => assets.getHref(`app/actions/public/${name}.avif`);

async function picture(day: string, night: string): Promise<Picture> {
  let [light, dark] = await Promise.all([address(day), address(night)]);
  return { day: light, night: dark };
}

/** The phone's app shows the same rooms, so their pictures are in a folder that both can reach. */
const inRoom = (name: string) => assets.getHref(`../shared/rooms/pictures/${name}.avif`);

async function roomsIn(size: "" | "-small") {
  let all = await Promise.all(
    rooms.map(async (room): Promise<[Room, RoomPicture]> => {
      let [day, night, hisLight] = await Promise.all([
        inRoom(`${room}-day${size}`),
        inRoom(`${room}-evening${size}`),
        inRoom(`${room}-his-light${size}`),
      ]);
      return [room, { day, night, hisLight }];
    }),
  );
  return Object.fromEntries(all) as Record<Room, RoomPicture>;
}

export async function getPictures(): Promise<Pictures> {
  let [large, small, body, glow, grain, google] = await Promise.all([
    roomsIn(""),
    roomsIn("-small"),
    picture("puck/light-buttler", "puck/dark-buttler"),
    picture("puck/light-glow", "puck/dark-glow"),
    address("puck/grain"),
    address("google"),
  ]);
  let { ratio, spot } = roomPictures;
  return {
    rooms: { large, small, ratio, spot: { ...spot, zoom: 1 } },
    him: { body, glow, grain },
    google,
  };
}

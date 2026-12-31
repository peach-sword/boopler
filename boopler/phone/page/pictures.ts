import type { Picture, Pictures, RoomPicture } from "../../app/actions/public/picture-types.ts";
import { rooms, type Room } from "../../app/state.ts";
import { roomPictures } from "../../../shared/rooms/rooms.ts";

declare global {
  interface Window {
    /** The native app has the whole page in one file, with all pictures in it as Base64. See `build.ts`. */
    pictures?: Record<string, string>;
  }
}

const bytes = (text: string) => Uint8Array.from(atob(text), (letter) => letter.charCodeAt(0));

/** A short address for each one. With the pictures themselves in the styles, every change on the page would take long. */
function addressesOf(all: Record<string, string>) {
  return Object.fromEntries(
    Object.entries(all).map(([name, text]) => [
      name,
      URL.createObjectURL(new Blob([bytes(text)], { type: "image/avif" })),
    ]),
  );
}

/** The same pictures as on the software's page. In a browser, all of them are in one folder. */
export function getPictures(): Pictures {
  let packed = window.pictures && addressesOf(window.pictures);
  let address = (name: string) => packed?.[name] ?? `pictures/${name}.avif`;
  let picture = (name: string): Picture => ({
    day: address(`light-${name}`),
    night: address(`dark-${name}`),
  });
  let roomsIn = (size: "" | "-small") =>
    Object.fromEntries(
      rooms.map((room): [Room, RoomPicture] => [
        room,
        {
          day: address(`${room}-day${size}`),
          night: address(`${room}-evening${size}`),
          hisLight: address(`${room}-his-light${size}`),
        },
      ]),
    ) as Record<Room, RoomPicture>;
  let { ratio, spot } = roomPictures;
  return {
    rooms: { large: roomsIn(""), small: roomsIn("-small"), ratio, spot: { ...spot, zoom: 1 } },
    him: { body: picture("buttler"), glow: picture("glow"), grain: address("grain") },
    google: "",
  };
}

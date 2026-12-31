import { css, on, type Handle } from "remix/component";

import type { Styles } from "#remixcn/lib/styles.ts";
import { radioGroup } from "#remixcn/ui/radio-group.tsx";
import { rooms, type Boopler, type Room } from "../../state.ts";
import { PictureIcon } from "./icons.tsx";
import { act } from "./live.ts";
import { choice, pictureToPick, roomToPick, tile } from "./looks.ts";
import { PlaceEvent, pictureInput } from "./own-picture.tsx";
import { pageOf } from "./shared.tsx";

const tileSize: Styles = {
  width: "2.1em",
  height: "2.1em",
  borderRadius: "0.6em",
  "--puck": "0.9em",
};

const styles = {
  rooms: css({ display: "flex", flexWrap: "wrap", gap: "0.5em 0.35em", width: "auto" }),
  legend: css({
    marginBottom: "0.5em",
    color: "var(--secondary-foreground)",
    fontSize: "0.95em",
  }),
  room: css({
    ...choice.around,
    ...choice.plate,
    display: "flex",
    alignItems: "center",
    gap: "0.6em",
    padding: "0.3em 0.9em 0.3em 0.3em",
    borderRadius: "0.9em",
  }),
  tile: tile(tileSize),
  empty: tile({
    ...tileSize,
    color: "var(--secondary-foreground)",
    outlineColor: "var(--border)",
    "& > svg": { width: "1.2em", height: "1.2em" },
  }),
};

/** "Where is he?" In one of our rooms, or in people's own picture. */
export function Where(handle: Handle<{ boopler: Boopler; isTaking: boolean }>) {
  return () => {
    let { boopler, isTaking } = handle.props;
    let { him, own, rooms: names } = pageOf(handle).text;
    let { id, picture } = boopler;

    return (
      <fieldset
        mix={[
          radioGroup(),
          styles.rooms,
          on("change", (event) => {
            let { value } = event.target as HTMLInputElement;
            if (value !== "own") void act({ do: "change", id, room: value as Room });
          }),
        ]}
      >
        <legend mix={styles.legend}>{him.room}</legend>
        {rooms.map((room) => (
          <label key={room} mix={styles.room}>
            <input
              type="radio"
              name="room"
              value={room}
              checked={room === boopler.room && boopler.isRoomPicked && !picture?.isUsed}
              mix={choice.input}
            />
            <span mix={[styles.tile, roomToPick(room)]} />
            <span>{names[room]}</span>
          </label>
        ))}
        {picture ? (
          <label key="own" mix={styles.room}>
            <input
              type="radio"
              name="room"
              value="own"
              checked={picture.isUsed}
              mix={[
                choice.input,
                on("click", (event) => {
                  void act({ do: "place", id, spot: picture.spot });
                  // The arrow keys also click, on their way through the rooms.
                  if (event.detail > 0 || picture.isUsed)
                    event.currentTarget.dispatchEvent(new PlaceEvent());
                }),
              ]}
            />
            <span mix={[styles.tile, pictureToPick(picture)]} />
            <span>{isTaking ? him.connecting : own.name}</span>
          </label>
        ) : (
          <label key="new" mix={styles.room}>
            <input disabled={isTaking} mix={[pictureInput(), choice.input]} />
            <span mix={styles.empty}>
              <PictureIcon />
            </span>
            <span>{isTaking ? him.connecting : own.name}</span>
          </label>
        )}
      </fieldset>
    );
  };
}

import { get, post, route } from "remix/routes";

export const routes = route({
  assets: get("/assets/*path"),
  /** What people do on the page, see `Action` in `state.ts`. */
  act: post("/act"),
  /** People's own pictures of the places where their Booplers are, see `OwnPicture` in `state.ts`. */
  picture: get("/pictures/:name"),
  /** A new one for this Boopler. The body is the file itself. */
  takePicture: post("/pictures/:id"),
  /** How one of his voices sounds, see `voices` in `state.ts`. */
  voice: get("/voices/:of/:name/:language"),
  /** Where the browser comes back to after the sign-in at a service, such as Home Assistant. */
  connected: get("/connected"),
  /** The window with one of its views open, such as `/said`. */
  page: get("/(:view)"),
});

/** Where every open page hears what has changed. It's a WebSocket, so it isn't one of the routes. */
export const livePath = "/live";

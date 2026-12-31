import { connect } from "node:net";

import { homeAddresses } from "../../adding/address.ts";

/** Whether anybody listens there. */
export const knock = (host: string, port: number, ms = 700) =>
  new Promise<boolean>((resolve) => {
    const socket = connect({ host, port });
    const end = (isThere: boolean) => {
      socket.destroy();
      resolve(isThere);
    };
    socket.setTimeout(ms, () => end(false));
    socket.on("connect", () => end(true));
    socket.on("error", () => end(false));
  });

/** The address of everybody who can be in the same network at home. */
export const neighbours = (): readonly string[] =>
  homeAddresses().flatMap((own) =>
    Array.from({ length: 254 }, (_, at) => own.replace(/\d+$/, String(at + 1))).filter(
      (host) => host !== own,
    ),
  );

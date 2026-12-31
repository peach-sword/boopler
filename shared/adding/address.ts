import { networkInterfaces } from "node:os";

import { isPrivateAddress } from "../listener.ts";

// Where a Boopler reaches this computer. The program listens only on its own address in the home network,
// so it has to listen again once that changes.

type Interfaces = ReturnType<typeof networkInterfaces>;

// Networks that exist only inside this computer, and tunnels to somewhere else.
export const isElsewhere = (name: string) =>
  /^(lo|docker|br-|veth|virbr|vmnet|vbox|lxc|cni|podman|bridge|utun|tun|tap|wg|tailscale|zt|awdl|llw|ap\d|anpi)/.test(
    name,
  );

const isCableOrWifi = (name: string) => /^(en|eth|wl)/.test(name);

export const homeAddresses = (interfaces: Interfaces = networkInterfaces()) =>
  Object.entries(interfaces)
    .filter(([name]) => !isElsewhere(name))
    .toSorted(([a], [b]) => Number(isCableOrWifi(b)) - Number(isCableOrWifi(a)))
    .flatMap(([, entries = []]) => entries)
    .filter(({ family, address }) => family === "IPv4" && isPrivateAddress(address))
    .map(({ address }) => address);

const everyMs = 3_000;

// Tells the address at once, and again whenever it changes. Undefined means that there's no home
// network right now, such as right after the start.
export const watchAddress = (onChange: (address: string | undefined) => void) => {
  let current: string | undefined;
  const look = () => {
    const addresses = homeAddresses();
    // A second network next to it is no reason to move.
    if (current !== undefined && addresses.includes(current)) return;
    const [next] = addresses;
    if (next === current) return;
    current = next;
    onChange(next);
  };
  const timer = setInterval(look, everyMs);
  current = homeAddresses()[0];
  onChange(current);
  return { close: () => clearInterval(timer) };
};

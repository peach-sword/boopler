import { hostClock } from "../clock.ts";
import { quietLog, type V2Log } from "../v2-diagnostics.ts";
import { programService } from "./messages.ts";

// Shows the program to the home network, so that a Boopler finds it without an address. The system's own
// service does the talking: Avahi on Linux, Bonjour on a Mac. It answers for every network of this
// computer and follows a new address by itself.

// Ends the announcement together with this process, also after a crash: the pipe closes then.
const untilStdinCloses =
  'exec 3<&0; "$@" 3<&- & child=$!; (read -r _ <&3; kill "$child") & wait "$child"';

const announcement = (name: string, port: number, facts: readonly string[]) =>
  process.platform === "darwin"
    ? ["dns-sd", "-R", name, programService, "local", String(port), ...facts]
    : ["avahi-publish", "-f", "-s", name, programService, String(port), ...facts];

const notInstalled = 127;
const againMs = 10_000;

export const announce = ({
  program,
  port,
  log = quietLog,
}: {
  // From programIdOf().
  readonly program: string;
  readonly port: number;
  readonly log?: V2Log;
}) => {
  let isClosed = false;
  let last = "";
  let child: Bun.Subprocess<"pipe", "ignore", "ignore"> | undefined;
  let cancelAgain: (() => void) | undefined;

  const say = (event: string) => {
    if (event !== last) log(event, {});
    last = event;
  };

  const run = () => {
    const name = `Boopler ${program.slice(0, 8)}`;
    const mine = Bun.spawn(
      ["sh", "-c", untilStdinCloses, "sh", ...announcement(name, port, ["v=3", `id=${program}`])],
      { stdin: "pipe", stdout: "ignore", stderr: "ignore" },
    );
    child = mine;
    say("announce-started");
    void mine.exited.then((code) => {
      void mine.stdin.end();
      if (isClosed) return;
      say(code === notInstalled ? "announce-unavailable" : "announce-ended");
      cancelAgain = hostClock.schedule(againMs, run);
    });
  };
  run();

  return {
    close: async () => {
      isClosed = true;
      cancelAgain?.();
      void child?.stdin.end();
      await child?.exited;
    },
  };
};

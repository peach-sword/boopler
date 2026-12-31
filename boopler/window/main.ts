import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

import {
  app,
  BrowserWindow,
  dialog,
  Menu,
  nativeTheme,
  screen,
  shell,
  systemPreferences,
  type MediaAccessPermissionRequest,
  type Rectangle,
  type WebContents,
} from "electron";

/*
 * The window. It only shows the program's own page, and makes sure that the program runs. The program goes on when the window is closed,
 * because no Boopler works without it. So everything that can be in the program is there and not here.
 */
const run = promisify(execFile);
/** Only for trying things out beside a program that already runs, such as `--port 9020 --booplers-port 8543`. */
const options = process.env.BOOPLER_OPTIONS?.split(" ") ?? [];
const port = Number(options[options.indexOf("--port") + 1] ?? 9000) || 9000;
const address = `http://127.0.0.1:${port}`;
/** Beside the window in the package, see `scripts/package.ts`. */
const program = process.env.BOOPLER_PROGRAM ?? join(process.resourcesPath, "boopler");

/** The version of the program that answers there, or nothing if none does. */
async function versionNow() {
  try {
    let answer = await fetch(address, { signal: AbortSignal.timeout(3_000) });
    await answer.body?.cancel();
    return answer.headers.get("Boopler") ?? "something else";
  } catch {
    return undefined;
  }
}

/** After an update, the program that still runs is the old one. */
async function makeSureItRuns() {
  let { stdout } = await run(program, ["version"]);
  let own = stdout.trim();
  let now = await versionNow();
  if (now === own) return;
  if (now === "something else")
    throw new Error(`Another program uses port ${port} of this computer.`);
  await run(program, ["background", "on", ...options]);
  for (let tries = 0; tries < 100; tries += 1) {
    if ((await versionNow()) === own) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("The software didn't start.");
}

const placeFile = () => join(app.getPath("userData"), "window.json");

/** Where the window was last time, if there's still a screen. */
function lastPlace(): Partial<Rectangle> {
  try {
    let place = JSON.parse(readFileSync(placeFile(), "utf8")) as Rectangle;
    let { workArea } = screen.getDisplayMatching(place);
    let isSeen =
      place.x < workArea.x + workArea.width - 80 &&
      place.x + place.width > workArea.x + 80 &&
      place.y >= workArea.y &&
      place.y < workArea.y + workArea.height - 80;
    return isSeen ? place : { width: place.width, height: place.height };
  } catch {
    return { width: 1180, height: 740 };
  }
}

const isPage = (url: string) => URL.parse(url)?.origin === address;

/** The page has this as long as somebody holds a code in front of the camera, see `camera.tsx`. */
const isLooking = "document.querySelector('[data-camera]') !== null";

/** Only the camera without its microphone, only for our own page, and only while it looks for a code. A Mac then asks the person, too. */
async function mayUseCamera(contents: WebContents, permission: string, details: object) {
  if (permission !== "media") return false;
  let { isMainFrame, mediaTypes, requestingUrl } = details as MediaAccessPermissionRequest;
  if (!isMainFrame || !isPage(requestingUrl) || mediaTypes?.join() !== "video") return false;
  if (!(await contents.executeJavaScript(isLooking))) return false;
  return process.platform !== "darwin" || systemPreferences.askForMediaAccess("camera");
}

/** Everything else opens in the person's own browser, such as the page where one gets a key, or in the settings of the Mac. */
function openOutside(url: string) {
  if (/^(https?|x-apple\.systempreferences):/.test(url)) void shell.openExternal(url);
}

const problemPage = (problem: string) =>
  `data:text/html;charset=utf-8,${encodeURIComponent(`
<!doctype html><meta name="color-scheme" content="light dark"><title>Boopler</title>
<style>body{display:grid;place-content:center;gap:.6em;height:90vh;font:16px system-ui;text-align:center;background:light-dark(#f3f1ec,#171614)}h1{margin:0;font-size:2em;font-weight:300}p{margin:0;max-width:32em;color:light-dark(#6b6862,#8d8a84)}</style>
<h1>Boopler</h1><p>${problem.replaceAll("<", "&lt;")}</p>`)}`;

/**
 * A Mac starts an app that was only downloaded from a hidden place, which is gone after the next restart, and the program with it. So the
 * app asks whether it may move to where all the others are. It starts again from there.
 */
async function isMoving() {
  if (process.platform !== "darwin" || !app.isPackaged || app.isInApplicationsFolder())
    return false;
  let isGerman = app.getLocale().startsWith("de");
  let { response } = await dialog.showMessageBox({
    message: isGerman ? "Boopler zu den Programmen legen?" : "Move Boopler to Applications?",
    detail: isGerman
      ? "Nur von dort läuft er auch nach einem Neustart."
      : "Only from there, he also works after a restart.",
    buttons: isGerman ? ["Dorthin legen", "Nicht jetzt"] : ["Move it", "Not now"],
    defaultId: 0,
    cancelId: 1,
  });
  return response === 0 && app.moveToApplicationsFolder();
}

async function open() {
  if (!process.env.BOOPLER_OPTIONS && (await isMoving())) return;
  let window = new BrowserWindow({
    ...lastPlace(),
    minWidth: 380,
    minHeight: 480,
    show: false,
    title: "Boopler",
    icon: join(app.getAppPath(), "icon.png"),
    autoHideMenuBar: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#171614" : "#f3f1ec",
    // The page leaves room for the Mac's three buttons.
    ...(process.platform === "darwin"
      ? { titleBarStyle: "hidden" as const, trafficLightPosition: { x: 20, y: 20 } }
      : {}),
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  let { webContents } = window;
  webContents.session.setPermissionRequestHandler((contents, permission, answer, details) => {
    mayUseCamera(contents, permission, details).then(answer, () => answer(false));
  });
  webContents.setWindowOpenHandler(({ url }) => {
    openOutside(url);
    return { action: "deny" };
  });
  webContents.on("will-navigate", (event) => {
    if (isPage(event.url)) return;
    event.preventDefault();
    openOutside(event.url);
  });
  window.once("ready-to-show", () => window.show());
  window.on("close", () => writeFileSync(placeFile(), JSON.stringify(window.getNormalBounds())));

  try {
    await makeSureItRuns();
    await window.loadURL(address);
  } catch (error) {
    await window.loadURL(problemPage(error instanceof Error ? error.message : String(error)));
  }
}

app.setName("Boopler");
/** On a Mac, the program's folder has the same name. So what belongs to the window has a place of its own in there. */
const ownFolder = join(app.getPath("userData"), "window");
mkdirSync(ownFolder, { recursive: true, mode: 0o700 });
app.setPath("userData", ownFolder);
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => {
    let [window] = BrowserWindow.getAllWindows();
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.on("window-all-closed", () => app.quit());
  if (process.platform === "darwin")
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([{ role: "appMenu" }, { role: "editMenu" }, { role: "windowMenu" }]),
    );
  void app.whenReady().then(open);
}

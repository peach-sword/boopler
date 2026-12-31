import { registerRootComponent } from "expo";
import { activateKeepAwakeAsync } from "expo-keep-awake";

import { App } from "./src/app.tsx";

registerRootComponent(App);

// Whoever tries it out also looks at the other side, and the phone shouldn't lock itself meanwhile.
if (process.env.EXPO_PUBLIC_PRACTICE) void activateKeepAwakeAsync();

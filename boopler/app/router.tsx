import { csp, CspNonce } from "remix/middleware/csp";
import { render } from "remix/middleware/render";
import { createController, createRouter, type RouterContext } from "remix/router";

import { Connected } from "./actions/connected.tsx";
import { Document } from "./actions/document.tsx";
import { Page } from "./actions/public/shared.tsx";
import { Software as Window } from "./actions/public/software.tsx";
import { getPictures } from "./pictures.ts";
import { assets } from "./assets.ts";
import { texts } from "./locales/texts.ts";
import { routes } from "./routes.ts";
import type { Software } from "./software.ts";
import { maxPictureBytes } from "../program/own-pictures.ts";
import {
  isView,
  languages,
  voices,
  type Action,
  type Answer,
  type Language,
  type State,
} from "./state.ts";

const notFound = () => new Response("Not Found", { status: 404 });

/** Nothing from anywhere else: no scripts, no pictures, no connections, and nobody can put the page into another one. */
const middleware = [
  csp({
    policy: ({ nonce }) => ({
      defaultSrc: ["'none'"],
      scriptSrc: [`'nonce-${nonce}'`, "'self'"],
      // The page moves its lights with styles on the elements.
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:"],
      fontSrc: ["'self'"],
      connectSrc: ["'self'"],
      baseUri: ["'none'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
    }),
  }),
  render({ assets }),
] as const;

/** The first language of the browser that we have. */
function askedLanguage(request: Request): Language | undefined {
  let asked = request.headers.get("Accept-Language") ?? "";
  let wanted = asked.split(",").map((one) => one.trim().slice(0, 2));
  return wanted.map((one) => languages.find((language) => language === one)).find(Boolean);
}
const languageOf = (request: Request, { settings }: State) =>
  settings.language ?? askedLanguage(request) ?? "en";

/** What people see here is only for them. */
const headers = {
  "Cache-Control": "no-store",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

/** What the document has to know about whoever opens it. */
const about = (request: Request, { settings }: State, language: Language) => ({
  language,
  theme: settings.theme,
  isMacWindow: /Macintosh.*Electron\//.test(request.headers.get("User-Agent") ?? ""),
});

const newRouter = () => createRouter({ middleware });

declare module "remix" {
  interface RouterTypes {
    context: RouterContext<ReturnType<typeof newRouter>>;
  }
}

/** The page as a function from requests to responses. `server.ts` decides who may ask. */
export function createPage(software: Software) {
  let router = newRouter();

  router.map(
    routes,
    createController(routes, {
      actions: {
        async assets({ request }) {
          return (await assets.fetch(request)) ?? notFound();
        },
        async act({ request }) {
          let action = (await request.json().catch(() => undefined)) as Action | undefined;
          if (typeof action?.do !== "string") return new Response("Bad Request", { status: 400 });
          return Response.json(await software.do(action), {
            headers: { "Cache-Control": "no-store" },
          });
        },
        picture({ params }) {
          let picture = software.picture(params.name);
          return picture
            ? new Response(picture, { headers: { ...headers, "Content-Type": "image/webp" } })
            : notFound();
        },
        async voice({ params: { language: asked, name, of }, request }) {
          let language = languages.find((one) => one === asked);
          if (!language) return notFound();
          // OpenAI would want money for each click, so these are always the same few sounds.
          if (voices.openai.some((one) => of === "openai" && one === name)) {
            let file = await assets.getHref(`app/actions/public/voices/${name}-${language}.mp3`);
            return (await assets.fetch(new Request(new URL(file, request.url)))) ?? notFound();
          }
          let text = texts[language].runsOn.voices.sample;
          let sound = of === "computer" ? await software.sayAs(name, text, language) : undefined;
          return sound
            ? new Response(sound, { headers: { ...headers, "Content-Type": "audio/wav" } })
            : notFound();
        },
        async takePicture({ params, request }) {
          let isTooLarge = Number(request.headers.get("Content-Length")) > maxPictureBytes;
          let answer: Answer = isTooLarge
            ? { ok: false, why: "picture-too-large" }
            : await software.takePicture(params.id, new Uint8Array(await request.arrayBuffer()));
          return Response.json(answer, { headers: { "Cache-Control": "no-store" } });
        },
        async connected(context) {
          let isDone = await software.finishConnecting(context.request.url);
          let state = software.state();
          let language = languageOf(context.request, state);
          let text = texts[language];
          return context.render(
            <Document
              {...await headOf()}
              {...about(context.request, state, language)}
              nonce={context.get(CspNonce)}
            >
              <Page state={state} text={text} pictures={await getPictures()}>
                <Connected isDone={isDone} words={text.links} />
              </Page>
            </Document>,
            { headers },
          );
        },
        async page(context) {
          let view = context.params.view ?? "";
          if (!isView(view)) return notFound();
          let state = software.state();
          let language = languageOf(context.request, state);
          // The window also looks whether the program is there, and has no language.
          let asked = askedLanguage(context.request);
          if (asked) software.showsIn(asked);
          return context.render(
            <Document
              {...await headOf()}
              {...about(context.request, state, language)}
              nonce={context.get(CspNonce)}
            >
              <Window
                first={state}
                view={view}
                language={language}
                pictures={await getPictures()}
              />
            </Document>,
            // The window looks at the version, see `window/main.ts`.
            { headers: { ...headers, Boopler: state.about.version } },
          );
        },
      },
    }),
  );
  return router;
}

async function headOf() {
  let [script, theme, look, font, icon] = await Promise.all([
    assets.getScriptEntry("app/actions/public/entry.ts"),
    assets.getHref("app/ui/public/lib/theme.css"),
    assets.getHref("app/actions/public/app.css"),
    assets.getHref("app/actions/public/fonts/inter.woff2"),
    assets.getHref("app/actions/public/icon.svg"),
  ]);
  // RemixCN's theme comes first, because it says which layer of styles counts more.
  return { script, stylesheets: [theme, look], font, icon };
}

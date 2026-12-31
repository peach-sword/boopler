import type { ScriptEntry } from "remix/assets";
import type { Handle, RemixNode } from "remix/component";
import { ImportMap } from "remix/component/server";

import { texts } from "../locales/texts.ts";
import type { Language, Settings } from "../state.ts";

interface DocumentProps {
  children?: RemixNode;
  language: Language;
  theme: Settings["theme"];
  nonce: string | undefined;
  /** It's shown in our own window on a Mac, where three buttons lie on the page. */
  isMacWindow: boolean;
  script: ScriptEntry;
  stylesheets: string[];
  font: string;
  icon: string;
}

export function Document(handle: Handle<DocumentProps>) {
  return () => {
    let { children, font, icon, isMacWindow, language, nonce, script, stylesheets, theme } =
      handle.props;
    let { htmlLang, title } = texts[language];

    return (
      <html
        lang={htmlLang}
        data-theme={theme ?? undefined}
        data-window={isMacWindow ? "mac" : undefined}
      >
        <head>
          <meta charSet="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          {/* Keeps the window from flashing white in dark mode while the styles load. */}
          <meta name="color-scheme" content={theme ?? "light dark"} />
          <title>{title}</title>
          <link rel="icon" type="image/svg+xml" href={icon} />
          <link rel="preload" as="font" type="font/woff2" href={font} crossOrigin="anonymous" />
          {stylesheets.map((href) => (
            <link key={href} rel="stylesheet" href={href} />
          ))}
          <ImportMap value={script.importMap} />
          {script.preloads.map((href) => (
            <link key={href} rel="modulepreload" href={href} nonce={nonce} />
          ))}
          <script type="module" src={script.href} nonce={nonce}></script>
        </head>
        <body>{children}</body>
      </html>
    );
  };
}

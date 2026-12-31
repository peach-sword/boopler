import { useAssets } from "expo-asset";
import { useRef } from "react";
import { KeyboardAvoidingView, StyleSheet, useColorScheme } from "react-native";
import { WebView } from "react-native-webview";

import { servePhone } from "../../boopler/phone/bridge.ts";
import page from "../assets/page.html";
import { phone } from "./phone.ts";

// Its types make nothing out of props without any of our own.
type Page = WebView<object>;

// The page fills the whole screen, and everything that people see is on it. See software/boopler/phone/README.md.
export const App = () => {
  const [assets] = useAssets([page]);
  const view = useRef<Page>(null);
  const served = useRef<ReturnType<typeof servePhone>>(null);
  const wall = useColorScheme() === "dark" ? "#100f0e" : "#fdfcfa";
  const uri = assets?.[0]?.localUri;

  const hear = (text: string) => {
    served.current ??= servePhone(phone, (answer) => view.current?.postMessage(answer));
    void served.current.hear(text);
  };

  return (
    // The keyboard makes the page lower. So it never lies on what somebody types.
    <KeyboardAvoidingView behavior="padding" style={[styles.all, { backgroundColor: wall }]}>
      {uri && (
        <WebView<object>
          ref={view}
          source={{ uri }}
          // Only a file from this phone. It can't load anything itself, and nothing else may be opened in here.
          originWhitelist={["file://*"]}
          onShouldStartLoadWithRequest={({ url }) => url.startsWith("file:")}
          onMessage={({ nativeEvent }) => hear(nativeEvent.data)}
          style={[styles.all, { backgroundColor: wall }]}
          bounces={false}
          scrollEnabled={false}
          contentInsetAdjustmentBehavior="never"
          automaticallyAdjustContentInsets={false}
          hideKeyboardAccessoryView
          keyboardDisplayRequiresUserAction={false}
          allowsLinkPreview={false}
          dataDetectorTypes="none"
          textInteractionEnabled
        />
      )}
    </KeyboardAvoidingView>
  );
};

const styles = StyleSheet.create({ all: { flex: 1 } });

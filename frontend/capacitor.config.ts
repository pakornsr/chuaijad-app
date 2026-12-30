import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.dimecopilot.app",
  appName: "ช่วยจัด",
  webDir: "out",
  android: {
    backgroundColor: "#0D0E0D",
    allowMixedContent: false,
  },
  plugins: {
    StatusBar: {
      overlaysWebView: false,
      style: "DARK",
      backgroundColor: "#0D0E0D",
    },
  },
};

export default config;

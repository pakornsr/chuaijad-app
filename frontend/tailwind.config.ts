import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{js,ts,jsx,tsx,mdx}"],
  theme: {
    extend: {
      colors: {
        obsidian: "#070B14",
        panel: "#0F172A",
        panelSoft: "#131D33",
        dime: "#10B981",
        dimeBright: "#34D399",
      },
    },
  },
  plugins: [],
};

export default config;

import type { AppearanceThemePreset, ThemeTerminalAnsi } from "./appearancePresets";

const DARK_ACCORD_ANSI: ThemeTerminalAnsi = {
  black: "#000000",
  red: "#cd3131",
  green: "#0dbc79",
  yellow: "#e5e510",
  blue: "#2472c8",
  magenta: "#bc3fbc",
  cyan: "#11a8cd",
  white: "#e5e5e5",
  brightBlack: "#666666",
  brightRed: "#f14c4c",
  brightGreen: "#23d18b",
  brightYellow: "#f5f543",
  brightBlue: "#3b8eea",
  brightMagenta: "#d670d6",
  brightCyan: "#29b8db",
  brightWhite: "#e5e5e5"
};

/** Built-in dark themes: Accord (Apache-2.0) plus popular MIT-licensed open-source palettes. */
export const DARK_THEME_PRESETS: readonly AppearanceThemePreset[] = [
  {
    id: "accord",
    name: "Accord",
    mode: "dark",
    license: "Apache-2.0",
    bg: "#121214",
    bgSidebar: "#0d0d0f",
    bgPanel: "#151518",
    bgSubtle: "#1c1c20",
    bgMuted: "#26262b",
    bgElevated: "#1b1b1f",
    fg: "#ececef",
    accent: "#7357d0",
    accentUi: "#8f78e8",
    codeBg: "#1d1d21",
    code: {
      keyword: "#d2a8ff",
      string: "#f2a37b",
      number: "#79c0ff",
      comment: "#8b949e",
      fn: "#7ee2ff",
      type: "#f0c674",
      property: "#a5d6ff",
      meta: "#9da5b0",
      invalid: "#ff7b72"
    },
    status: {
      success: "#4ade80",
      warning: "#fbbf24",
      danger: "#f87171",
      info: "#60a5fa"
    },
    terminal: { bg: "#181818", fg: "#d4d4d4", ansi: DARK_ACCORD_ANSI }
  },
  {
    id: "tokyo-night",
    name: "Tokyo Night",
    mode: "dark",
    license: "MIT",
    bg: "#1a1b26",
    bgSidebar: "#16161e",
    bgPanel: "#1f2335",
    bgSubtle: "#24283b",
    bgMuted: "#2f3549",
    bgElevated: "#24283b",
    fg: "#c0caf5",
    accent: "#7aa2f7",
    codeBg: "#16161e",
    code: {
      keyword: "#bb9af7",
      string: "#9ece6a",
      number: "#ff9e64",
      comment: "#565f89",
      fn: "#7aa2f7",
      type: "#2ac3de",
      property: "#73daca",
      meta: "#7dcfff",
      invalid: "#f7768e"
    },
    status: {
      success: "#9ece6a",
      warning: "#e0af68",
      danger: "#f7768e",
      info: "#7aa2f7"
    },
    terminal: {
      ansi: {
        black: "#15161e",
        red: "#f7768e",
        green: "#9ece6a",
        yellow: "#e0af68",
        blue: "#7aa2f7",
        magenta: "#bb9af7",
        cyan: "#7dcfff",
        white: "#a9b1d6",
        brightBlack: "#414868",
        brightRed: "#f7768e",
        brightGreen: "#9ece6a",
        brightYellow: "#e0af68",
        brightBlue: "#7aa2f7",
        brightMagenta: "#bb9af7",
        brightCyan: "#7dcfff",
        brightWhite: "#c0caf5"
      }
    }
  },
  {
    id: "catppuccin",
    name: "Catppuccin Mocha",
    mode: "dark",
    license: "MIT",
    bg: "#1e1e2e",
    bgSidebar: "#181825",
    bgPanel: "#1e1e2e",
    bgSubtle: "#27273a",
    bgMuted: "#313244",
    bgElevated: "#252538",
    fg: "#cdd6f4",
    accent: "#cba6f7",
    codeBg: "#181825",
    code: {
      keyword: "#cba6f7",
      string: "#a6e3a1",
      number: "#fab387",
      comment: "#6c7086",
      fn: "#89b4fa",
      type: "#f9e2af",
      property: "#94e2d5",
      meta: "#f5c2e7",
      invalid: "#f38ba8"
    },
    status: {
      success: "#a6e3a1",
      warning: "#f9e2af",
      danger: "#f38ba8",
      info: "#89b4fa"
    },
    terminal: {
      ansi: {
        black: "#45475a",
        red: "#f38ba8",
        green: "#a6e3a1",
        yellow: "#f9e2af",
        blue: "#89b4fa",
        magenta: "#f5c2e7",
        cyan: "#94e2d5",
        white: "#bac2de",
        brightBlack: "#585b70",
        brightRed: "#f38ba8",
        brightGreen: "#a6e3a1",
        brightYellow: "#f9e2af",
        brightBlue: "#89b4fa",
        brightMagenta: "#f5c2e7",
        brightCyan: "#94e2d5",
        brightWhite: "#a6adc8"
      }
    }
  },
  {
    id: "dracula",
    name: "Dracula",
    mode: "dark",
    license: "MIT",
    bg: "#282a36",
    bgSidebar: "#21222c",
    bgPanel: "#2b2d3a",
    bgSubtle: "#323544",
    bgMuted: "#44475a",
    bgElevated: "#303342",
    fg: "#f8f8f2",
    accent: "#bd93f9",
    codeBg: "#21222c",
    code: {
      keyword: "#ff79c6",
      string: "#f1fa8c",
      number: "#bd93f9",
      comment: "#6272a4",
      fn: "#50fa7b",
      type: "#8be9fd",
      property: "#ffb86c",
      meta: "#ff79c6",
      invalid: "#ff5555"
    },
    status: {
      success: "#50fa7b",
      warning: "#ffb86c",
      danger: "#ff5555",
      info: "#8be9fd"
    },
    terminal: {
      ansi: {
        black: "#21222c",
        red: "#ff5555",
        green: "#50fa7b",
        yellow: "#f1fa8c",
        blue: "#bd93f9",
        magenta: "#ff79c6",
        cyan: "#8be9fd",
        white: "#f8f8f2",
        brightBlack: "#6272a4",
        brightRed: "#ff6e6e",
        brightGreen: "#69ff94",
        brightYellow: "#ffffa5",
        brightBlue: "#d6acff",
        brightMagenta: "#ff92df",
        brightCyan: "#a4ffff",
        brightWhite: "#ffffff"
      }
    }
  },
  {
    id: "nord",
    name: "Nord",
    mode: "dark",
    license: "MIT",
    bg: "#2e3440",
    bgSidebar: "#272c36",
    bgPanel: "#323946",
    bgSubtle: "#3b4252",
    bgMuted: "#434c5e",
    bgElevated: "#373e4d",
    fg: "#eceff4",
    accent: "#88c0d0",
    codeBg: "#272c36",
    code: {
      keyword: "#81a1c1",
      string: "#a3be8c",
      number: "#b48ead",
      comment: "#616e88",
      fn: "#88c0d0",
      type: "#8fbcbb",
      property: "#d8dee9",
      meta: "#5e81ac",
      invalid: "#bf616a"
    },
    status: {
      success: "#a3be8c",
      warning: "#ebcb8b",
      danger: "#bf616a",
      info: "#88c0d0"
    },
    terminal: {
      ansi: {
        black: "#3b4252",
        red: "#bf616a",
        green: "#a3be8c",
        yellow: "#ebcb8b",
        blue: "#81a1c1",
        magenta: "#b48ead",
        cyan: "#88c0d0",
        white: "#e5e9f0",
        brightBlack: "#4c566a",
        brightRed: "#bf616a",
        brightGreen: "#a3be8c",
        brightYellow: "#ebcb8b",
        brightBlue: "#81a1c1",
        brightMagenta: "#b48ead",
        brightCyan: "#8fbcbb",
        brightWhite: "#eceff4"
      }
    }
  },
  {
    id: "gruvbox",
    name: "Gruvbox Dark",
    mode: "dark",
    license: "MIT",
    bg: "#282828",
    bgSidebar: "#1d2021",
    bgPanel: "#2d2c2b",
    bgSubtle: "#32302f",
    bgMuted: "#3c3836",
    bgElevated: "#32302f",
    fg: "#ebdbb2",
    accent: "#d79921",
    codeBg: "#1d2021",
    code: {
      keyword: "#fb4934",
      string: "#b8bb26",
      number: "#d3869b",
      comment: "#928374",
      fn: "#fabd2f",
      type: "#8ec07c",
      property: "#83a598",
      meta: "#fe8019",
      invalid: "#fb4934"
    },
    status: {
      success: "#b8bb26",
      warning: "#fabd2f",
      danger: "#fb4934",
      info: "#83a598"
    },
    terminal: {
      ansi: {
        black: "#282828",
        red: "#cc241d",
        green: "#98971a",
        yellow: "#d79921",
        blue: "#458588",
        magenta: "#b16286",
        cyan: "#689d6a",
        white: "#a89984",
        brightBlack: "#928374",
        brightRed: "#fb4934",
        brightGreen: "#b8bb26",
        brightYellow: "#fabd2f",
        brightBlue: "#83a598",
        brightMagenta: "#d3869b",
        brightCyan: "#8ec07c",
        brightWhite: "#ebdbb2"
      }
    }
  },
  {
    id: "one-dark",
    name: "One Dark",
    mode: "dark",
    license: "MIT",
    bg: "#282c34",
    bgSidebar: "#21252b",
    bgPanel: "#2c313a",
    bgSubtle: "#313640",
    bgMuted: "#3b404c",
    bgElevated: "#2e333d",
    fg: "#abb2bf",
    accent: "#61afef",
    codeBg: "#21252b",
    code: {
      keyword: "#c678dd",
      string: "#98c379",
      number: "#d19a66",
      comment: "#5c6370",
      fn: "#61afef",
      type: "#e5c07b",
      property: "#e06c75",
      meta: "#56b6c2",
      invalid: "#e06c75"
    },
    status: {
      success: "#98c379",
      warning: "#e5c07b",
      danger: "#e06c75",
      info: "#61afef"
    },
    terminal: {
      ansi: {
        black: "#282c34",
        red: "#e06c75",
        green: "#98c379",
        yellow: "#e5c07b",
        blue: "#61afef",
        magenta: "#c678dd",
        cyan: "#56b6c2",
        white: "#abb2bf",
        brightBlack: "#5c6370",
        brightRed: "#e06c75",
        brightGreen: "#98c379",
        brightYellow: "#e5c07b",
        brightBlue: "#61afef",
        brightMagenta: "#c678dd",
        brightCyan: "#56b6c2",
        brightWhite: "#ffffff"
      }
    }
  },
  {
    id: "rose-pine",
    name: "Rosé Pine",
    mode: "dark",
    license: "MIT",
    bg: "#191724",
    bgSidebar: "#14121d",
    bgPanel: "#1f1d2e",
    bgSubtle: "#26233a",
    bgMuted: "#312d47",
    bgElevated: "#232034",
    fg: "#e0def4",
    accent: "#c4a7e7",
    codeBg: "#14121d",
    code: {
      keyword: "#31748f",
      string: "#f6c177",
      number: "#ebbcba",
      comment: "#6e6a86",
      fn: "#ebbcba",
      type: "#9ccfd8",
      property: "#c4a7e7",
      meta: "#908caa",
      invalid: "#eb6f92"
    },
    status: {
      success: "#9ccfd8",
      warning: "#f6c177",
      danger: "#eb6f92",
      info: "#c4a7e7"
    },
    terminal: {
      ansi: {
        black: "#26233a",
        red: "#eb6f92",
        green: "#31748f",
        yellow: "#f6c177",
        blue: "#9ccfd8",
        magenta: "#c4a7e7",
        cyan: "#ebbcba",
        white: "#e0def4",
        brightBlack: "#6e6a86",
        brightRed: "#eb6f92",
        brightGreen: "#31748f",
        brightYellow: "#f6c177",
        brightBlue: "#9ccfd8",
        brightMagenta: "#c4a7e7",
        brightCyan: "#ebbcba",
        brightWhite: "#e0def4"
      }
    }
  },
  {
    id: "everforest",
    name: "Everforest Dark",
    mode: "dark",
    license: "MIT",
    bg: "#2d353b",
    bgSidebar: "#272e33",
    bgPanel: "#323b41",
    bgSubtle: "#374145",
    bgMuted: "#414b50",
    bgElevated: "#343f44",
    fg: "#d3c6aa",
    accent: "#a7c080",
    codeBg: "#272e33",
    code: {
      keyword: "#e67e80",
      string: "#a7c080",
      number: "#d699b6",
      comment: "#859289",
      fn: "#83c092",
      type: "#dbbc7f",
      property: "#7fbbb3",
      meta: "#e69875",
      invalid: "#e67e80"
    },
    status: {
      success: "#a7c080",
      warning: "#dbbc7f",
      danger: "#e67e80",
      info: "#7fbbb3"
    },
    terminal: {
      ansi: {
        black: "#475258",
        red: "#e67e80",
        green: "#a7c080",
        yellow: "#dbbc7f",
        blue: "#7fbbb3",
        magenta: "#d699b6",
        cyan: "#83c092",
        white: "#d3c6aa",
        brightBlack: "#56635f",
        brightRed: "#e67e80",
        brightGreen: "#a7c080",
        brightYellow: "#dbbc7f",
        brightBlue: "#7fbbb3",
        brightMagenta: "#d699b6",
        brightCyan: "#83c092",
        brightWhite: "#d3c6aa"
      }
    }
  },
  {
    id: "kanagawa",
    name: "Kanagawa",
    mode: "dark",
    license: "MIT",
    bg: "#1f1f28",
    bgSidebar: "#16161d",
    bgPanel: "#242430",
    bgSubtle: "#2a2a37",
    bgMuted: "#363646",
    bgElevated: "#282834",
    fg: "#dcd7ba",
    accent: "#7e9cd8",
    codeBg: "#16161d",
    code: {
      keyword: "#957fb8",
      string: "#98bb6c",
      number: "#d27e99",
      comment: "#727169",
      fn: "#7e9cd8",
      type: "#7aa89f",
      property: "#e6c384",
      meta: "#ffa066",
      invalid: "#e82424"
    },
    status: {
      success: "#98bb6c",
      warning: "#e6c384",
      danger: "#e46876",
      info: "#7e9cd8"
    },
    terminal: {
      ansi: {
        black: "#16161d",
        red: "#c34043",
        green: "#76946a",
        yellow: "#c0a36e",
        blue: "#7e9cd8",
        magenta: "#957fb8",
        cyan: "#6a9589",
        white: "#c8c093",
        brightBlack: "#727169",
        brightRed: "#e82424",
        brightGreen: "#98bb6c",
        brightYellow: "#e6c384",
        brightBlue: "#7fb4ca",
        brightMagenta: "#938aa9",
        brightCyan: "#7aa89f",
        brightWhite: "#dcd7ba"
      }
    }
  },
  {
    id: "solarized",
    name: "Solarized Dark",
    mode: "dark",
    license: "MIT",
    bg: "#002b36",
    bgSidebar: "#00212b",
    bgPanel: "#04313d",
    bgSubtle: "#073642",
    bgMuted: "#0e4351",
    bgElevated: "#073642",
    fg: "#93a1a1",
    accent: "#268bd2",
    codeBg: "#00212b",
    code: {
      keyword: "#859900",
      string: "#2aa198",
      number: "#d33682",
      comment: "#586e75",
      fn: "#268bd2",
      type: "#b58900",
      property: "#cb4b16",
      meta: "#6c71c4",
      invalid: "#dc322f"
    },
    status: {
      success: "#859900",
      warning: "#b58900",
      danger: "#dc322f",
      info: "#268bd2"
    },
    terminal: {
      ansi: {
        black: "#073642",
        red: "#dc322f",
        green: "#859900",
        yellow: "#b58900",
        blue: "#268bd2",
        magenta: "#d33682",
        cyan: "#2aa198",
        white: "#eee8d5",
        brightBlack: "#586e75",
        brightRed: "#cb4b16",
        brightGreen: "#859900",
        brightYellow: "#b58900",
        brightBlue: "#268bd2",
        brightMagenta: "#6c71c4",
        brightCyan: "#2aa198",
        brightWhite: "#fdf6e3"
      }
    }
  },
  {
    id: "github",
    name: "GitHub Dark",
    mode: "dark",
    license: "MIT",
    bg: "#0d1117",
    bgSidebar: "#010409",
    bgPanel: "#12171e",
    bgSubtle: "#161b22",
    bgMuted: "#21262d",
    bgElevated: "#161b22",
    fg: "#e6edf3",
    accent: "#58a6ff",
    codeBg: "#161b22",
    code: {
      keyword: "#ff7b72",
      string: "#a5d6ff",
      number: "#79c0ff",
      comment: "#8b949e",
      fn: "#d2a8ff",
      type: "#ffa657",
      property: "#79c0ff",
      meta: "#7ee787",
      invalid: "#ffa198"
    },
    status: {
      success: "#3fb950",
      warning: "#d29922",
      danger: "#f85149",
      info: "#58a6ff"
    },
    terminal: {
      ansi: {
        black: "#484f58",
        red: "#ff7b72",
        green: "#3fb950",
        yellow: "#d29922",
        blue: "#58a6ff",
        magenta: "#bc8cff",
        cyan: "#39c5cf",
        white: "#b1bac4",
        brightBlack: "#6e7681",
        brightRed: "#ffa198",
        brightGreen: "#56d364",
        brightYellow: "#e3b341",
        brightBlue: "#79c0ff",
        brightMagenta: "#d2a8ff",
        brightCyan: "#56d4dd",
        brightWhite: "#f0f6fc"
      }
    }
  }
];

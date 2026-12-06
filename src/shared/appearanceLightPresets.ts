import type { AppearanceThemePreset, ThemeTerminalAnsi } from "./appearancePresets";

const LIGHT_ACCORD_ANSI: ThemeTerminalAnsi = {
  black: "#000000",
  red: "#cd3131",
  green: "#107c10",
  yellow: "#949800",
  blue: "#0451a5",
  magenta: "#bc05bc",
  cyan: "#0598bc",
  white: "#555555",
  brightBlack: "#666666",
  brightRed: "#cd3131",
  brightGreen: "#14ce14",
  brightYellow: "#b5ba00",
  brightBlue: "#0451a5",
  brightMagenta: "#bc05bc",
  brightCyan: "#0598bc",
  brightWhite: "#a5a5a5"
};

/** Built-in light themes: Accord (Apache-2.0) plus popular MIT-licensed open-source palettes. */
export const LIGHT_THEME_PRESETS: readonly AppearanceThemePreset[] = [
  {
    id: "accord",
    name: "Accord",
    mode: "light",
    license: "Apache-2.0",
    bg: "#ffffff",
    bgSidebar: "#f7f7f8",
    bgPanel: "#fbfbfc",
    bgSubtle: "#f3f3f5",
    bgMuted: "#eaeaed",
    bgElevated: "#ffffff",
    fg: "#18181b",
    accent: "#7357d0",
    codeBg: "#f4f4f6",
    code: {
      keyword: "#8a3ab9",
      string: "#a3412b",
      number: "#1f6feb",
      comment: "#6e7781",
      fn: "#0b6a8a",
      type: "#9a5b00",
      property: "#24537a",
      meta: "#57606a",
      invalid: "#cf222e"
    },
    status: {
      success: "#15803d",
      warning: "#b45309",
      danger: "#dc2626",
      info: "#2563eb"
    },
    terminal: { bg: "#ffffff", fg: "#1f2328", ansi: LIGHT_ACCORD_ANSI }
  },
  {
    id: "tokyo-night",
    name: "Tokyo Night Light",
    mode: "light",
    license: "MIT",
    bg: "#e1e2e7",
    bgSidebar: "#d5d6db",
    bgPanel: "#dcdee4",
    bgSubtle: "#d3d5dc",
    bgMuted: "#c4c7d2",
    bgElevated: "#e9eaef",
    fg: "#343b58",
    accent: "#2e7de9",
    codeBg: "#d5d6db",
    code: {
      keyword: "#7847bd",
      string: "#587539",
      number: "#b15c00",
      comment: "#848cb5",
      fn: "#2e7de9",
      type: "#007197",
      property: "#387068",
      meta: "#5a4a78",
      invalid: "#f52a65"
    },
    status: {
      success: "#587539",
      warning: "#8c6c3e",
      danger: "#c64343",
      info: "#2e7de9"
    },
    terminal: {
      ansi: {
        black: "#b4b5b9",
        red: "#f52a65",
        green: "#587539",
        yellow: "#8c6c3e",
        blue: "#2e7de9",
        magenta: "#9854f1",
        cyan: "#007197",
        white: "#6172b0",
        brightBlack: "#a1a6c5",
        brightRed: "#f52a65",
        brightGreen: "#587539",
        brightYellow: "#8c6c3e",
        brightBlue: "#2e7de9",
        brightMagenta: "#9854f1",
        brightCyan: "#007197",
        brightWhite: "#3760bf"
      }
    }
  },
  {
    id: "catppuccin",
    name: "Catppuccin Latte",
    mode: "light",
    license: "MIT",
    bg: "#eff1f5",
    bgSidebar: "#e6e9ef",
    bgPanel: "#eaeef3",
    bgSubtle: "#e2e5ec",
    bgMuted: "#ccd0da",
    bgElevated: "#f7f8fb",
    fg: "#4c4f69",
    accent: "#8839ef",
    codeBg: "#e6e9ef",
    code: {
      keyword: "#8839ef",
      string: "#40a02b",
      number: "#fe640b",
      comment: "#8c8fa1",
      fn: "#1e66f5",
      type: "#df8e1d",
      property: "#179299",
      meta: "#ea76cb",
      invalid: "#d20f39"
    },
    status: {
      success: "#40a02b",
      warning: "#df8e1d",
      danger: "#d20f39",
      info: "#1e66f5"
    },
    terminal: {
      ansi: {
        black: "#5c5f77",
        red: "#d20f39",
        green: "#40a02b",
        yellow: "#df8e1d",
        blue: "#1e66f5",
        magenta: "#ea76cb",
        cyan: "#179299",
        white: "#acb0be",
        brightBlack: "#6c6f85",
        brightRed: "#d20f39",
        brightGreen: "#40a02b",
        brightYellow: "#df8e1d",
        brightBlue: "#1e66f5",
        brightMagenta: "#ea76cb",
        brightCyan: "#179299",
        brightWhite: "#bcc0cc"
      }
    }
  },
  {
    id: "nord",
    name: "Nord (Light)",
    mode: "light",
    license: "MIT",
    bg: "#eceff4",
    bgSidebar: "#e5e9f0",
    bgPanel: "#e8ecf2",
    bgSubtle: "#dfe4ee",
    bgMuted: "#d8dee9",
    bgElevated: "#f5f7fa",
    fg: "#2e3440",
    accent: "#5e81ac",
    codeBg: "#e5e9f0",
    code: {
      keyword: "#5e81ac",
      string: "#4f7a44",
      number: "#9b648f",
      comment: "#6c7a96",
      fn: "#2e7591",
      type: "#2e8080",
      property: "#4c566a",
      meta: "#5e81ac",
      invalid: "#bf616a"
    },
    status: {
      success: "#4f7a44",
      warning: "#a87928",
      danger: "#bf616a",
      info: "#5e81ac"
    },
    terminal: {
      ansi: {
        black: "#2e3440",
        red: "#bf616a",
        green: "#4f7a44",
        yellow: "#a87928",
        blue: "#5e81ac",
        magenta: "#9b648f",
        cyan: "#2e7591",
        white: "#4c566a",
        brightBlack: "#6c7a96",
        brightRed: "#bf616a",
        brightGreen: "#5e8f51",
        brightYellow: "#b88732",
        brightBlue: "#5e81ac",
        brightMagenta: "#b48ead",
        brightCyan: "#2e8080",
        brightWhite: "#3b4252"
      }
    }
  },
  {
    id: "gruvbox",
    name: "Gruvbox Light",
    mode: "light",
    license: "MIT",
    bg: "#fbf1c7",
    bgSidebar: "#f2e5bc",
    bgPanel: "#f7ecc0",
    bgSubtle: "#ebdbb2",
    bgMuted: "#d5c4a1",
    bgElevated: "#fff7d6",
    fg: "#3c3836",
    accent: "#b57614",
    codeBg: "#f2e5bc",
    code: {
      keyword: "#9d0006",
      string: "#79740e",
      number: "#8f3f71",
      comment: "#7c6f64",
      fn: "#b57614",
      type: "#427b58",
      property: "#076678",
      meta: "#af3a03",
      invalid: "#9d0006"
    },
    status: {
      success: "#79740e",
      warning: "#b57614",
      danger: "#9d0006",
      info: "#076678"
    },
    terminal: {
      ansi: {
        black: "#3c3836",
        red: "#cc241d",
        green: "#98971a",
        yellow: "#d79921",
        blue: "#458588",
        magenta: "#b16286",
        cyan: "#689d6a",
        white: "#7c6f64",
        brightBlack: "#928374",
        brightRed: "#9d0006",
        brightGreen: "#79740e",
        brightYellow: "#b57614",
        brightBlue: "#076678",
        brightMagenta: "#8f3f71",
        brightCyan: "#427b58",
        brightWhite: "#3c3836"
      }
    }
  },
  {
    id: "one-light",
    name: "One Light",
    mode: "light",
    license: "MIT",
    bg: "#fafafa",
    bgSidebar: "#f0f0f1",
    bgPanel: "#f6f6f7",
    bgSubtle: "#ededef",
    bgMuted: "#e2e2e5",
    bgElevated: "#ffffff",
    fg: "#383a42",
    accent: "#4078f2",
    codeBg: "#f0f0f1",
    code: {
      keyword: "#a626a4",
      string: "#50a14f",
      number: "#986801",
      comment: "#a0a1a7",
      fn: "#4078f2",
      type: "#c18401",
      property: "#e45649",
      meta: "#0184bc",
      invalid: "#e45649"
    },
    status: {
      success: "#50a14f",
      warning: "#c18401",
      danger: "#e45649",
      info: "#4078f2"
    },
    terminal: {
      ansi: {
        black: "#383a42",
        red: "#e45649",
        green: "#50a14f",
        yellow: "#c18401",
        blue: "#4078f2",
        magenta: "#a626a4",
        cyan: "#0184bc",
        white: "#696c77",
        brightBlack: "#a0a1a7",
        brightRed: "#e45649",
        brightGreen: "#50a14f",
        brightYellow: "#986801",
        brightBlue: "#4078f2",
        brightMagenta: "#a626a4",
        brightCyan: "#0184bc",
        brightWhite: "#383a42"
      }
    }
  },
  {
    id: "rose-pine",
    name: "Rosé Pine Dawn",
    mode: "light",
    license: "MIT",
    bg: "#faf4ed",
    bgSidebar: "#f2e9e1",
    bgPanel: "#f6efe7",
    bgSubtle: "#efe6dd",
    bgMuted: "#dfdad9",
    bgElevated: "#fffaf3",
    fg: "#575279",
    accent: "#907aa9",
    codeBg: "#f2e9e1",
    code: {
      keyword: "#286983",
      string: "#ea9d34",
      number: "#d7827e",
      comment: "#9893a5",
      fn: "#d7827e",
      type: "#56949f",
      property: "#907aa9",
      meta: "#797593",
      invalid: "#b4637a"
    },
    status: {
      success: "#56949f",
      warning: "#ea9d34",
      danger: "#b4637a",
      info: "#286983"
    },
    terminal: {
      ansi: {
        black: "#575279",
        red: "#b4637a",
        green: "#286983",
        yellow: "#ea9d34",
        blue: "#56949f",
        magenta: "#907aa9",
        cyan: "#d7827e",
        white: "#797593",
        brightBlack: "#9893a5",
        brightRed: "#b4637a",
        brightGreen: "#286983",
        brightYellow: "#ea9d34",
        brightBlue: "#56949f",
        brightMagenta: "#907aa9",
        brightCyan: "#d7827e",
        brightWhite: "#575279"
      }
    }
  },
  {
    id: "everforest",
    name: "Everforest Light",
    mode: "light",
    license: "MIT",
    bg: "#fdf6e3",
    bgSidebar: "#f4f0d9",
    bgPanel: "#f9f3de",
    bgSubtle: "#efebd4",
    bgMuted: "#e6e2cc",
    bgElevated: "#fffbef",
    fg: "#5c6a72",
    accent: "#8da101",
    codeBg: "#f4f0d9",
    code: {
      keyword: "#f85552",
      string: "#8da101",
      number: "#df69ba",
      comment: "#939f91",
      fn: "#35a77c",
      type: "#dfa000",
      property: "#3a94c5",
      meta: "#f57d26",
      invalid: "#f85552"
    },
    status: {
      success: "#8da101",
      warning: "#dfa000",
      danger: "#f85552",
      info: "#3a94c5"
    },
    terminal: {
      ansi: {
        black: "#5c6a72",
        red: "#f85552",
        green: "#8da101",
        yellow: "#dfa000",
        blue: "#3a94c5",
        magenta: "#df69ba",
        cyan: "#35a77c",
        white: "#829181",
        brightBlack: "#939f91",
        brightRed: "#f85552",
        brightGreen: "#8da101",
        brightYellow: "#dfa000",
        brightBlue: "#3a94c5",
        brightMagenta: "#df69ba",
        brightCyan: "#35a77c",
        brightWhite: "#5c6a72"
      }
    }
  },
  {
    id: "kanagawa",
    name: "Kanagawa Lotus",
    mode: "light",
    license: "MIT",
    bg: "#f2ecbc",
    bgSidebar: "#e7dba0",
    bgPanel: "#eee6b2",
    bgSubtle: "#e5ddb0",
    bgMuted: "#d5cea3",
    bgElevated: "#f7f2ca",
    fg: "#545464",
    accent: "#4d699b",
    codeBg: "#e7dba0",
    code: {
      keyword: "#624c83",
      string: "#6f894e",
      number: "#b35b79",
      comment: "#8a8980",
      fn: "#4d699b",
      type: "#597b75",
      property: "#77713f",
      meta: "#cc6d00",
      invalid: "#c84053"
    },
    status: {
      success: "#6f894e",
      warning: "#de9800",
      danger: "#c84053",
      info: "#4d699b"
    },
    terminal: {
      ansi: {
        black: "#545464",
        red: "#c84053",
        green: "#6f894e",
        yellow: "#77713f",
        blue: "#4d699b",
        magenta: "#b35b79",
        cyan: "#597b75",
        white: "#716e61",
        brightBlack: "#8a8980",
        brightRed: "#d7474b",
        brightGreen: "#6e915f",
        brightYellow: "#836f4a",
        brightBlue: "#6693bf",
        brightMagenta: "#624c83",
        brightCyan: "#5e857a",
        brightWhite: "#43436c"
      }
    }
  },
  {
    id: "solarized",
    name: "Solarized Light",
    mode: "light",
    license: "MIT",
    bg: "#fdf6e3",
    bgSidebar: "#eee8d5",
    bgPanel: "#f7f0dd",
    bgSubtle: "#eee8d5",
    bgMuted: "#e0dac7",
    bgElevated: "#fffbf0",
    fg: "#586e75",
    accent: "#268bd2",
    codeBg: "#eee8d5",
    code: {
      keyword: "#859900",
      string: "#2aa198",
      number: "#d33682",
      comment: "#93a1a1",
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
        white: "#586e75",
        brightBlack: "#657b83",
        brightRed: "#cb4b16",
        brightGreen: "#586e75",
        brightYellow: "#657b83",
        brightBlue: "#268bd2",
        brightMagenta: "#6c71c4",
        brightCyan: "#2aa198",
        brightWhite: "#002b36"
      }
    }
  },
  {
    id: "github",
    name: "GitHub Light",
    mode: "light",
    license: "MIT",
    bg: "#ffffff",
    bgSidebar: "#f6f8fa",
    bgPanel: "#fbfcfd",
    bgSubtle: "#f3f5f8",
    bgMuted: "#eaeef2",
    bgElevated: "#ffffff",
    fg: "#1f2328",
    accent: "#0969da",
    codeBg: "#f6f8fa",
    code: {
      keyword: "#cf222e",
      string: "#0a3069",
      number: "#0550ae",
      comment: "#6e7781",
      fn: "#8250df",
      type: "#953800",
      property: "#0550ae",
      meta: "#116329",
      invalid: "#a40e26"
    },
    status: {
      success: "#1a7f37",
      warning: "#9a6700",
      danger: "#cf222e",
      info: "#0969da"
    },
    terminal: {
      ansi: {
        black: "#24292f",
        red: "#cf222e",
        green: "#116329",
        yellow: "#4d2d00",
        blue: "#0969da",
        magenta: "#8250df",
        cyan: "#1b7c83",
        white: "#6e7781",
        brightBlack: "#57606a",
        brightRed: "#a40e26",
        brightGreen: "#1a7f37",
        brightYellow: "#633c01",
        brightBlue: "#218bff",
        brightMagenta: "#a475f9",
        brightCyan: "#3192aa",
        brightWhite: "#24292f"
      }
    }
  }
];

import {
  Atkinson_Hyperlegible,
  IBM_Plex_Sans,
  Inter,
  Lexend,
  Literata,
  Lora,
  Merriweather,
  Newsreader,
  Source_Serif_4,
  Spectral,
} from "next/font/google";

// The reading fonts that devices don't have (see READING_FONTS in
// lib/appearance.ts). next/font downloads them from Google Fonts when the app
// is built and serves them from the app itself, so browsers never contact
// Google. They aren't preloaded: a browser fetches one only once it's chosen.

const literata = Literata({
  subsets: ["latin"],
  style: ["normal", "italic"],
  axes: ["opsz"],
  preload: false,
  variable: "--font-literata",
});

const sourceSerif = Source_Serif_4({
  subsets: ["latin"],
  style: ["normal", "italic"],
  axes: ["opsz"],
  preload: false,
  variable: "--font-source-serif",
});

const merriweather = Merriweather({
  subsets: ["latin"],
  style: ["normal", "italic"],
  preload: false,
  variable: "--font-merriweather",
});

const newsreader = Newsreader({
  subsets: ["latin"],
  style: ["normal", "italic"],
  axes: ["opsz"],
  preload: false,
  variable: "--font-newsreader",
});

const lora = Lora({
  subsets: ["latin"],
  style: ["normal", "italic"],
  preload: false,
  variable: "--font-lora",
});

const spectral = Spectral({
  subsets: ["latin"],
  weight: ["400", "600", "700"],
  style: ["normal", "italic"],
  preload: false,
  variable: "--font-spectral",
});

// Not a variable font: regular and bold are the weights articles use.
const atkinson = Atkinson_Hyperlegible({
  subsets: ["latin"],
  weight: ["400", "700"],
  style: ["normal", "italic"],
  preload: false,
  variable: "--font-atkinson",
});

const ibmPlexSans = IBM_Plex_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  style: ["normal", "italic"],
  preload: false,
  variable: "--font-ibm-plex-sans",
});

const inter = Inter({
  subsets: ["latin"],
  preload: false,
  variable: "--font-inter",
});

const lexend = Lexend({
  subsets: ["latin"],
  preload: false,
  variable: "--font-lexend",
});

/** Class names that define the fonts' CSS variables, for <html>. */
export const fontVariables = [
  literata,
  sourceSerif,
  merriweather,
  newsreader,
  lora,
  spectral,
  atkinson,
  ibmPlexSans,
  inter,
  lexend,
]
  .map((font) => font.variable)
  .join(" ");

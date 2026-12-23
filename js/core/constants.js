// Numbers shared by the editor and the shader sources (docs/es-modules-migration.md, step 1.3).
export const MAXM = 10; // local masks per photo (components that add to, subtract from or intersect a mask count too)
export const MASK_RES = 768; // raster mask layers are MASK_RES^2 over source uv
export const AREA_PARTS = 64, // shapes in one drawn selection (a mask of type `area`), and points in one shape
  AREA_PTS = 2000,
  AREA_ALL_PTS = 16000, // points in all of a recipe's drawn selections: what can be drawn at once, and kept in localStorage or a sidecar
  AREA_LINK_PTS = 400; // points in all of a recipe's drawn selections that still go in a share link
export const LUT_N = 1024;
export const FILM_W = 5.0; // scene value that maps to display white
export const PIVOT = 0.21716; // scene value of display 18% grey = invFilm(0.18)
export const APP_NAME = 'Vignette'; // the one place the name lives (build.sh puts it in <title> too)
export const REPO_URL = 'https://github.com/boneyland/Vignette-photo-editor';
export const APP_SLUG = APP_NAME.toLowerCase(); // file names people see (exports, zips)
export const LOOK_AMT0 = 70; // a new look lands at 70%: visible, not overpowering

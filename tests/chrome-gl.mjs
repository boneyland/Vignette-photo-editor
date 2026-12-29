// Chromium's WebGL flags for the browser suites and the skills' scripts.
// - SOFTWARE_GL=1 (CI: no GPU, headed under Xvfb): ANGLE on Mesa's llvmpipe, 2-3x faster there than SwiftShader.
// - A machine with a GPU this user can open (a DRM render node, so Linux only): ANGLE on Mesa's OpenGL, the same flags. Headless
//   Google Chrome picks SwiftShader unless --use-angle names another backend.
// - Otherwise SwiftShader, so a machine with no GPU still gets WebGL2.
import fs from 'node:fs';

function hasGpu() {
  try {
    return fs.readdirSync('/dev/dri').some(f => {
      if (!f.startsWith('renderD')) return false;
      try {
        fs.accessSync('/dev/dri/' + f, fs.constants.R_OK | fs.constants.W_OK);
        return true;
      } catch {
        return false;
      }
    });
  } catch {
    return false; // no /dev/dri: no GPU, a container, or not Linux
  }
}

export const CHROME_GL =
  process.env.SOFTWARE_GL === '1' || hasGpu()
    ? ['--use-gl=angle', '--use-angle=gl', '--ignore-gpu-blocklist']
    : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];

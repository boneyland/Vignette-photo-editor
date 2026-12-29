// Chromium's WebGL flags for the browser suites. With SOFTWARE_GL=1 (CI: no GPU, headed under Xvfb) ANGLE runs on Mesa's
// llvmpipe, which is 2-3x faster there than SwiftShader. Otherwise SwiftShader, as before: a machine with no GPU still
// gets WebGL2. Google Chrome uses SwiftShader with these flags even on a machine with a GPU.
export const CHROME_GL =
  process.env.SOFTWARE_GL === '1'
    ? ['--use-gl=angle', '--use-angle=gl', '--ignore-gpu-blocklist']
    : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];

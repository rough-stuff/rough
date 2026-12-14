import terser from '@rollup/plugin-terser';

const terserPlugin = () => terser({
  format: {
    comments: false,
  },
});

export default [
  {
    input: 'bin/index.js',
    output: [
      {
        file: 'bundled/rough.esm.js',
        format: 'esm',
      },
      {
        file: 'bundled/rough.cjs',
        format: 'cjs',
        exports: 'named',
      },
    ],
    plugins: [terserPlugin()],
  },
  {
    input: 'bin/browser.js',
    output: {
      file: 'bundled/rough.js',
      format: 'iife',
      name: 'rough',
      exports: 'default',
    },
    plugins: [terserPlugin()],
  },
  {
    input: 'bin/core.js',
    output: [
      {
        file: 'bundled/core.esm.js',
        format: 'esm',
      },
      {
        file: 'bundled/core.cjs',
        format: 'cjs',
        exports: 'named',
      },
    ],
    plugins: [terserPlugin()],
  },
];

import { defineConfig } from '@pandacss/dev';

import { globalCss } from './theme/global/global';

export default defineConfig({
  preflight: true,

  include: [
    './node_modules/@leather.io/ui/dist-web/**/*.{js,jsx,ts,tsx}',
    './src/**/*.{js,jsx,ts,tsx}',
  ],

  exclude: [],

  prefix: 'leather',

  presets: ['@leather.io/panda-preset'],

  studio: { logo: '💼' },

  jsxFramework: 'react',

  strictTokens: false,

  outdir: 'leather-styles',
  outExtension: 'js',
  minify: true,
  globalCss,
  // the kit's display and large heading styles are uppercase; tome uses sentence case
  theme: {
    extend: {
      textStyles: {
        display: {
          '01': { value: { textTransform: 'none', letterSpacing: '-0.02em' } },
          '02': { value: { textTransform: 'none', letterSpacing: '-0.02em' } },
        },
        heading: {
          '02': { value: { textTransform: 'none', letterSpacing: '-0.01em' } },
          '03': { value: { textTransform: 'none', letterSpacing: '-0.01em' } },
        },
      },
    },
  },
});

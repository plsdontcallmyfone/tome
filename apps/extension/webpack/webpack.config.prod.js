import webpack from 'webpack';
import { CleanWebpackPlugin } from 'clean-webpack-plugin';

import { config } from './webpack.config.base.js';

config.mode = 'production';

config.optimization = {
  ...config.optimization,
  minimize: false,
  moduleIds: 'deterministic',
  splitChunks: {
    maxSize: process.env.TARGET_BROWSER === 'firefox' ? 3500000 : undefined,
    chunks(chunk) {
      return chunk.name === 'index';
    },
    hidePathInfo: false,
    minSize: 10000,
    maxAsyncRequests: Infinity,
    maxInitialRequests: Infinity,
  },
};

config.plugins = [
  ...config.plugins,
  new CleanWebpackPlugin({ verbose: true, dry: false, cleanStaleWebpackAssets: false }),
  new webpack.SourceMapDevToolPlugin({
    // These entry points are excuted in an app's context. If we generate source
    // maps for them, the browser attempts to load them from the inaccessible
    // `chrome-extension://` protocol, throwing console errors. To prevent
    // these, we do not generate source maps for these files. Otherwise, these
    // `SourceMapDevToolPlugin` options emulate the `devtool: source-map` config
    exclude: [/inpage/, /content\-script/, /browser\-polyfill/],
    filename: '[file].map',
  }),
];

config.devtool = false;

export default config;

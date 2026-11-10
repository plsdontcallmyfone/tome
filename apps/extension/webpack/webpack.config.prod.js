import { CleanWebpackPlugin } from 'clean-webpack-plugin';
import webpack from 'webpack';

import { config } from './webpack.config.base.js';

config.mode = 'production';
config.optimization = { ...config.optimization, moduleIds: 'deterministic' };
config.plugins = [
  ...config.plugins,
  new CleanWebpackPlugin({ verbose: false, dry: false, cleanStaleWebpackAssets: false }),
  new webpack.SourceMapDevToolPlugin({ filename: '[file].map' }),
];
config.devtool = false;

export default config;

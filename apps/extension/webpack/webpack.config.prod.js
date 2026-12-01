import { CleanWebpackPlugin } from 'clean-webpack-plugin';

import { config } from './webpack.config.base.js';

config.mode = 'production';
config.optimization = { ...config.optimization, moduleIds: 'deterministic' };
config.plugins = [
  ...config.plugins,
  new CleanWebpackPlugin({ verbose: false, dry: false, cleanStaleWebpackAssets: false }),
];
// no source maps in a production build (the store copy ships without them); the dev build keeps its own
config.devtool = false;

export default config;

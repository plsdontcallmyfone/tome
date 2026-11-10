import { config as baseConfig } from './webpack.config.base.js';

export default {
  ...baseConfig,
  // an extension page cannot eval, so the dev build keeps its source maps inline
  devtool: 'inline-source-map',
  mode: 'development',
};

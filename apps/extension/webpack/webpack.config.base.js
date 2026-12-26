import CopyWebpackPlugin from 'copy-webpack-plugin';
import GenerateJsonPlugin from 'generate-json-webpack-plugin';
import HtmlWebpackPlugin from 'html-webpack-plugin';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import * as url from 'node:url';
import webpack from 'webpack';

import generateManifest from '../scripts/generate-manifest.js';

const __dirname = url.fileURLToPath(new URL('.', import.meta.url));

const ROOT_PATH = path.join(__dirname, '../');
const packageJson = JSON.parse(readFileSync(path.join(ROOT_PATH, 'package.json'), 'utf8'));
const SRC_ROOT_PATH = path.join(ROOT_PATH, 'src');
// TOME_DIST: the checks build a copy pointed at their own test API into a throwaway folder
const DIST_ROOT_PATH = process.env.TOME_DIST
  ? path.resolve(process.env.TOME_DIST)
  : path.join(ROOT_PATH, 'dist');

const IS_DEV = process.env.TOME_ENVIRONMENT === 'development';
const IS_PUBLISHING = !!process.env.IS_PUBLISHING;

// Where tome's API lives: TOME_API is the built-in default, TOME_CONFIG_URL an optional https pointer file
// ({"api": "...", "web": "..."}) the panel reads on start, so a published copy can move servers without an
// upload. Users can also pick a server in Settings. See src/sidepanel/session.ts.
const TOME_API = (process.env.TOME_API ?? 'http://127.0.0.1:12201').replace(/\/$/, '');
const TOME_CONFIG_URL = (process.env.TOME_CONFIG_URL ?? '').trim();
if (TOME_CONFIG_URL && !TOME_CONFIG_URL.startsWith('https://'))
  throw new Error('TOME_CONFIG_URL must be https');

function gitBranch() {
  try {
    return execSync('git rev-parse --abbrev-ref HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString('utf8')
      .trim();
  } catch {
    return ''; // built outside a git checkout
  }
}

// Builds off the main branch get a random last number, so Chrome sees a reload as a new version
const BRANCH_NAME = gitBranch();
const VERSION =
  !BRANCH_NAME || BRANCH_NAME === 'main' || IS_PUBLISHING
    ? packageJson.version
    : `${packageJson.version}.${Math.floor(Math.random() * 1000)}`;

export const config = {
  entry: {
    'tome-background': path.join(SRC_ROOT_PATH, 'background', 'background.ts'),
    sidepanel: path.join(SRC_ROOT_PATH, 'sidepanel', 'index.tsx'),
  },
  output: {
    path: DIST_ROOT_PATH,
    filename: '[name].js',
  },
  resolve: {
    extensions: ['.js', '.ts', '.tsx', '.json'],
    alias: {
      '@shared': path.join(SRC_ROOT_PATH, 'shared'),
      // the shared chat UI (TS source in the monorepo, compiled by the TS rule below)
      '@tome/ui-chat$': path.resolve(ROOT_PATH, '../../packages/ui-chat/src/index.ts'),
      '@tome/vault$': path.resolve(ROOT_PATH, '../../packages/vault/src/index.ts'),
      '@tome/vault/ui$': path.resolve(ROOT_PATH, '../../packages/vault/src/ui.tsx'),
      '@tome/vault/react$': path.resolve(ROOT_PATH, '../../packages/vault/src/react.ts'),
      '@tome/ui-chat/styles.css$': path.resolve(ROOT_PATH, '../../packages/ui-chat/src/styles.css'),
      react: path.resolve(ROOT_PATH, 'node_modules/react'),
      'react-dom': path.resolve(ROOT_PATH, 'node_modules/react-dom'),
    },
  },
  performance: { hints: false },
  optimization: {
    minimize: false,
    usedExports: true,
    splitChunks: false,
    runtimeChunk: false,
  },
  module: {
    rules: [
      {
        test: /\.css$/i,
        use: [
          'style-loader',
          // absolute URLs (/assets/fonts/...) are files copied into dist, not modules
          { loader: 'css-loader', options: { url: { filter: url => !url.startsWith('/') } } },
        ],
      },
      {
        test: /\.(ts|tsx)$/,
        // our own TS, including ../../packages/ui-chat (outside this folder)
        exclude: /node_modules/,
        loader: 'esbuild-loader',
        options: { tsconfigRaw: { compilerOptions: { jsx: 'react-jsx' } }, target: 'es2022' },
      },
    ],
  },
  plugins: [
    new HtmlWebpackPlugin({
      template: path.join(ROOT_PATH, 'public', 'html', 'sidepanel.html'),
      filename: 'sidepanel.html',
      inject: 'body',
      chunks: ['sidepanel'],
      minify: IS_DEV ? false : { removeComments: true, collapseWhitespace: true },
    }),
    new GenerateJsonPlugin('manifest.json', generateManifest(VERSION), undefined, 2),
    new CopyWebpackPlugin({
      patterns: [
        { from: path.join(ROOT_PATH, 'public', 'assets'), to: path.join(DIST_ROOT_PATH, 'assets') },
        // licenses travel with every copy: Leather's MIT notice (LICENSE) and the bundled parts
        { from: path.join(ROOT_PATH, 'LICENSE'), to: DIST_ROOT_PATH },
        { from: path.join(ROOT_PATH, 'THIRD-PARTY-NOTICES'), to: DIST_ROOT_PATH },
      ],
    }),
    // Without TOME_COLLECT=1 the rewards companion is not in the build at all: its files are swapped for
    // stand-ins that collect nothing (collect.off.ts, collect-line.off.tsx, page-capture.off.ts).
    ...(process.env.TOME_COLLECT === '1'
      ? []
      : [
          new webpack.NormalModuleReplacementPlugin(/[\\/]collect$/, r => { r.request = r.request + '.off'; }),
          new webpack.NormalModuleReplacementPlugin(/[\\/]collect-line$/, r => { r.request = r.request + '.off'; }),
          new webpack.NormalModuleReplacementPlugin(/[\\/]page-capture$/, r => { r.request = r.request + '.off'; }),
        ]),
    new webpack.DefinePlugin({
      TOME_API: JSON.stringify(TOME_API),
      TOME_CONFIG_URL: JSON.stringify(TOME_CONFIG_URL),
      // the rewards companion (collect.ts, page-capture.ts) ships only when TOME_COLLECT=1; off, the code is left out
      TOME_COLLECT: JSON.stringify(process.env.TOME_COLLECT === '1'),
    }),
  ],
};

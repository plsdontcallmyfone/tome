import type { Preview } from '@storybook/react';

import '../src/app/index.css';
import { customViewports } from './viewports';

const preview: Preview = {
  parameters: {
    // Deprecated: https://github.com/storybookjs/storybook/blob/next/MIGRATION.md#implicit-actions-can-not-be-used-during-rendering-for-example-in-the-play-function
    // actions: { argTypesRegex: '^on[A-Z].*' },
    backgrounds: {
      default: 'cadre-light-mode',
      values: [
        {
          name: 'cadre-light-mode',
          value: '#FFFFFF',
        },
        {
          name: 'cadre-dark-mode',
          value: '#12100F',
        },
      ],
    },
    controls: {
      matchers: {
        color: /(background|color)$/i,
        date: /Date$/i,
      },
    },
    viewport: {
      viewports: {
        ...customViewports,
      },
    },
    toc: true,
  },
};

export default preview;

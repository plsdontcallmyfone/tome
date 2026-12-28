// Side panel entry: tome's chat next to the page you are on, with browser tools (see app.tsx, tools.ts).
import { createRoot } from 'react-dom/client';

import '@tome/ui-chat/styles.css';

import { setPredictionMarkets } from '@tome/ui-chat';
import { App } from './app';

// the Chrome Web Store allows no prediction markets in an extension; the server refuses them here too
setPredictionMarkets(false);
import './panel.css';

createRoot(document.getElementById('root')!).render(<App />);

// Side panel entry: tome's chat next to the page you are on, with browser tools (see app.tsx, tools.ts).
import { createRoot } from 'react-dom/client';
import '@tome/ui-chat/styles.css';
import './panel.css';
import { App } from './app';

createRoot(document.getElementById('root')!).render(<App />);

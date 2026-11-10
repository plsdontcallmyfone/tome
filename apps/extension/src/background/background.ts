// Service worker. tome lives in the side panel only: the toolbar icon (and its shortcut) opens the
// panel, and the worker turns the page glow off if the panel closes mid-run.
import { initGlow } from './tome/glow';

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
initGlow();

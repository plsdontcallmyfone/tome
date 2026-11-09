/**
 Content script: relays window.ethereum and the Solana Wallet Standard wallet (tome-inpage.js,
 injected in the MAIN world) to the background over chrome.runtime messages.
 https://developer.chrome.com/docs/extensions/mv3/architecture-overview/#contentScripts
 */
import { initRelay } from './relay';

initRelay();

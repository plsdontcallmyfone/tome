/**
 Content script: relays window.cadre and the Solana Wallet Standard wallet (cadre-inpage.js,
 injected in the MAIN world) to the background over chrome.runtime messages.
 https://developer.chrome.com/docs/extensions/mv3/architecture-overview/#contentScripts
 */
import { initCadreRelay } from './cadre-relay';

initCadreRelay();

// Where venue plugins register (venues.ts). One line per plugin; each lane owns only its own line.
// Importing @tome/executor runs this, so every plugin is in place before any request is made.
import { registerVenue } from "./venues.ts";
// 2a Hyperliquid outcome markets
import { hlOutcomes } from "./venues/hl-outcomes.ts"; registerVenue(hlOutcomes);
export { findOutcomes, outcomeDetail, outcomeHistory, OUTCOME_RANGES, settleOutcomePositions, startOutcomeSettleLoop, OUTCOME_EXITS_NOTICE, type OutcomeCard, type OutcomeDetail, type SettledPosition } from "./venues/hl-outcomes.ts";
// 2b Solana mainnet through Jupiter
import { jupiter } from "./venues/jupiter.ts"; registerVenue(jupiter);
export { searchTokens, tokenSafety, jupQuote, jupiterDeps, payOf, fillFromTx, type JupQuote, type JupiterDeps, type PayToken } from "./venues/jupiter.ts";
// 2c EVM (Arbitrum, Base, Ethereum; older testnet positions) through Uniswap
import { uniswap } from "./venues/uniswap.ts"; registerVenue(uniswap);
export { evmQuote, evmTokens, evmNet, evmBalances, evmBuyQuote, evmSellQuote, setEvmEthUsd, ALLOWED_CHAINS as EVM_ALLOWED_CHAINS, EVM_EXITS_NOTICE, type EvmSign, type EvmTx } from "./venues/uniswap.ts";
export { registerVenue };
export { SOL_MINT as SOL_NATIVE_MINT, USDC_MINT as SOL_USDC_MINT } from "@tome/route/jupiter";

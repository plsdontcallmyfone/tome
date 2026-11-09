//! tome mandate: a Solana trading account the USER owns, traded by the user's own agent key.
//! Forked from pearl-sol's mandate (Cadre). What changed for tome:
//! - `swap` is venue-generic: the vault signs a CPI into an allowlisted swap program (Jupiter on
//!   mainnet, Meteora DAMM v2 or a test AMM on devnet), and the program checks balances after it:
//!   input fell by at most `amount_in`, output rose by at least `min_out`, no other vault token
//!   account was passed in, and the vault's token accounts end with no delegate or close authority.
//! - `settle` also pays idea royalties: `royalty_bps` (signed by the user at open, capped by config)
//!   of realized profit above the high-water mark, times the attributed share the attestor reports,
//!   goes to the royalty pool. The attestor posts epoch merkle roots of (payee, amount); payees claim
//!   after a challenge window. The pool can never allocate more than came in.
//!
//! Unchanged rules: only the user can deposit, withdraw (any time, also while paused, revoked,
//! expired or with the kill switch on), change limits, rotate or revoke the agent. The agent key can
//! only call `swap`. Profit base: `pnl = equity + withdrawn + fees paid - deposited`, in SOL.

use anchor_lang::prelude::*;
use anchor_lang::solana_program::{hash::hashv, program::invoke_signed, system_instruction};

pub mod util;
use util::*;

declare_id!("7bpbmne9GuzU56r6Sw1LycGBJBkH2yQH8dzPmM4HBQzh");

pub const CONFIG_SEED: &[u8] = b"mconfig";
pub const MANDATE_SEED: &[u8] = b"mandate";
pub const VAULT_SEED: &[u8] = b"vault";
pub const POOL_SEED: &[u8] = b"royalty";
pub const EPOCH_SEED: &[u8] = b"epoch";
pub const CLAIM_SEED: &[u8] = b"claim";
/// Rent floor of a 0-byte system account; the vault never goes below it.
pub const VAULT_RENT: u64 = 890_880;
pub const MAX_MINTS: usize = 4;
pub const MAX_VENUES: usize = 4;
pub const MAX_PROTOCOL_BPS: u16 = 5_000;
pub const MAX_PERF_BPS: u16 = 5_000;
/// Hard ceiling on what any config can allow for royalties.
pub const HARD_MAX_ROYALTY_BPS: u16 = 5_000;
pub const MAX_PROOF: usize = 32;

pub const SIDE_BUY: u8 = 0;
pub const SIDE_SELL: u8 = 1;

#[program]
pub mod mandate {
    use super::*;

    pub fn init_config(ctx: Context<InitConfig>, p: InitParams) -> Result<()> {
        require!(p.protocol_bps <= MAX_PROTOCOL_BPS, MandateError::BadConfig);
        require!(p.max_royalty_bps <= HARD_MAX_ROYALTY_BPS, MandateError::BadConfig);
        let c = &mut ctx.accounts.config;
        c.admin = ctx.accounts.admin.key();
        c.protocol_bps = p.protocol_bps;
        c.buyback_vault = p.buyback_vault;
        c.attestor = p.attestor;
        c.venues = p.venues;
        c.max_royalty_bps = p.max_royalty_bps;
        c.challenge_secs = p.challenge_secs;
        c.swaps_paused = false;
        c.bump = ctx.bumps.config;
        let pool = &mut ctx.accounts.pool;
        pool.bump = ctx.bumps.pool;
        Ok(())
    }

    /// Admin: every fee, venue, the attestor and the kill switch are editable. Withdrawals are
    /// never affected by anything here, and a mandate's signed terms never change.
    pub fn set_config(ctx: Context<SetConfig>, p: ConfigParams) -> Result<()> {
        let c = &mut ctx.accounts.config;
        if let Some(b) = p.protocol_bps {
            require!(b <= MAX_PROTOCOL_BPS, MandateError::BadConfig);
            c.protocol_bps = b;
        }
        if let Some(v) = p.buyback_vault {
            c.buyback_vault = v;
        }
        if let Some(s) = p.swaps_paused {
            c.swaps_paused = s;
        }
        if let Some(a) = p.attestor {
            c.attestor = a;
        }
        if let Some(v) = p.venues {
            c.venues = v;
        }
        if let Some(r) = p.max_royalty_bps {
            require!(r <= HARD_MAX_ROYALTY_BPS, MandateError::BadConfig);
            c.max_royalty_bps = r;
        }
        if let Some(s) = p.challenge_secs {
            c.challenge_secs = s;
        }
        if let Some(a) = p.admin {
            c.admin = a;
        }
        emit!(ConfigSet { admin: c.admin, protocol_bps: c.protocol_bps, attestor: c.attestor, max_royalty_bps: c.max_royalty_bps, swaps_paused: c.swaps_paused });
        Ok(())
    }

    /// The user opens a trading account for `agent` with `limits` and fee `terms`, and funds the
    /// vault's rent floor plus `deposit` lamports.
    pub fn open(ctx: Context<Open>, mandate_id: u64, agent: Pubkey, fee_to: Pubkey, limits: Limits, terms: Terms, deposit: u64) -> Result<()> {
        limits.check()?;
        require!(terms.perf_fee_bps <= MAX_PERF_BPS, MandateError::BadTerms);
        require!(terms.royalty_bps <= ctx.accounts.config.max_royalty_bps, MandateError::BadTerms);
        require!((terms.perf_fee_bps as u32) + (terms.royalty_bps as u32) <= 10_000, MandateError::BadTerms);
        let m = &mut ctx.accounts.mandate;
        m.user = ctx.accounts.user.key();
        m.agent = agent;
        m.fee_to = fee_to;
        m.mandate_id = mandate_id;
        m.bump = ctx.bumps.mandate;
        m.vault_bump = ctx.bumps.vault;
        m.limits = limits;
        m.terms = terms;
        m.opened_ts = Clock::get()?.unix_timestamp;
        m.window_start = m.opened_ts;
        let vault = ctx.accounts.vault.to_account_info();
        let user = ctx.accounts.user.to_account_info();
        let system = ctx.accounts.system_program.to_account_info();
        let need = VAULT_RENT.saturating_sub(vault.lamports());
        anchor_lang::solana_program::program::invoke(&system_instruction::transfer(user.key, vault.key, need.saturating_add(deposit)), &[user, vault, system])?;
        m.deposited = deposit;
        emit!(Opened { mandate: m.key(), user: m.user, agent, fee_to, mandate_id, deposit, limits: m.limits.clone(), terms: m.terms.clone() });
        Ok(())
    }

    /// The user adds SOL. Only SOL can enter a mandate (the profit base is SOL).
    pub fn deposit(ctx: Context<UserOp>, lamports: u64) -> Result<()> {
        require!(lamports > 0, MandateError::Zero);
        let a = &ctx.accounts;
        anchor_lang::solana_program::program::invoke(
            &system_instruction::transfer(a.user.key, a.vault.key, lamports),
            &[a.user.to_account_info(), a.vault.to_account_info(), a.system_program.to_account_info()],
        )?;
        let m = &mut ctx.accounts.mandate;
        m.deposited = m.deposited.checked_add(lamports).ok_or(MandateError::Overflow)?;
        emit!(Deposited { mandate: m.key(), lamports, equity: equity(&ctx.accounts.vault.to_account_info()) });
        Ok(())
    }

    /// The user takes SOL out. Never blocked: not by pause, revoke, expiry or the kill switch.
    pub fn withdraw_sol(ctx: Context<UserOp>, lamports: u64) -> Result<()> {
        let vault = ctx.accounts.vault.to_account_info();
        require!(lamports > 0 && lamports <= equity(&vault), MandateError::Insufficient);
        let m = &ctx.accounts.mandate;
        let mk = m.key();
        let seeds: &[&[u8]] = &[VAULT_SEED, mk.as_ref(), &[m.vault_bump]];
        invoke_signed(
            &system_instruction::transfer(vault.key, ctx.accounts.user.key, lamports),
            &[vault.clone(), ctx.accounts.user.to_account_info(), ctx.accounts.system_program.to_account_info()],
            &[seeds],
        )?;
        let m = &mut ctx.accounts.mandate;
        m.withdrawn = m.withdrawn.checked_add(lamports).ok_or(MandateError::Overflow)?;
        emit!(Withdrawn { mandate: mk, mint: Pubkey::default(), amount: lamports, equity: equity(&vault) });
        Ok(())
    }

    /// The user takes tokens out of the vault's token account into their own. Never blocked.
    pub fn withdraw_token(ctx: Context<WithdrawToken>, amount: u64) -> Result<()> {
        let a = &ctx.accounts;
        let tp = a.token_program.key();
        require!(is_token_program(&tp), MandateError::BadAccount);
        require_keys_eq!(*a.mint.owner, tp, MandateError::BadAccount);
        require_keys_eq!(a.vault_ata.key(), ata(&a.vault.key(), &a.mint.key(), &tp), MandateError::BadAccount);
        require_keys_eq!(a.user_ata.key(), ata(&a.user.key(), &a.mint.key(), &tp), MandateError::BadAccount);
        require!(amount > 0 && amount <= token_amount(&a.vault_ata)?, MandateError::Insufficient);
        let mk = a.mandate.key();
        let seeds: &[&[u8]] = &[VAULT_SEED, mk.as_ref(), &[a.mandate.vault_bump]];
        ata_create_idempotent(
            &a.associated_token_program,
            &a.user.to_account_info(),
            &a.user_ata,
            &a.user.to_account_info(),
            &a.mint,
            &a.system_program.to_account_info(),
            &a.token_program,
            &[],
        )?;
        let dec = mint_decimals(&a.mint)?;
        transfer_checked(&a.token_program, &a.vault_ata, &a.mint, &a.user_ata, &a.vault.to_account_info(), amount, dec, seeds)?;
        emit!(Withdrawn { mandate: mk, mint: a.mint.key(), amount, equity: equity(&a.vault.to_account_info()) });
        Ok(())
    }

    /// The user replaces the limits (pausing is `limits.paused = true`).
    pub fn set_limits(ctx: Context<UserOnly>, limits: Limits) -> Result<()> {
        limits.check()?;
        let m = &mut ctx.accounts.mandate;
        m.limits = limits;
        emit!(LimitsSet { mandate: m.key(), limits: m.limits.clone() });
        Ok(())
    }

    /// The user rotates the agent key; the old key is dead from this instruction on.
    pub fn set_agent(ctx: Context<UserOnly>, agent: Pubkey) -> Result<()> {
        let m = &mut ctx.accounts.mandate;
        m.agent = agent;
        m.revoked = false;
        emit!(AgentSet { mandate: m.key(), agent });
        Ok(())
    }

    /// The user revokes the agent: no key can swap any more; the account stays the user's.
    pub fn revoke(ctx: Context<UserOnly>) -> Result<()> {
        let m = &mut ctx.accounts.mandate;
        m.revoked = true;
        m.agent = Pubkey::default();
        emit!(Revoked { mandate: m.key() });
        Ok(())
    }

    /// Anyone pays the rent of the vault's token account for an allowed mint (before a buy).
    pub fn add_mint(ctx: Context<AddMint>) -> Result<()> {
        let a = &ctx.accounts;
        let tp = a.token_program.key();
        require!(is_token_program(&tp), MandateError::BadAccount);
        require_keys_eq!(*a.mint.owner, tp, MandateError::BadAccount);
        require!(a.mandate.limits.allows(&a.mint.key()), MandateError::MintNotAllowed);
        require_keys_eq!(a.vault_ata.key(), ata(&a.vault.key(), &a.mint.key(), &tp), MandateError::BadAccount);
        ata_create_idempotent(
            &a.associated_token_program,
            &a.payer.to_account_info(),
            &a.vault_ata,
            &a.vault.to_account_info(),
            &a.mint,
            &a.system_program.to_account_info(),
            &a.token_program,
            &[],
        )
    }

    /// The agent trades through allowlisted venue `venue` (index into `config.venues`).
    /// Buy (side 0): spend at most `amount_in` lamports for at least `min_out` of `mint`.
    /// Sell (side 1): spend at most `amount_in` of `mint` for at least `min_out` lamports.
    /// Remaining accounts: `[venue program, ...the venue instruction's accounts in order]`, with
    /// the vault among them as the signing trader; `ix_data` is the venue instruction's data.
    pub fn swap<'info>(ctx: Context<'_, '_, 'info, 'info, Swap<'info>>, venue: u8, side: u8, amount_in: u64, min_out: u64, ix_data: Vec<u8>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let mk = ctx.accounts.mandate.key();
        let vault = ctx.accounts.vault.to_account_info();
        let mint = ctx.accounts.mint.key();
        let btp = ctx.accounts.base_token_program.key();
        {
            let cfg = &ctx.accounts.config;
            let m = &ctx.accounts.mandate;
            require!(!cfg.swaps_paused, MandateError::SwapsPaused);
            require!(!m.revoked && m.agent != Pubkey::default(), MandateError::Revoked);
            require_keys_eq!(ctx.accounts.agent.key(), m.agent, MandateError::NotAgent);
            require!(!m.limits.paused, MandateError::Paused);
            require!(m.limits.expiry_ts == 0 || now < m.limits.expiry_ts, MandateError::Expired);
            require!((venue as usize) < MAX_VENUES, MandateError::VenueNotAllowed);
            require!(m.limits.venues & (1 << venue) != 0, MandateError::VenueNotAllowed);
            require!(side == SIDE_BUY || side == SIDE_SELL, MandateError::BadSide);
            require!(amount_in > 0 && min_out > 0, MandateError::Zero);
            require!(m.limits.allows(&mint), MandateError::MintNotAllowed);
            require!(is_token_program(&btp) && *ctx.accounts.mint.owner == btp, MandateError::BadAccount);
            require_keys_eq!(ctx.accounts.base_ata.key(), ata(&vault.key(), &mint, &btp), MandateError::BadAccount);
            require_keys_eq!(ctx.accounts.wsol_ata.key(), ata(&vault.key(), &WSOL_MINT, &TOKEN_ID), MandateError::BadAccount);
            let r = ctx.remaining_accounts;
            require!(!r.is_empty(), MandateError::BadAccount);
            let program = *r[0].key;
            require!(program != Pubkey::default() && program == cfg.venues[venue as usize], MandateError::BadVenue);
            // the venue may touch only the two vault token accounts this swap names
            for a in r.iter().skip(1) {
                if is_token_program(a.owner) {
                    if let Some(owner) = token_account_owner(a) {
                        if owner == vault.key() {
                            require!(a.key() == ctx.accounts.base_ata.key() || a.key() == ctx.accounts.wsol_ata.key(), MandateError::ForeignVaultAccount);
                        }
                    }
                }
                require!(a.key() != mk && a.key() != ctx.accounts.config.key(), MandateError::BadAccount);
            }
        }
        let base_ata = ctx.accounts.base_ata.to_account_info();
        let wsol_ata = ctx.accounts.wsol_ata.to_account_info();
        require!(base_ata.owner == &btp && base_ata.data_len() >= 165, MandateError::NoTokenAccount);

        let vault_bump = ctx.accounts.mandate.vault_bump;
        let seeds: &[&[u8]] = &[VAULT_SEED, mk.as_ref(), &[vault_bump]];
        let system = ctx.accounts.system_program.to_account_info();
        let token_program = ctx.accounts.token_program.to_account_info();
        let lamports_before = vault.lamports();
        let base_before = token_amount(&base_ata)?;

        ata_create_idempotent(
            &ctx.accounts.associated_token_program.to_account_info(),
            &vault,
            &wsol_ata,
            &vault,
            &ctx.accounts.wsol_mint.to_account_info(),
            &system,
            &token_program,
            &[seeds],
        )?;
        if side == SIDE_BUY {
            require!(equity(&vault) >= amount_in, MandateError::Insufficient);
            invoke_signed(&system_instruction::transfer(vault.key, wsol_ata.key, amount_in), &[vault.clone(), wsol_ata.clone(), system.clone()], &[seeds])?;
            sync_native(&token_program, &wsol_ata)?;
        }
        let r = ctx.remaining_accounts;
        let metas: Vec<Meta> = r.iter().skip(1).map(|a| (a, a.is_writable, a.is_signer || a.key() == vault.key())).collect();
        call(&r[0], ix_data, &metas[..], &[seeds])?;
        // unwrap everything: the wSOL account closes back into the vault (rent + any SOL)
        close_account(&token_program, &wsol_ata, &vault, &vault, seeds)?;

        let lamports_after = vault.lamports();
        let base_after = token_amount(&base_ata)?;
        require!(token_account_clean(&base_ata)?, MandateError::Accounting);
        let (spent, got) = if side == SIDE_BUY {
            require!(lamports_after <= lamports_before, MandateError::Accounting);
            require!(base_after >= base_before, MandateError::Accounting);
            (lamports_before - lamports_after, base_after - base_before)
        } else {
            require!(base_after <= base_before, MandateError::Accounting);
            require!(lamports_after >= lamports_before, MandateError::Accounting);
            (base_before - base_after, lamports_after - lamports_before)
        };
        require!(spent <= amount_in, MandateError::Overspent);
        require!(got >= min_out, MandateError::MinOut);
        require!(lamports_after >= VAULT_RENT, MandateError::Accounting);

        let sol_value = if side == SIDE_BUY { spent } else { got };
        let m = &mut ctx.accounts.mandate;
        require!(sol_value <= m.limits.max_in_per_trade, MandateError::TradeTooLarge);
        if now >= m.window_start.saturating_add(m.limits.window_secs as i64) {
            m.window_start = now;
            m.window_used = 0;
            m.window_trades = 0;
        }
        m.window_used = m.window_used.checked_add(sol_value).ok_or(MandateError::Overflow)?;
        m.window_trades = m.window_trades.checked_add(1).ok_or(MandateError::Overflow)?;
        require!(m.window_used <= m.limits.window_cap, MandateError::WindowCap);
        require!(m.window_trades <= m.limits.max_trades_per_window, MandateError::TooManyTrades);
        m.trades = m.trades.saturating_add(1);
        m.volume = m.volume.saturating_add(sol_value);
        emit!(MandateSwap { mandate: mk, agent: m.agent, venue, side, mint, amount_in: spent, amount_out: got, equity_after: equity(&vault), slot: Clock::get()?.slot });
        Ok(())
    }

    /// Charge fees on realized SOL profit above the high-water mark, at most once per
    /// `settle_interval_secs`: the performance fee (protocol share to buyback, rest to `fee_to`)
    /// and the idea royalty (`royalty_bps` x `attributed_bps` of the gain, to the royalty pool).
    /// With `attributed_bps = 0` anyone can call it; a nonzero share needs the attestor's signature.
    pub fn settle(ctx: Context<Settle>, attributed_bps: u16) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let cfg = &ctx.accounts.config;
        require!(attributed_bps <= 10_000, MandateError::BadTerms);
        // A mandate that owes royalties settles only with the attestor's signature, even at 0 attributed:
        // otherwise anyone (the owner included) could settle at 0 first, move the high-water mark and
        // erase the royalty on that gain. Mandates with no royalty rate stay permissionless.
        if attributed_bps > 0 || ctx.accounts.mandate.terms.royalty_bps > 0 {
            let att = ctx.accounts.attestor.as_ref().ok_or(MandateError::Unauthorized)?;
            require!(att.is_signer && att.key() == cfg.attestor, MandateError::Unauthorized);
        }
        require_keys_eq!(ctx.accounts.buyback_vault.key(), cfg.buyback_vault, MandateError::BadAccount);
        require_keys_eq!(ctx.accounts.fee_to.key(), ctx.accounts.mandate.fee_to, MandateError::BadAccount);
        let m = &ctx.accounts.mandate;
        require!(m.last_settle == 0 || now >= m.last_settle.saturating_add(m.terms.settle_interval_secs as i64), MandateError::TooSoon);
        let vault = ctx.accounts.vault.to_account_info();
        let eq = equity(&vault);
        let pnl = pnl_of(eq, m);
        let (fee, proto, royalty) = if pnl > m.hwm {
            let gain = (pnl - m.hwm) as u128;
            let fee = (gain * m.terms.perf_fee_bps as u128) / 10_000;
            let royalty = (gain * m.terms.royalty_bps as u128 * attributed_bps as u128) / 100_000_000;
            let total = (fee + royalty).min(eq as u128);
            let fee = fee.min(total) as u64;
            let royalty = (total as u64).saturating_sub(fee);
            let proto = ((fee as u128 * cfg.protocol_bps as u128) / 10_000) as u64;
            (fee, proto, royalty)
        } else {
            (0, 0, 0)
        };
        let mk = m.key();
        let seeds: &[&[u8]] = &[VAULT_SEED, mk.as_ref(), &[m.vault_bump]];
        let system = ctx.accounts.system_program.to_account_info();
        if proto > 0 {
            invoke_signed(&system_instruction::transfer(vault.key, ctx.accounts.buyback_vault.key, proto), &[vault.clone(), ctx.accounts.buyback_vault.to_account_info(), system.clone()], &[seeds])?;
        }
        if fee > proto {
            invoke_signed(&system_instruction::transfer(vault.key, ctx.accounts.fee_to.key, fee - proto), &[vault.clone(), ctx.accounts.fee_to.to_account_info(), system.clone()], &[seeds])?;
        }
        if royalty > 0 {
            let pool = ctx.accounts.pool.to_account_info();
            invoke_signed(&system_instruction::transfer(vault.key, pool.key, royalty), &[vault.clone(), pool, system.clone()], &[seeds])?;
            let p = &mut ctx.accounts.pool;
            p.total_in = p.total_in.checked_add(royalty).ok_or(MandateError::Overflow)?;
        }
        let m = &mut ctx.accounts.mandate;
        m.fees_agent = m.fees_agent.saturating_add(fee - proto);
        m.fees_protocol = m.fees_protocol.saturating_add(proto);
        m.fees_royalty = m.fees_royalty.saturating_add(royalty);
        // fees count back into pnl, so the new mark is the old pnl
        if pnl > m.hwm {
            m.hwm = pnl;
        }
        m.last_settle = now;
        emit!(Settled { mandate: mk, pnl, hwm: m.hwm, fee_agent: fee - proto, fee_protocol: proto, royalty, attributed_bps, equity_after: equity(&vault) });
        Ok(())
    }

    /// Attestor: allocate `total` lamports of the pool to the payees committed in `root`
    /// (leaves = sha256(epoch_id, index, payee, amount)). Never more than is unallocated.
    pub fn post_epoch(ctx: Context<PostEpoch>, epoch_id: u64, root: [u8; 32], total: u64) -> Result<()> {
        require_keys_eq!(ctx.accounts.attestor.key(), ctx.accounts.config.attestor, MandateError::Unauthorized);
        let p = &mut ctx.accounts.pool;
        require!(epoch_id == p.next_epoch, MandateError::BadEpoch);
        require!(total > 0 && total <= p.total_in.saturating_sub(p.total_allocated), MandateError::OverAllocated);
        p.total_allocated += total;
        p.next_epoch += 1;
        let e = &mut ctx.accounts.epoch;
        e.id = epoch_id;
        e.root = root;
        e.total = total;
        e.posted_ts = Clock::get()?.unix_timestamp;
        e.claim_after_ts = e.posted_ts.saturating_add(ctx.accounts.config.challenge_secs as i64);
        e.bump = ctx.bumps.epoch;
        emit!(EpochPosted { epoch: epoch_id, root, total, claim_after_ts: e.claim_after_ts });
        Ok(())
    }

    /// Admin, during the challenge window only: replace a wrong root (and total).
    pub fn replace_epoch(ctx: Context<ReplaceEpoch>, root: [u8; 32], total: u64) -> Result<()> {
        let e = &mut ctx.accounts.epoch;
        require!(Clock::get()?.unix_timestamp < e.claim_after_ts, MandateError::WindowClosed);
        let p = &mut ctx.accounts.pool;
        let alloc = p.total_allocated - e.total;
        require!(total <= p.total_in.saturating_sub(alloc), MandateError::OverAllocated);
        p.total_allocated = alloc + total;
        e.root = root;
        e.total = total;
        emit!(EpochPosted { epoch: e.id, root, total, claim_after_ts: e.claim_after_ts });
        Ok(())
    }

    /// Anyone submits a payee's proof after the challenge window; the payee receives `amount`.
    pub fn claim(ctx: Context<Claim>, epoch_id: u64, index: u32, amount: u64, proof: Vec<[u8; 32]>) -> Result<()> {
        require!(proof.len() <= MAX_PROOF, MandateError::BadProof);
        let e = &mut ctx.accounts.epoch;
        require!(Clock::get()?.unix_timestamp >= e.claim_after_ts, MandateError::WindowOpen);
        let leaf = leaf_hash(epoch_id, index, &ctx.accounts.payee.key(), amount);
        require!(verify_proof(leaf, &proof, e.root), MandateError::BadProof);
        require!(e.claimed.checked_add(amount).ok_or(MandateError::Overflow)? <= e.total, MandateError::OverAllocated);
        e.claimed += amount;
        let pool = ctx.accounts.pool.to_account_info();
        let rent_floor = Rent::get()?.minimum_balance(pool.data_len());
        require!(pool.lamports().saturating_sub(amount) >= rent_floor, MandateError::Insufficient);
        **pool.try_borrow_mut_lamports()? -= amount;
        **ctx.accounts.payee.to_account_info().try_borrow_mut_lamports()? += amount;
        let p = &mut ctx.accounts.pool;
        p.total_claimed = p.total_claimed.saturating_add(amount);
        let r = &mut ctx.accounts.receipt;
        r.bump = ctx.bumps.receipt;
        emit!(Claimed { epoch: epoch_id, index, payee: ctx.accounts.payee.key(), amount });
        Ok(())
    }
}

pub fn leaf_hash(epoch_id: u64, index: u32, payee: &Pubkey, amount: u64) -> [u8; 32] {
    hashv(&[b"tome-royalty", &epoch_id.to_le_bytes(), &index.to_le_bytes(), payee.as_ref(), &amount.to_le_bytes()]).to_bytes()
}

/// Sorted-pair sha256 merkle proof.
pub fn verify_proof(leaf: [u8; 32], proof: &[[u8; 32]], root: [u8; 32]) -> bool {
    let mut h = leaf;
    for p in proof {
        h = if h <= *p { hashv(&[&h, p]).to_bytes() } else { hashv(&[p, &h]).to_bytes() };
    }
    h == root
}

/// The vault's SOL above its rent floor.
pub fn equity(vault: &AccountInfo) -> u64 {
    vault.lamports().saturating_sub(VAULT_RENT)
}

/// Realized SOL PnL: equity + withdrawn + fees paid - deposited.
pub fn pnl_of(equity: u64, m: &Mandate) -> i64 {
    let v = equity as i128 + m.withdrawn as i128 + m.fees_agent as i128 + m.fees_protocol as i128 + m.fees_royalty as i128 - m.deposited as i128;
    v.clamp(i64::MIN as i128, i64::MAX as i128) as i64
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug, PartialEq, Eq, InitSpace)]
pub struct Limits {
    /// Bit i = config.venues[i] allowed.
    pub venues: u8,
    /// true: any mint; false: only `mints[..n_mints]`.
    pub any_mint: bool,
    pub n_mints: u8,
    pub mints: [Pubkey; MAX_MINTS],
    /// Largest trade, in lamports of SOL (a sell is valued at what it returned).
    pub max_in_per_trade: u64,
    /// SOL traded per window and trades per window.
    pub window_cap: u64,
    pub window_secs: u32,
    pub max_trades_per_window: u16,
    /// 0 = no expiry.
    pub expiry_ts: i64,
    pub paused: bool,
}

impl Limits {
    pub fn check(&self) -> Result<()> {
        require!(self.n_mints as usize <= MAX_MINTS, MandateError::BadLimits);
        require!(self.any_mint || self.n_mints > 0, MandateError::BadLimits);
        require!(self.window_secs > 0, MandateError::BadLimits);
        Ok(())
    }
    pub fn allows(&self, mint: &Pubkey) -> bool {
        *mint != WSOL_MINT && (self.any_mint || self.mints[..self.n_mints as usize].contains(mint))
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug, PartialEq, Eq, InitSpace)]
pub struct Terms {
    /// Share of realized profit above the high-water mark for the agent's `fee_to`.
    pub perf_fee_bps: u16,
    /// Most of that profit that can go to idea authors (times the attributed share).
    pub royalty_bps: u16,
    pub settle_interval_secs: u32,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct InitParams {
    pub protocol_bps: u16,
    pub buyback_vault: Pubkey,
    pub attestor: Pubkey,
    pub venues: [Pubkey; MAX_VENUES],
    pub max_royalty_bps: u16,
    pub challenge_secs: u32,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug, Default)]
pub struct ConfigParams {
    pub protocol_bps: Option<u16>,
    pub buyback_vault: Option<Pubkey>,
    pub swaps_paused: Option<bool>,
    pub attestor: Option<Pubkey>,
    pub venues: Option<[Pubkey; MAX_VENUES]>,
    pub max_royalty_bps: Option<u16>,
    pub challenge_secs: Option<u32>,
    pub admin: Option<Pubkey>,
}

#[account]
#[derive(InitSpace)]
pub struct MConfig {
    pub admin: Pubkey,
    pub protocol_bps: u16,
    pub buyback_vault: Pubkey,
    pub attestor: Pubkey,
    pub venues: [Pubkey; MAX_VENUES],
    pub max_royalty_bps: u16,
    pub challenge_secs: u32,
    /// Global kill switch: stops every swap; deposits, withdrawals and settles still work.
    pub swaps_paused: bool,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct Mandate {
    pub user: Pubkey,
    pub agent: Pubkey,
    pub fee_to: Pubkey,
    pub mandate_id: u64,
    pub bump: u8,
    pub vault_bump: u8,
    pub revoked: bool,
    pub limits: Limits,
    pub terms: Terms,
    pub opened_ts: i64,
    pub window_start: i64,
    pub window_used: u64,
    pub window_trades: u16,
    pub deposited: u64,
    pub withdrawn: u64,
    pub fees_agent: u64,
    pub fees_protocol: u64,
    pub fees_royalty: u64,
    pub hwm: i64,
    pub last_settle: i64,
    pub trades: u64,
    pub volume: u64,
}

#[account]
#[derive(InitSpace)]
pub struct RoyaltyPool {
    pub total_in: u64,
    pub total_allocated: u64,
    pub total_claimed: u64,
    pub next_epoch: u64,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct Epoch {
    pub id: u64,
    pub root: [u8; 32],
    pub total: u64,
    pub claimed: u64,
    pub posted_ts: i64,
    pub claim_after_ts: i64,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct ClaimReceipt {
    pub bump: u8,
}

#[derive(Accounts)]
pub struct InitConfig<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(init, payer = admin, space = 8 + MConfig::INIT_SPACE, seeds = [CONFIG_SEED], bump)]
    pub config: Account<'info, MConfig>,
    #[account(init, payer = admin, space = 8 + RoyaltyPool::INIT_SPACE, seeds = [POOL_SEED], bump)]
    pub pool: Account<'info, RoyaltyPool>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct SetConfig<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ MandateError::Unauthorized)]
    pub config: Account<'info, MConfig>,
}

#[derive(Accounts)]
#[instruction(mandate_id: u64)]
pub struct Open<'info> {
    #[account(mut)]
    pub user: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, MConfig>>,
    #[account(init, payer = user, space = 8 + Mandate::INIT_SPACE, seeds = [MANDATE_SEED, user.key().as_ref(), &mandate_id.to_le_bytes()], bump)]
    pub mandate: Box<Account<'info, Mandate>>,
    #[account(mut, seeds = [VAULT_SEED, mandate.key().as_ref()], bump)]
    pub vault: SystemAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct UserOp<'info> {
    #[account(mut)]
    pub user: Signer<'info>,
    #[account(mut, seeds = [MANDATE_SEED, user.key().as_ref(), &mandate.mandate_id.to_le_bytes()], bump = mandate.bump, has_one = user @ MandateError::Unauthorized)]
    pub mandate: Box<Account<'info, Mandate>>,
    #[account(mut, seeds = [VAULT_SEED, mandate.key().as_ref()], bump = mandate.vault_bump)]
    pub vault: SystemAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct UserOnly<'info> {
    pub user: Signer<'info>,
    #[account(mut, seeds = [MANDATE_SEED, user.key().as_ref(), &mandate.mandate_id.to_le_bytes()], bump = mandate.bump, has_one = user @ MandateError::Unauthorized)]
    pub mandate: Box<Account<'info, Mandate>>,
}

#[derive(Accounts)]
pub struct WithdrawToken<'info> {
    #[account(mut)]
    pub user: Signer<'info>,
    #[account(seeds = [MANDATE_SEED, user.key().as_ref(), &mandate.mandate_id.to_le_bytes()], bump = mandate.bump, has_one = user @ MandateError::Unauthorized)]
    pub mandate: Box<Account<'info, Mandate>>,
    #[account(mut, seeds = [VAULT_SEED, mandate.key().as_ref()], bump = mandate.vault_bump)]
    pub vault: SystemAccount<'info>,
    /// CHECK: owner = token_program (checked).
    pub mint: UncheckedAccount<'info>,
    /// CHECK: = ATA(vault, mint) (checked).
    #[account(mut)]
    pub vault_ata: UncheckedAccount<'info>,
    /// CHECK: = ATA(user, mint) (checked), created if missing.
    #[account(mut)]
    pub user_ata: UncheckedAccount<'info>,
    /// CHECK: SPL Token or Token-2022 (checked).
    pub token_program: UncheckedAccount<'info>,
    /// CHECK: address.
    #[account(address = ATA_ID)]
    pub associated_token_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct AddMint<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    pub mandate: Box<Account<'info, Mandate>>,
    #[account(seeds = [VAULT_SEED, mandate.key().as_ref()], bump = mandate.vault_bump)]
    pub vault: SystemAccount<'info>,
    /// CHECK: owner = token_program (checked).
    pub mint: UncheckedAccount<'info>,
    /// CHECK: = ATA(vault, mint) (checked).
    #[account(mut)]
    pub vault_ata: UncheckedAccount<'info>,
    /// CHECK: SPL Token or Token-2022 (checked).
    pub token_program: UncheckedAccount<'info>,
    /// CHECK: address.
    #[account(address = ATA_ID)]
    pub associated_token_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Swap<'info> {
    pub agent: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, MConfig>>,
    #[account(mut, seeds = [MANDATE_SEED, mandate.user.as_ref(), &mandate.mandate_id.to_le_bytes()], bump = mandate.bump)]
    pub mandate: Box<Account<'info, Mandate>>,
    #[account(mut, seeds = [VAULT_SEED, mandate.key().as_ref()], bump = mandate.vault_bump)]
    pub vault: SystemAccount<'info>,
    /// CHECK: owner = base_token_program (checked).
    pub mint: UncheckedAccount<'info>,
    /// CHECK: = ATA(vault, mint) (checked), must exist (add_mint).
    #[account(mut)]
    pub base_ata: UncheckedAccount<'info>,
    /// CHECK: = ATA(vault, wSOL) (checked); created and closed inside the swap.
    #[account(mut)]
    pub wsol_ata: UncheckedAccount<'info>,
    /// CHECK: address.
    #[account(address = WSOL_MINT)]
    pub wsol_mint: UncheckedAccount<'info>,
    /// CHECK: SPL Token or Token-2022 (checked).
    pub base_token_program: UncheckedAccount<'info>,
    /// CHECK: address (wSOL is SPL Token).
    #[account(address = TOKEN_ID)]
    pub token_program: UncheckedAccount<'info>,
    /// CHECK: address.
    #[account(address = ATA_ID)]
    pub associated_token_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Settle<'info> {
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, MConfig>>,
    #[account(mut, seeds = [MANDATE_SEED, mandate.user.as_ref(), &mandate.mandate_id.to_le_bytes()], bump = mandate.bump)]
    pub mandate: Box<Account<'info, Mandate>>,
    #[account(mut, seeds = [VAULT_SEED, mandate.key().as_ref()], bump = mandate.vault_bump)]
    pub vault: SystemAccount<'info>,
    #[account(mut, seeds = [POOL_SEED], bump = pool.bump)]
    pub pool: Box<Account<'info, RoyaltyPool>>,
    /// CHECK: = config.buyback_vault (checked).
    #[account(mut)]
    pub buyback_vault: UncheckedAccount<'info>,
    /// CHECK: = mandate.fee_to (checked).
    #[account(mut)]
    pub fee_to: UncheckedAccount<'info>,
    /// Required (and must sign) only when attributed_bps > 0.
    pub attestor: Option<Signer<'info>>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(epoch_id: u64)]
pub struct PostEpoch<'info> {
    #[account(mut)]
    pub attestor: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, MConfig>>,
    #[account(mut, seeds = [POOL_SEED], bump = pool.bump)]
    pub pool: Box<Account<'info, RoyaltyPool>>,
    #[account(init, payer = attestor, space = 8 + Epoch::INIT_SPACE, seeds = [EPOCH_SEED, &epoch_id.to_le_bytes()], bump)]
    pub epoch: Box<Account<'info, Epoch>>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ReplaceEpoch<'info> {
    pub admin: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ MandateError::Unauthorized)]
    pub config: Box<Account<'info, MConfig>>,
    #[account(mut, seeds = [POOL_SEED], bump = pool.bump)]
    pub pool: Box<Account<'info, RoyaltyPool>>,
    #[account(mut, seeds = [EPOCH_SEED, &epoch.id.to_le_bytes()], bump = epoch.bump)]
    pub epoch: Box<Account<'info, Epoch>>,
}

#[derive(Accounts)]
#[instruction(epoch_id: u64, index: u32)]
pub struct Claim<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut, seeds = [POOL_SEED], bump = pool.bump)]
    pub pool: Box<Account<'info, RoyaltyPool>>,
    #[account(mut, seeds = [EPOCH_SEED, &epoch_id.to_le_bytes()], bump = epoch.bump)]
    pub epoch: Box<Account<'info, Epoch>>,
    /// One receipt per (epoch, index): a second claim fails at init.
    #[account(init, payer = payer, space = 8 + ClaimReceipt::INIT_SPACE, seeds = [CLAIM_SEED, &epoch_id.to_le_bytes(), &index.to_le_bytes()], bump)]
    pub receipt: Box<Account<'info, ClaimReceipt>>,
    /// CHECK: the leaf commits to this key; it only receives lamports.
    #[account(mut)]
    pub payee: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[event]
pub struct ConfigSet {
    pub admin: Pubkey,
    pub protocol_bps: u16,
    pub attestor: Pubkey,
    pub max_royalty_bps: u16,
    pub swaps_paused: bool,
}
#[event]
pub struct Opened {
    pub mandate: Pubkey,
    pub user: Pubkey,
    pub agent: Pubkey,
    pub fee_to: Pubkey,
    pub mandate_id: u64,
    pub deposit: u64,
    pub limits: Limits,
    pub terms: Terms,
}
#[event]
pub struct Deposited {
    pub mandate: Pubkey,
    pub lamports: u64,
    pub equity: u64,
}
#[event]
pub struct Withdrawn {
    pub mandate: Pubkey,
    /// default (all zero) = SOL
    pub mint: Pubkey,
    pub amount: u64,
    pub equity: u64,
}
#[event]
pub struct LimitsSet {
    pub mandate: Pubkey,
    pub limits: Limits,
}
#[event]
pub struct AgentSet {
    pub mandate: Pubkey,
    pub agent: Pubkey,
}
#[event]
pub struct Revoked {
    pub mandate: Pubkey,
}
#[event]
pub struct MandateSwap {
    pub mandate: Pubkey,
    pub agent: Pubkey,
    pub venue: u8,
    pub side: u8,
    pub mint: Pubkey,
    pub amount_in: u64,
    pub amount_out: u64,
    pub equity_after: u64,
    pub slot: u64,
}
#[event]
pub struct Settled {
    pub mandate: Pubkey,
    pub pnl: i64,
    pub hwm: i64,
    pub fee_agent: u64,
    pub fee_protocol: u64,
    pub royalty: u64,
    pub attributed_bps: u16,
    pub equity_after: u64,
}
#[event]
pub struct EpochPosted {
    pub epoch: u64,
    pub root: [u8; 32],
    pub total: u64,
    pub claim_after_ts: i64,
}
#[event]
pub struct Claimed {
    pub epoch: u64,
    pub index: u32,
    pub payee: Pubkey,
    pub amount: u64,
}

#[error_code]
pub enum MandateError {
    #[msg("not authorized")]
    Unauthorized,
    #[msg("bad config value")]
    BadConfig,
    #[msg("bad limits")]
    BadLimits,
    #[msg("bad terms")]
    BadTerms,
    #[msg("bad account")]
    BadAccount,
    #[msg("amount is zero")]
    Zero,
    #[msg("arithmetic overflow")]
    Overflow,
    #[msg("not enough in the vault")]
    Insufficient,
    #[msg("swaps are paused by the global kill switch")]
    SwapsPaused,
    #[msg("the agent was revoked")]
    Revoked,
    #[msg("signer is not this mandate's agent")]
    NotAgent,
    #[msg("the user paused this mandate")]
    Paused,
    #[msg("the mandate expired")]
    Expired,
    #[msg("venue not allowed by the limits")]
    VenueNotAllowed,
    #[msg("venue program is not the allowlisted one")]
    BadVenue,
    #[msg("side must be 0 (buy) or 1 (sell)")]
    BadSide,
    #[msg("mint not allowed by the limits")]
    MintNotAllowed,
    #[msg("trade larger than the limits allow")]
    TradeTooLarge,
    #[msg("window cap reached")]
    WindowCap,
    #[msg("too many trades in this window")]
    TooManyTrades,
    #[msg("the vault's token account for this mint does not exist (add_mint first)")]
    NoTokenAccount,
    #[msg("trade moved more than amount_in")]
    Overspent,
    #[msg("trade returned less than min_out")]
    MinOut,
    #[msg("a balance moved the wrong way")]
    Accounting,
    #[msg("settle interval not reached")]
    TooSoon,
    #[msg("the swap passed a vault token account it does not name")]
    ForeignVaultAccount,
    #[msg("epochs must be posted in order")]
    BadEpoch,
    #[msg("more than the pool has unallocated")]
    OverAllocated,
    #[msg("the challenge window has closed")]
    WindowClosed,
    #[msg("claims open after the challenge window")]
    WindowOpen,
    #[msg("bad merkle proof")]
    BadProof,
}

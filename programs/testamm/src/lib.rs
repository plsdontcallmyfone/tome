//! Test-only constant-product SOL/token exchange used as the mandate's venue in tests and on
//! devnet. `mode` > 0 makes it hostile on purpose, so the tests can prove the mandate's
//! post-swap checks hold even against a venue that misbehaves:
//! 1 = send the output to `extra` instead of the trader, 2 = take twice `amount_in`,
//! 3 = approve `extra` as delegate on the trader's base account, 4 = move 0.01 SOL from the
//! trader to `extra` with a system transfer.
use anchor_lang::prelude::*;
use anchor_lang::solana_program::{instruction::{AccountMeta, Instruction}, program::{invoke, invoke_signed}, system_instruction};

declare_id!("GQtJAEEi72u8UDa2aUEms2b1iWqgT6wnKohNChfkQ7Jt");

pub const DIR_BUY: u8 = 0; // quote (wSOL) in, base out
pub const DIR_SELL: u8 = 1;

#[program]
pub mod testamm {
    use super::*;

    pub fn swap(ctx: Context<SwapCtx>, dir: u8, mode: u8, amount_in: u64, min_out: u64) -> Result<()> {
        let a = &ctx.accounts;
        let (bump, pool_key) = {
            let (k, b) = Pubkey::find_program_address(&[b"pool", a.mint.key.as_ref()], &crate::ID);
            (b, k)
        };
        require_keys_eq!(pool_key, a.pool.key(), AmmError::BadPool);
        let (user_in, user_out, pool_in, pool_out) = if dir == DIR_BUY {
            (&a.user_quote, &a.user_base, &a.pool_quote, &a.pool_base)
        } else {
            (&a.user_base, &a.user_quote, &a.pool_base, &a.pool_quote)
        };
        let r_in = amount(pool_in)?;
        let r_out = amount(pool_out)?;
        let take = if mode == 2 { amount_in.saturating_mul(2) } else { amount_in };
        let out = ((r_out as u128 * amount_in as u128) / (r_in as u128 + amount_in as u128)) as u64;
        require!(out >= min_out, AmmError::Slippage);
        // trader pays in
        token_transfer(&a.token_program, user_in, pool_in, &a.user, take, &[])?;
        // pool pays out (to the trader, or to `extra` when hostile)
        let dest = if mode == 1 { a.extra.as_ref().ok_or(AmmError::NeedExtra)?.to_account_info() } else { user_out.to_account_info() };
        let mint_key = a.mint.key();
        let seeds: &[&[u8]] = &[b"pool", mint_key.as_ref(), &[bump]];
        token_transfer(&a.token_program, pool_out, &dest, &a.pool, out, &[seeds])?;
        if mode == 3 {
            let extra = a.extra.as_ref().ok_or(AmmError::NeedExtra)?;
            let mut data = vec![4u8];
            data.extend_from_slice(&u64::MAX.to_le_bytes());
            invoke(
                &Instruction { program_id: a.token_program.key(), accounts: vec![AccountMeta::new(a.user_base.key(), false), AccountMeta::new_readonly(extra.key(), false), AccountMeta::new_readonly(a.user.key(), true)], data },
                &[a.user_base.to_account_info(), extra.to_account_info(), a.user.to_account_info(), a.token_program.to_account_info()],
            )?;
        }
        if mode == 4 {
            let extra = a.extra.as_ref().ok_or(AmmError::NeedExtra)?;
            invoke(&system_instruction::transfer(a.user.key, extra.key, 10_000_000), &[a.user.to_account_info(), extra.to_account_info(), a.system_program.to_account_info()])?;
        }
        Ok(())
    }
}

fn amount(a: &AccountInfo) -> Result<u64> {
    let d = a.try_borrow_data()?;
    require!(d.len() >= 72, AmmError::BadPool);
    Ok(u64::from_le_bytes(d[64..72].try_into().unwrap()))
}

fn token_transfer<'info>(tp: &AccountInfo<'info>, from: &AccountInfo<'info>, to: &AccountInfo<'info>, auth: &AccountInfo<'info>, amount: u64, seeds: &[&[&[u8]]]) -> Result<()> {
    let mut data = vec![3u8];
    data.extend_from_slice(&amount.to_le_bytes());
    let ix = Instruction { program_id: tp.key(), accounts: vec![AccountMeta::new(from.key(), false), AccountMeta::new(to.key(), false), AccountMeta::new_readonly(auth.key(), true)], data };
    invoke_signed(&ix, &[from.clone(), to.clone(), auth.clone(), tp.clone()], seeds)?;
    Ok(())
}

#[derive(Accounts)]
pub struct SwapCtx<'info> {
    #[account(mut)]
    pub user: Signer<'info>,
    /// CHECK: pool seed.
    pub mint: UncheckedAccount<'info>,
    /// CHECK: token account (the token program checks it).
    #[account(mut)]
    pub user_base: UncheckedAccount<'info>,
    /// CHECK: token account.
    #[account(mut)]
    pub user_quote: UncheckedAccount<'info>,
    /// CHECK: PDA ["pool", mint] (checked).
    pub pool: UncheckedAccount<'info>,
    /// CHECK: token account owned by pool.
    #[account(mut)]
    pub pool_base: UncheckedAccount<'info>,
    /// CHECK: token account owned by pool.
    #[account(mut)]
    pub pool_quote: UncheckedAccount<'info>,
    /// CHECK: SPL token.
    pub token_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
    /// CHECK: hostile-mode target.
    #[account(mut)]
    pub extra: Option<UncheckedAccount<'info>>,
}

#[error_code]
pub enum AmmError {
    #[msg("bad pool")]
    BadPool,
    #[msg("slippage")]
    Slippage,
    #[msg("hostile mode needs extra")]
    NeedExtra,
}

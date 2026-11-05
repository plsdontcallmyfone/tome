//! Token and CPI helpers for the tome mandate program (from pearl-sol's mandate pump.rs, with the
//! PumpSwap-specific pieces removed).

use anchor_lang::prelude::*;
use anchor_lang::solana_program::{
    instruction::{AccountMeta, Instruction},
    program::invoke_signed,
    pubkey,
};

use crate::MandateError;

pub const WSOL_MINT: Pubkey = pubkey!("So11111111111111111111111111111111111111112");
pub const TOKEN_ID: Pubkey = pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
pub const TOKEN_2022_ID: Pubkey = pubkey!("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
pub const ATA_ID: Pubkey = pubkey!("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");



/// (account, writable, signer)
pub type Meta<'a, 'info> = (&'a AccountInfo<'info>, bool, bool);

pub fn call<'info>(program: &AccountInfo<'info>, data: Vec<u8>, metas: &[Meta<'_, 'info>], seeds: &[&[&[u8]]]) -> Result<()> {
    let ix = Instruction {
        program_id: *program.key,
        accounts: metas
            .iter()
            .map(|(a, w, s)| if *w { AccountMeta::new(*a.key, *s) } else { AccountMeta::new_readonly(*a.key, *s) })
            .collect(),
        data,
    };
    let mut infos: Vec<AccountInfo<'info>> = metas.iter().map(|(a, _, _)| (*a).clone()).collect();
    infos.push(program.clone());
    invoke_signed(&ix, &infos, seeds)?;
    Ok(())
}

pub fn ata(owner: &Pubkey, mint: &Pubkey, token_program: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[owner.as_ref(), token_program.as_ref(), mint.as_ref()], &ATA_ID).0
}

fn u64_at(d: &[u8], o: usize) -> u64 {
    d.get(o..o + 8).map(|b| u64::from_le_bytes(b.try_into().unwrap())).unwrap_or(0)
}

/// SPL Token and Token-2022 accounts share the base layout: amount at 64.
pub fn token_amount(a: &AccountInfo) -> Result<u64> {
    let d = a.try_borrow_data()?;
    require!(d.len() >= 72, MandateError::BadAccount);
    Ok(u64_at(&d, 64))
}

/// Amount of a token account that may not exist yet (0 if empty / uninitialized).
pub fn token_amount_or_zero(a: &AccountInfo) -> u64 {
    a.try_borrow_data().map(|d| if d.len() >= 72 { u64_at(&d, 64) } else { 0 }).unwrap_or(0)
}

/// Mint decimals (SPL and Token-2022 base layout: decimals at 44).
pub fn mint_decimals(a: &AccountInfo) -> Result<u8> {
    let d = a.try_borrow_data()?;
    require!(d.len() >= 82, MandateError::BadAccount);
    Ok(d[44])
}

/// Fee-free constant-product output: `out = r_out * x / (r_in + x)`.
pub fn ata_create_idempotent<'info>(
    ata_program: &AccountInfo<'info>,
    payer: &AccountInfo<'info>,
    account: &AccountInfo<'info>,
    owner: &AccountInfo<'info>,
    mint: &AccountInfo<'info>,
    system: &AccountInfo<'info>,
    token_program: &AccountInfo<'info>,
    seeds: &[&[&[u8]]],
) -> Result<()> {
    call(
        ata_program,
        vec![1],
        &[(payer, true, true), (account, true, false), (owner, false, false), (mint, false, false), (system, false, false), (token_program, false, false)],
        seeds,
    )
}

pub fn sync_native<'info>(token_program: &AccountInfo<'info>, account: &AccountInfo<'info>) -> Result<()> {
    call(token_program, vec![17], &[(account, true, false)], &[])
}

/// SPL Token CloseAccount (9): all lamports (rent + wrapped SOL) to `dest`.
pub fn close_account<'info>(
    token_program: &AccountInfo<'info>,
    account: &AccountInfo<'info>,
    dest: &AccountInfo<'info>,
    owner: &AccountInfo<'info>,
    seeds: &[&[u8]],
) -> Result<()> {
    call(token_program, vec![9], &[(account, true, false), (dest, true, false), (owner, false, true)], &[seeds])
}

/// TransferChecked (12), SPL Token and Token-2022.
#[allow(clippy::too_many_arguments)]
pub fn transfer_checked<'info>(
    token_program: &AccountInfo<'info>,
    from: &AccountInfo<'info>,
    mint: &AccountInfo<'info>,
    to: &AccountInfo<'info>,
    owner: &AccountInfo<'info>,
    amount: u64,
    decimals: u8,
    seeds: &[&[u8]],
) -> Result<()> {
    let mut data = vec![12u8];
    data.extend_from_slice(&amount.to_le_bytes());
    data.push(decimals);
    call(token_program, data, &[(from, true, false), (mint, false, false), (to, true, false), (owner, false, true)], &[seeds])
}

/// Token account base layout (SPL and Token-2022): mint 0..32, owner 32..64, amount 64..72,
/// delegate COption 72..108, state 108, is_native 109..121, delegated_amount 121..129,
/// close_authority COption 129..165.
pub fn token_account_owner(a: &AccountInfo) -> Option<Pubkey> {
    let d = a.try_borrow_data().ok()?;
    if d.len() < 165 {
        return None;
    }
    Some(Pubkey::new_from_array(d[32..64].try_into().ok()?))
}

/// True when the account has no delegate and no close authority (both COption tags are 0).
pub fn token_account_clean(a: &AccountInfo) -> Result<bool> {
    let d = a.try_borrow_data()?;
    require!(d.len() >= 165, MandateError::BadAccount);
    let delegate_tag = u32::from_le_bytes(d[72..76].try_into().unwrap());
    let close_tag = u32::from_le_bytes(d[129..133].try_into().unwrap());
    Ok(delegate_tag == 0 && close_tag == 0)
}

pub fn is_token_program(k: &Pubkey) -> bool {
    *k == TOKEN_ID || *k == TOKEN_2022_ID
}

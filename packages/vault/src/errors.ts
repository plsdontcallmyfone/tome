// Every failure the vault can report, with a sentence that can be shown to a user as it is.
// A message never contains a secret, a password or any part of one.

export type VaultErrorCode =
  | "locked"
  | "wrong_password"
  | "no_vault"
  | "weak_password"
  | "duplicate"
  | "bad_key"
  | "tampered"
  | "not_found"
  | "bad_input";

const DEFAULT_MESSAGES: Record<VaultErrorCode, string> = {
  locked: "The vault is locked. Enter your password to unlock it.",
  wrong_password: "Wrong password.",
  no_vault: "There is no vault on this device yet. Create one first.",
  weak_password: "Use a password of at least 10 characters.",
  duplicate: "This key is already in the vault.",
  bad_key: "That does not look like a valid key.",
  tampered: "The saved vault has been changed or damaged and cannot be opened.",
  not_found: "That key is not in the vault.",
  bad_input: "That request is not valid.",
};

export class VaultError extends Error {
  readonly code: VaultErrorCode;
  constructor(code: VaultErrorCode, message?: string) {
    super(message ?? DEFAULT_MESSAGES[code]);
    this.name = "VaultError";
    this.code = code;
  }
}

export function isVaultError(e: unknown): e is VaultError {
  return e instanceof VaultError || (typeof e === "object" && e !== null && (e as { name?: unknown }).name === "VaultError");
}

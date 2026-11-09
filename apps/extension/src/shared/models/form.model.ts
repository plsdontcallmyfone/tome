export interface SendFormValues {
  amount: string;
  recipient: string;
  /** unused for SOL sends (fixed base fee); kept for the form shape */
  fee: string;
  symbol: string;
}

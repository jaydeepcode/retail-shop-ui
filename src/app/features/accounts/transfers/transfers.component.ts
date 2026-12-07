import { Component, OnDestroy, OnInit } from '@angular/core';
import { Subscription } from 'rxjs';
import { errorSentence } from '../../recharge/services/recharge-error';
import { newIdempotencyKey } from '../../shared/idempotency-key';
import { AccountResponse, VoucherResponse } from '../model/accounts.models';
import { AccountsApiService, asReplayedVoucher } from '../services/accounts-api.service';

/** The two tills that share the recharge drawer — see `contraAccounts`. */
export const CASH_RECHARGE = 'CASH_RECHARGE';
export const CASH_TICKET = 'CASH_TICKET';

/**
 * `/accounts/transfers` — endpoint 8 (artboard 13, whole).
 *
 * ⚠ **The float top-up panel that used to live here (endpoint 19) moved to
 * `/recharge/float`, 2026-12-07** — consolidated there with the wallet balances and the
 * portal check, rather than left split across two screens (`next-session-float-bonus-topup.md`'s
 * coexistence decision). This screen is the contra half only, now.
 *
 * ## Both account pickers come from endpoint 12, never a hardcoded list
 *
 * The server additionally checks `IS_ACTIVE` on every write, so this screen's lists are
 * labels only (§1.3).
 *
 * **The contra's two pickers** offer six of the eight accounts #8 legally accepts —
 * `ASSET`, `REPORT_GROUP = 'CASH_AND_BANK'`, `ALLOW_MANUAL = TRUE` — dropping
 * `CASH_RECHARGE` and `CASH_TICKET`: a hand-typed contra against a till almost always
 * duplicates the nightly automatic sweep. The endpoint still accepts them; this screen
 * just does not offer them.
 *
 * ## A contra never touches profit or loss
 *
 * `AFFECTS_PL = FALSE` on `CONTRA` is what makes it FRD §8.2's "pure asset relocation", so
 * the recorded panel states "reaching profit or loss: ₹0.00" explicitly rather than
 * leaving it implied.
 *
 * ## The write takes a client-generated `Idempotency-Key`
 *
 * Only the client can tell a retry from a second real transfer (§1.3). The form keeps its
 * key across a plain failure — a genuine retry has to look identical, or the key buys
 * nothing — and mints a fresh one only once an attempt has actually landed, a `201` or the
 * `409` a replay returns.
 *
 * ## A 409 carries the voucher, and is shown as the answer, not an error
 *
 * `VoucherController.created`'s own javadoc: a user-initiated write answers `409` with the
 * voucher that already exists, so a double-click gets the figures rather than a bare
 * refusal.
 */
@Component({
  selector: 'app-transfers',
  templateUrl: './transfers.component.html',
  styleUrl: './transfers.component.scss'
})
export class TransfersComponent implements OnInit, OnDestroy {
  accounts: AccountResponse[] = [];
  loading = true;
  loadError = '';

  // -- The transfer, endpoint 8 ---------------------------------------------

  contraFrom = '';
  contraTo = '';
  /** What the operator typed, in rupees. Text rather than a number so "5,000" reads back. */
  contraAmountInput = '';
  contraDateInput = todayIso();
  contraNarration = '';

  contraSubmitting = false;
  contraError = '';
  contraResult: VoucherResponse | null = null;
  private contraIdempotencyKey = newIdempotencyKey();

  private readonly subscriptions = new Subscription();

  constructor(private api: AccountsApiService) {}

  ngOnInit(): void {
    this.load();
  }

  ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
  }

  load(): void {
    this.loading = true;
    this.loadError = '';
    this.subscriptions.add(
      this.api.accounts().subscribe({
        next: (accounts) => {
          this.loading = false;
          this.accounts = accounts;
          this.prefillDefaults();
        },
        error: (error) => {
          this.loading = false;
          this.loadError = errorSentence(error);
        }
      })
    );
  }

  private prefillDefaults(): void {
    if (!this.contraFrom && this.contraAccounts.length) {
      this.contraFrom = this.contraAccounts[0].accountCode;
    }
    if (!this.contraTo) {
      this.contraTo = this.contraToOptions[0]?.accountCode ?? '';
    }
  }

  // -- The pickers, both from endpoint 12 -------------------------------------

  get contraAccounts(): AccountResponse[] {
    return this.accounts.filter(
      (a) =>
        a.reportGroup === 'CASH_AND_BANK'
        && a.allowManual
        && a.accountCode !== CASH_RECHARGE
        && a.accountCode !== CASH_TICKET
    );
  }

  /** Never the same account as `contraFrom` — the server refuses `Dr X / Cr X` outright. */
  get contraToOptions(): AccountResponse[] {
    return this.contraAccounts.filter((a) => a.accountCode !== this.contraFrom);
  }

  accountName(code: string): string {
    return this.accounts.find((a) => a.accountCode === code)?.displayName ?? code;
  }

  trackByCode(_index: number, account: AccountResponse): string {
    return account.accountCode;
  }

  // -- The transfer's figures and validation ---------------------------------

  get contraAmount(): number | null {
    return parseRupees(this.contraAmountInput);
  }

  get contraAmountIsUnreadable(): boolean {
    return this.contraAmountInput.trim() !== '' && this.contraAmount === null;
  }

  get contraSameAccount(): boolean {
    return !!this.contraFrom && this.contraFrom === this.contraTo;
  }

  get contraDateInFuture(): boolean {
    return !!this.contraDateInput && this.contraDateInput > todayIso();
  }

  onContraFieldChanged(): void {
    this.contraError = '';
    this.contraResult = null;
  }

  /** Changing "out of" may orphan "into" on the same account — pick the next one instead. */
  onContraFromChanged(): void {
    if (this.contraSameAccount) {
      this.contraTo = this.contraToOptions[0]?.accountCode ?? '';
    }
    this.onContraFieldChanged();
  }

  get canSubmitContra(): boolean {
    return (
      !this.contraSubmitting
      && !!this.contraFrom
      && !!this.contraTo
      && !this.contraSameAccount
      && this.contraAmount !== null
      && this.contraAmount > 0
      && !!this.contraDateInput
      && !this.contraDateInFuture
    );
  }

  submitContra(): void {
    const amount = this.contraAmount;
    if (amount === null || !this.canSubmitContra) {
      return;
    }

    this.contraSubmitting = true;
    this.contraError = '';
    const narration = this.contraNarration.trim();
    this.subscriptions.add(
      this.api
        .postContra(
          {
            voucherDate: this.contraDateInput,
            fromAccountCode: this.contraFrom,
            toAccountCode: this.contraTo,
            amount,
            // @Size(max = 255) — a 400 for a long note would be this screen's fault.
            narration: narration ? narration.slice(0, 255) : undefined
          },
          this.contraIdempotencyKey
        )
        .subscribe({
          next: (response) => this.contraPosted(response),
          error: (error) => {
            this.contraSubmitting = false;
            const replayed = asReplayedVoucher(error);
            if (replayed) {
              // Not an error. The server answered 409 carrying the voucher that already
              // exists, so the operator gets the figures rather than a refusal.
              this.contraPosted(replayed);
              return;
            }
            this.contraError = errorSentence(error);
          }
        })
    );
  }

  private contraPosted(response: VoucherResponse): void {
    this.contraSubmitting = false;
    this.contraResult = response;
    this.contraAmountInput = '';
    this.contraNarration = '';
    // A new action next, whether this attempt just succeeded or had already succeeded
    // under this key — either way continuing to reuse it would carry the wrong identity
    // into whatever is typed next.
    this.contraIdempotencyKey = newIdempotencyKey();
  }

  get contraResultWasReplay(): boolean {
    return !!this.contraResult?.replayed;
  }
}

function parseRupees(input: string): number | null {
  const cleaned = (input ?? '').replace(/[₹,\s]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) {
    return null;
  }
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : null;
}

function isoOf(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

function todayIso(): string {
  return isoOf(new Date());
}

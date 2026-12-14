import { Component, OnDestroy, OnInit } from '@angular/core';
import { Subject, Subscription, catchError, debounceTime, distinctUntilChanged, of, switchMap } from 'rxjs';
import {
  AccountPreview,
  AccountResponse,
  ExpectedCostPaid,
  PurchaseRequest,
  ReconciliationRequest,
  ReconciliationResponse,
  VoucherResponse
} from '../../accounts/model/accounts.models';
import {
  AccountsApiService,
  asReplayedAccountClose,
  asReplayedVoucher
} from '../../accounts/services/accounts-api.service';
import { newIdempotencyKey } from '../../shared/idempotency-key';
import { errorSentence } from '../services/recharge-error';

/** The two tills kept out of the top-up's payer picker — see `paidFromAccounts`. */
export const CASH_RECHARGE = 'CASH_RECHARGE';
export const CASH_TICKET = 'CASH_TICKET';
export const CASH_WATER = 'CASH_WATER';
/** Paying from here is what makes a top-up a cash one — no IMPS fee arises. */
export const CASH_SAFE = 'CASH_SAFE';

/**
 * `/recharge/float` — artboard 12, whole. Replaces `/accounts/transfers`' top-up panel
 * (PR #11/#16), which is removed rather than kept beside this — a screen is one or the
 * other, never both (`shop-web/CLAUDE.md`). Consolidation decided with the owner
 * 2026-12-07; endpoint 19 is unaffected, only called from here now.
 *
 * ## Three panels, one selected wallet
 *
 * The four floats sit in a row at the top, read from endpoint 12 filtered on
 * `floatPattern` being non-null — never a hardcoded code list, same discipline as every
 * other picker here. Selecting one drives both panels below it: a top-up (endpoint 19,
 * unchanged from the old panel, face/cost split carried over verbatim) and a once-a-day
 * portal check (endpoint 4).
 *
 * ## The portal check compares face, never cost — and never sends `explained`
 *
 * ⚠ Verified against the real code 2026-12-07 (`recharge-technical-decisions.md` §24):
 * `endpoint 4`'s `explained.reason = 'RATE_CORRECTION'` is NOT a general float-vs-portal
 * corrector — it is narrowly a provisional-rate-replacement tool, fixed legs, refused
 * unless the variance is an OVER. This screen never sends `explained`. `countedAmount` is
 * sent equal to the float's own current ledger balance — there is nothing else to
 * independently count on the cost side of a float — so the cost-basis variance is always
 * zero and no journal posts; the call is purely the audit record, carrying `faceCounted`
 * (the portal's figure) so the server can return `faceLedger` (`SUM(FACE_DELTA)`) to
 * compare it against.
 *
 * **When the portal is ahead of the books**, the fix is entering the missing top-up
 * (§8.0/§8.1's long-standing precedent) — `fixWithTopup` prefills the top-up's face field
 * with the drift and scrolls to it.
 *
 * **When the books are ahead of the portal**, `explained.reason = 'FACE_ADJUSTMENT'` (log
 * §25, shop-backend PR #28) is the real fix — but it has to ride the SAME `closeAccount`
 * call that discovers the drift, never a second one.
 *
 * ⚠ **`endpoint 4` is strictly one call per account per day** (`uk_recon_account_date`).
 * The exact `FACE_ADJUSTMENT` amount the server will accept is `faceLedgerOf(code) −
 * faceCounted`, computed server-side — so a screen that checked first (unexplained,
 * committing the day's one row) and only then tried a second, explained call would get
 * back a 409 carrying that FIRST row, silently dropping the correction. There is also no
 * endpoint to preview `faceLedgerOf` live — until now: `AccountPreview.faceLedger` (added
 * alongside this screen, same PR) is read on page load from `close-preview`, so the drift
 * is known **before** the one real submission, and that submission already carries the
 * correct `explained` block the first time. `reconPreview*` below is this pre-submit,
 * optimistic comparison; if the preview has gone stale by submit time (a sale or top-up
 * landed in between), the server's own exact check still refuses a wrong amount with a 422
 * and posts nothing — safe to just retry after the preview reloads.
 */
@Component({
  selector: 'app-float',
  templateUrl: './float.component.html',
  styleUrl: './float.component.scss'
})
export class FloatComponent implements OnInit, OnDestroy {
  accounts: AccountResponse[] = [];
  previewAccounts: AccountPreview[] = [];
  loading = true;
  loadError = '';

  /** `rc_setting['float.imps.fee']`, in rupees, or `null` when `GET /config` could not be read. */
  floatImpsFee: number | null = null;

  selectedFloat = '';

  // -- The top-up, endpoint 19 (ported from the old /accounts/transfers panel) ----------

  topupAmountInput = '';
  /** Cash actually paid, distinct from the face credited — only asked for a bonus wallet. */
  topupCostPaidInput = '';
  /** Only asked for a bonus wallet — required once `costPaid = 0` (§30); `requireBonusRatioPlausible`
   *  also demands one for any bonus ratio more than 1pp off the operator's rate (§27), left purely
   *  server-enforced, same decision as the cost-preview feature. */
  topupNarrationInput = '';
  topupDateInput = todayIso();
  topupPaidFrom = '';
  /** Only asked when a bank account is paying — IMPS carries the configured fee, UPI none. */
  topupTransferMethod: 'IMPS' | 'UPI' = 'IMPS';

  topupSubmitting = false;
  topupError = '';
  topupResult: VoucherResponse | null = null;
  private topupIdempotencyKey = newIdempotencyKey();

  /** Set once the staff types into `costPaid` directly — stops a later amount edit from
   *  overwriting what they've typed with a fresh prefill (next-session brief, 2026-12-09). */
  private topupCostPaidTouched = false;
  private readonly expectedCostProbe = new Subject<{ floatAccountCode: string; amount: number }>();

  // -- The portal check, endpoint 4 ------------------------------------------------------

  reconFaceInput = '';
  reconDateInput = todayIso();
  /** Only asked for, and only sent, when the pre-submit preview shows books ahead. */
  reconNoteInput = '';
  reconSubmitting = false;
  reconError = '';
  reconResult: ReconciliationResponse | null = null;
  /** Set only once a non-replayed response confirms a `FACE_ADJUSTMENT` actually posted. */
  reconFaceAdjustmentPosted: number | null = null;

  private readonly subscriptions = new Subscription();

  constructor(private api: AccountsApiService) {}

  ngOnInit(): void {
    this.load();
    this.loadConfig();

    // Pre-fills `costPaid` from GET /vouchers/purchases/expected-cost — a suggestion the
    // staff may type over, never enforced here (the backend's own 422 is the real check).
    this.subscriptions.add(
      this.expectedCostProbe
        .pipe(
          debounceTime(250),
          distinctUntilChanged((a, b) => a.floatAccountCode === b.floatAccountCode && a.amount === b.amount),
          switchMap(({ floatAccountCode, amount }) =>
            this.api.expectedCostPaid(floatAccountCode, amount).pipe(catchError(() => of(null)))
          )
        )
        .subscribe((result) => this.applyExpectedCostPaid(result))
    );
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
          this.accounts = accounts;
          this.prefillDefaults();
          this.loadPreview();
        },
        error: (error) => {
          this.loading = false;
          this.loadError = errorSentence(error);
        }
      })
    );
  }

  private loadPreview(): void {
    this.subscriptions.add(
      this.api.closePreview().subscribe({
        next: (preview) => {
          this.loading = false;
          this.previewAccounts = preview.accounts;
        },
        error: (error) => {
          this.loading = false;
          this.loadError = errorSentence(error);
        }
      })
    );
  }

  private loadConfig(): void {
    this.subscriptions.add(
      this.api.config().subscribe({
        next: (config) => {
          const value = config?.floatImpsFee;
          this.floatImpsFee = typeof value === 'number' && value >= 0 ? value : null;
        },
        error: () => (this.floatImpsFee = null)
      })
    );
  }

  private prefillDefaults(): void {
    if (!this.selectedFloat && this.floatAccounts.length) {
      this.selectedFloat = this.floatAccounts[0].accountCode;
    }
    if (!this.topupPaidFrom && this.paidFromAccounts.length) {
      this.topupPaidFrom = this.paidFromAccounts[0].accountCode;
    }
  }

  // -- The pickers ------------------------------------------------------------------------

  get floatAccounts(): AccountResponse[] {
    return this.accounts.filter((a) => !!a.floatPattern);
  }

  get paidFromAccounts(): AccountResponse[] {
    return this.accounts.filter(
      (a) =>
        a.reportGroup === 'CASH_AND_BANK'
        && a.allowManual
        && a.accountCode !== CASH_RECHARGE
        && a.accountCode !== CASH_TICKET
        && a.accountCode !== CASH_WATER
    );
  }

  get selectedFloatAccount(): AccountResponse | undefined {
    return this.floatAccounts.find((a) => a.accountCode === this.selectedFloat);
  }

  get selectedPreview(): AccountPreview | undefined {
    return this.previewAccounts.find((a) => a.accountCode === this.selectedFloat);
  }

  /** `FLOAT_PATTERN = 'BONUS_TOPUP'` — read off the selected account, never a code list. */
  get selectedIsBonusWallet(): boolean {
    return this.selectedFloatAccount?.floatPattern === 'BONUS_TOPUP';
  }

  selectFloat(code: string): void {
    if (code === this.selectedFloat) {
      return;
    }
    this.selectedFloat = code;
    this.topupCostPaidInput = '';
    this.topupCostPaidTouched = false;
    this.topupNarrationInput = '';
    this.topupTransferMethod = 'IMPS';
    this.topupError = '';
    this.topupResult = null;
    this.reconFaceInput = '';
    this.reconNoteInput = '';
    this.reconError = '';
    this.reconResult = null;
    this.reconFaceAdjustmentPosted = null;
    this.probeExpectedCostIfNeeded();
  }

  accountName(code: string): string {
    return this.accounts.find((a) => a.accountCode === code)?.displayName ?? code;
  }

  balanceOf(code: string): number {
    return this.previewAccounts.find((a) => a.accountCode === code)?.derivedBalance ?? 0;
  }

  /** `null` for a non-float account (`AccountPreview.faceLedger`'s own contract) — the tile
   *  leaves the row out entirely rather than render a face figure that doesn't apply. */
  faceLedgerOf(code: string): number | null {
    return this.previewAccounts.find((a) => a.accountCode === code)?.faceLedger ?? null;
  }

  lastCheckedPhrase(code: string): string {
    const last = this.previewAccounts.find((a) => a.accountCode === code)?.lastReconDate;
    return last ? `last checked ${last}` : 'never checked';
  }

  trackByCode(_index: number, account: AccountResponse): string {
    return account.accountCode;
  }

  // -- The top-up's figures and validation (ported from transfers.component.ts) ----------

  get topupAmount(): number | null {
    return parseRupees(this.topupAmountInput);
  }

  get topupAmountIsUnreadable(): boolean {
    return this.topupAmountInput.trim() !== '' && this.topupAmount === null;
  }

  get topupCostPaid(): number | null {
    return parseRupees(this.topupCostPaidInput);
  }

  get topupCostPaidIsUnreadable(): boolean {
    return this.topupCostPaidInput.trim() !== '' && this.topupCostPaid === null;
  }

  /** The bonus adds face for the same cash — cost paid can never exceed it (`PurchaseRequest`). */
  get topupCostPaidExceedsAmount(): boolean {
    return (
      this.topupCostPaid !== null && this.topupAmount !== null && this.topupCostPaid > this.topupAmount
    );
  }

  /** What leaves the paying account, cost basis only — face value never does (§3.1). */
  get topupCostBasis(): number | null {
    return this.selectedIsBonusWallet ? this.topupCostPaid : this.topupAmount;
  }

  /** Face credited less cash paid — the bonus this top-up captures. Informational only. */
  get topupBonus(): number | null {
    if (!this.selectedIsBonusWallet || this.topupAmount === null || this.topupCostPaid === null) {
      return null;
    }
    return (paise(this.topupAmount) - paise(this.topupCostPaid)) / 100;
  }

  /** A sale-incentive top-up — the operator credits face for no cash at all. */
  get topupCostPaidIsZero(): boolean {
    return this.selectedIsBonusWallet && this.topupCostPaid === 0;
  }

  /** Paying from the safe is what makes this a cash top-up (E7, §1.3). */
  get topupIsCash(): boolean {
    return this.topupPaidFrom === CASH_SAFE;
  }

  get topupFee(): number | null {
    if (this.topupIsCash) {
      return 0;
    }
    return this.topupTransferMethod === 'UPI' ? 0 : this.floatImpsFee;
  }

  /** Cost basis plus fee, never face plus fee — see `topupCostBasis`. */
  get topupTotalOut(): number | null {
    const cost = this.topupCostBasis;
    const fee = this.topupFee;
    if (cost === null || fee === null) {
      return null;
    }
    return (paise(cost) + paise(fee)) / 100;
  }

  get topupDateInFuture(): boolean {
    return !!this.topupDateInput && this.topupDateInput > todayIso();
  }

  onTopupFieldChanged(): void {
    this.topupError = '';
    this.topupResult = null;
  }

  onTopupAmountChanged(): void {
    this.onTopupFieldChanged();
    this.probeExpectedCostIfNeeded();
  }

  onTopupCostPaidChanged(): void {
    this.onTopupFieldChanged();
    this.topupCostPaidTouched = true;
  }

  /** Asks `expected-cost` for the current float/amount, debounced — only while the
   *  `costPaid` field is actually on screen (a bonus wallet) and hasn't been typed over. */
  private probeExpectedCostIfNeeded(): void {
    const amount = this.topupAmount;
    if (!this.selectedIsBonusWallet || this.topupCostPaidTouched || !this.selectedFloat
      || amount === null || amount <= 0) {
      return;
    }
    this.expectedCostProbe.next({ floatAccountCode: this.selectedFloat, amount });
  }

  /** Pre-fills `costPaid` itself — the value, not a hint beside it (owner's decision,
   *  2026-12-09) — only when there's something to suggest and the staff hasn't already
   *  typed their own figure since. */
  private applyExpectedCostPaid(result: ExpectedCostPaid | null): void {
    if (this.topupCostPaidTouched || !result || result.expectedCostPaid === null) {
      return;
    }
    this.topupCostPaidInput = result.expectedCostPaid.toFixed(2);
  }

  chooseTopupPaidFrom(code: string): void {
    this.topupPaidFrom = code;
    this.topupTransferMethod = 'IMPS';
    this.onTopupFieldChanged();
  }

  chooseTopupTransferMethod(method: 'IMPS' | 'UPI'): void {
    this.topupTransferMethod = method;
    this.onTopupFieldChanged();
  }

  /** `ManualVoucherService.requireBonusRatioPlausible` refuses a blank narration whenever
   *  `costPaid = 0` (§30) — mirrored here only to ask for it up front, the same way
   *  `reconNoteRequired` mirrors `LedgerCloseService`'s own threshold; the server enforces
   *  its own copy regardless, including the 1-percentage-point deviation case this never
   *  tries to replicate client-side. */
  get topupNarrationRequired(): boolean {
    return this.topupCostPaidIsZero;
  }

  get canSubmitTopup(): boolean {
    return (
      !this.topupSubmitting
      && !!this.selectedFloat
      && !!this.topupPaidFrom
      && this.topupAmount !== null
      && this.topupAmount > 0
      && !!this.topupDateInput
      && !this.topupDateInFuture
      && this.topupFee !== null
      && (!this.selectedIsBonusWallet
        || (this.topupCostPaid !== null && this.topupCostPaid >= 0 && !this.topupCostPaidExceedsAmount))
      && (!this.topupNarrationRequired || this.topupNarrationInput.trim() !== '')
    );
  }

  submitTopup(): void {
    const amount = this.topupAmount;
    const fee = this.topupFee;
    if (amount === null || fee === null || !this.canSubmitTopup) {
      return;
    }

    this.topupSubmitting = true;
    this.topupError = '';
    const request: PurchaseRequest = {
      voucherDate: this.topupDateInput,
      floatAccountCode: this.selectedFloat,
      amount,
      sourceAccountCode: this.topupPaidFrom,
      transferFee: fee
    };
    if (this.selectedIsBonusWallet && this.topupCostPaid !== null) {
      request.costPaid = this.topupCostPaid;
    }
    if (this.selectedIsBonusWallet && this.topupNarrationInput.trim() !== '') {
      request.narration = this.topupNarrationInput.trim();
    }
    this.subscriptions.add(
      this.api
        .postPurchase(request, this.topupIdempotencyKey)
        .subscribe({
          next: (response) => this.topupPosted(response),
          error: (error) => {
            this.topupSubmitting = false;
            const replayed = asReplayedVoucher(error);
            if (replayed) {
              this.topupPosted(replayed);
              return;
            }
            this.topupError = errorSentence(error);
          }
        })
    );
  }

  private topupPosted(response: VoucherResponse): void {
    this.topupSubmitting = false;
    this.topupResult = response;
    this.topupAmountInput = '';
    this.topupCostPaidInput = '';
    this.topupCostPaidTouched = false;
    this.topupNarrationInput = '';
    this.topupIdempotencyKey = newIdempotencyKey();
    // Re-read: the top-up just moved this float's balance, and the reconciliation panel
    // below reads the ledger figure fresh at submit time, not from a stale snapshot.
    this.loadPreview();
  }

  get topupResultWasReplay(): boolean {
    return !!this.topupResult?.replayed;
  }

  // -- The portal check, endpoint 4 -------------------------------------------------------

  get reconFace(): number | null {
    return parseRupees(this.reconFaceInput);
  }

  get reconFaceIsUnreadable(): boolean {
    return this.reconFaceInput.trim() !== '' && this.reconFace === null;
  }

  get reconDateInFuture(): boolean {
    return !!this.reconDateInput && this.reconDateInput > todayIso();
  }

  onReconFieldChanged(): void {
    this.reconError = '';
    this.reconResult = null;
    this.reconFaceAdjustmentPosted = null;
  }

  // -- The pre-submit preview, read off close-preview's `faceLedger` -------------------
  //
  // ⚠ This is the ONLY way the drift can be known before the one real submission —
  // endpoint 4 has no preview of its own, and is one call per account per day (see the
  // class doc). If this has gone stale since page load (a sale or top-up landed since),
  // the server's own check still refuses a mismatched `explained.amount` with a 422 and
  // posts nothing, so acting on a stale preview here is safe, just possibly rejected.

  get reconFaceLedger(): number | null {
    return this.selectedPreview?.faceLedger ?? null;
  }

  /** Portal's typed figure minus the live face ledger, in paise — sign carries direction. */
  get reconPreviewDriftPaise(): number | null {
    const face = this.reconFace;
    const ledger = this.reconFaceLedger;
    if (face === null || ledger === null) {
      return null;
    }
    return paise(face) - paise(ledger);
  }

  get reconPreviewAgrees(): boolean {
    return this.reconPreviewDriftPaise === 0;
  }

  get reconPreviewPortalAhead(): boolean {
    return (this.reconPreviewDriftPaise ?? 0) > 0;
  }

  /** Drives whether this submission will carry a `FACE_ADJUSTMENT` at all. */
  get reconPreviewBooksAhead(): boolean {
    return (this.reconPreviewDriftPaise ?? 0) < 0;
  }

  get reconPreviewDrift(): number {
    return Math.abs(this.reconPreviewDriftPaise ?? 0) / 100;
  }

  /** `LedgerCloseService.FACE_ADJUSTMENT_NOTE_THRESHOLD` — ₹200.00, a fixed backend rule,
   *  not an `rc_setting` (unlike the change-display threshold, §14.5) — mirrored here only
   *  to ask for the note up front; the server enforces its own copy regardless. */
  get reconNoteRequired(): boolean {
    return this.reconPreviewBooksAhead && Math.abs(this.reconPreviewDriftPaise ?? 0) > 20000;
  }

  get reconSubmitLabel(): string {
    if (this.reconSubmitting) {
      return 'Checking…';
    }
    return this.reconPreviewBooksAhead ? 'Check it & post the correction' : 'Check it';
  }

  get canSubmitRecon(): boolean {
    return (
      !this.reconSubmitting
      && !!this.selectedFloat
      && this.reconFace !== null
      && this.reconFace >= 0
      && !!this.reconDateInput
      && !this.reconDateInFuture
      && (!this.reconNoteRequired || this.reconNoteInput.trim() !== '')
    );
  }

  submitRecon(): void {
    const face = this.reconFace;
    if (face === null || !this.canSubmitRecon) {
      return;
    }

    this.reconSubmitting = true;
    this.reconError = '';
    // ⚠ countedAmount is the float's own current ledger balance, not a figure the operator
    // types — there is nothing else to independently count on a float's cost side (§24).
    // Sending anything else risks a stray unexplained variance journal; sending exactly
    // this keeps the cost-basis variance at zero so the call is purely the audit record.
    const countedAmount = this.selectedPreview?.derivedBalance ?? 0;
    const willCorrect = this.reconPreviewBooksAhead;
    const correctionAmount = willCorrect ? this.reconPreviewDrift : null;

    const request: ReconciliationRequest = {
      reconDate: this.reconDateInput,
      countedAmount,
      faceCounted: face
    };
    if (willCorrect && correctionAmount !== null) {
      request.explained = {
        direction: 'OUT',
        reason: 'FACE_ADJUSTMENT',
        amount: correctionAmount
      };
      if (this.reconNoteInput.trim() !== '') {
        request.note = this.reconNoteInput.trim();
      }
    }

    this.subscriptions.add(
      this.api
        .closeAccount(this.selectedFloat, request)
        .subscribe({
          next: (response) => this.reconPosted(response, correctionAmount),
          error: (error) => {
            this.reconSubmitting = false;
            const replayed = asReplayedAccountClose(error);
            if (replayed) {
              // ⚠ A second call today never overwrites the first — uk_recon_account_date
              // means this 409 always carries back today's ORIGINAL row, never the figure
              // just typed, whether or not that figure would have added a correction. Say
              // so every time rather than rendering the replayed row as if this submission
              // had posted — leaving this blank for the no-correction case (the common one:
              // just re-checking) is indistinguishable from a successful fresh check.
              this.reconError = correctionAmount !== null
                ? 'Already checked today, without this correction — a second call today '
                  + "can't add it. Showing today's original check below."
                : "Already checked today — a second call today can't check it again. "
                  + 'Showing today\'s original check below.';
              this.reconPosted(replayed, null);
              return;
            }
            this.reconError = errorSentence(error);
          }
        })
    );
  }

  private reconPosted(response: ReconciliationResponse, correctionAmount: number | null): void {
    this.reconSubmitting = false;
    this.reconResult = response;
    this.reconFaceAdjustmentPosted = correctionAmount;
    this.loadPreview();
    // The result renders below the submit button, often past the fold — without this a
    // successful check looks like the click did nothing. *ngIf hasn't painted it onto the
    // DOM yet this tick, so the scroll has to wait a turn (same reason fixWithTopup's own
    // scrollIntoView doesn't need this: topup-amount is never behind an *ngIf).
    setTimeout(() => document.getElementById('recon-result')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }

  /** Portal's figure minus the books' face ledger, in paise, AS RECORDED ON THE ROW —
   *  this is the pre-correction figure even when a `FACE_ADJUSTMENT` posted alongside it
   *  (the row is saved before the correction's own movement), so it still correctly
   *  states what the check found; `reconFaceAdjustmentPosted` says what was done about it. */
  get reconDriftPaise(): number | null {
    const result = this.reconResult;
    if (!result || result.faceCounted == null || result.faceLedger == null) {
      return null;
    }
    return paise(result.faceCounted) - paise(result.faceLedger);
  }

  get reconAgrees(): boolean {
    return this.reconDriftPaise === 0;
  }

  /** The portal shows more face than the books — the almost-always-true cause is a missed top-up. */
  get reconPortalAhead(): boolean {
    return (this.reconDriftPaise ?? 0) > 0;
  }

  /** The books show more face than the portal — see `reconFaceAdjustmentPosted` for whether
   *  this same call also corrected it. */
  get reconBooksAhead(): boolean {
    return (this.reconDriftPaise ?? 0) < 0;
  }

  get reconDrift(): number {
    return Math.abs(this.reconDriftPaise ?? 0) / 100;
  }

  /** Prefills the top-up's face field with the drift and scrolls to it — nothing else can be
   *  known automatically; cost paid, paid-from and the date are still the operator's to fill in. */
  fixWithTopup(): void {
    this.topupAmountInput = String(this.reconDrift);
    this.onTopupFieldChanged();
    document.getElementById('topup-amount')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
}

// -- Small helpers, kept local — see `close.component.ts`'s own copy for why --------------

function paise(rupeeValue: number): number {
  return Math.round(rupeeValue * 100);
}

/** `₹` and thousands separators are accepted because a prefilled field may carry them. */
export function parseRupees(input: string): number | null {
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

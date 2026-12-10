import { Component, OnDestroy, OnInit } from '@angular/core';
import { Subscription } from 'rxjs';
import {
  OperatorConfig,
  RateCorrectionRequest,
  RateCorrectionResponse,
  RateResponse,
  RouteConfig,
  SupersedeRateRequest
} from '../model/recharge.models';
import { RechargeApiService } from '../services/recharge-api.service';
import { errorSentence } from '../services/recharge-error';

type StatusFilter = 'ALL' | 'OPEN' | 'CLOSED';

/**
 * `/recharge/rates` — artboard 15, whole. Replaces the placeholder that stood here since
 * S3 (`recharge.module.ts`'s own history). §15.7's commission rate table, built against
 * the three endpoints `recharge-rate-admin-backend` added: `GET /recharge/rates`,
 * `POST .../supersede`, `POST .../corrections`.
 *
 * ⚠ A rate is never edited — §4.1. The one write action is always "close this row, open
 * its successor" as a single call; there is no in-place edit of `ratePct` anywhere here.
 *
 * ⚠ `note` is free text, not a 3-value enum (next-session-rates-screen.md follow-up) — it
 * is rendered as-is, never run through a lookup table. The one thing this screen DOES
 * read out of it is a single substring check for "provisional", which is what drives the
 * "needs the owner's confirmation" group — a flag, not a classification.
 *
 * ⚠ No lock icon, no role indicator anywhere on this screen, on purpose (artboard 15's own
 * footnote): the gate is server-side only (422 `OWNER_APPROVAL_REQUIRED`), and the
 * controls show to every login.
 */
@Component({
  selector: 'app-rates',
  templateUrl: './rates.component.html',
  styleUrl: './rates.component.scss'
})
export class RatesComponent implements OnInit, OnDestroy {
  rates: RateResponse[] = [];
  loading = true;
  loadError = '';

  operatorFilter = '';
  routeFilter = '';
  statusFilter: StatusFilter = 'ALL';

  /** For human names only — `operatorNameOf`/`routeNameOf`, same convention as
   *  `ConnectionsComponent`. The filter options and the table itself are built from
   *  `rates` directly, never from this list, so a code the table shows is always
   *  selectable even if it is absent from `config()` for any reason. */
  private operators: OperatorConfig[] = [];
  private routes: RouteConfig[] = [];

  // -- Supersede, inline on one row at a time ------------------------------------------

  supersedingRateId: number | null = null;
  supersedeNewRatePctInput = '';
  supersedeCloseDateInput = todayIso();
  supersedeNoteInput = '';
  supersedeSubmitting = false;
  supersedeError = '';

  // -- Correct, inline on one row at a time --------------------------------------------

  correctingRateId: number | null = null;
  correctAsOfDateInput = todayIso();
  correctNoteInput = '';
  correctSubmitting = false;
  correctError = '';

  readonly today = todayIso();

  /**
   * The full posted response for a correction just placed this session, keyed by the
   * CLOSED rate's id — kept so the settled line can show the debit/credit direction
   * `findPostedCorrection`'s read-back on `RateResponse` cannot carry (it has no account
   * codes). A row corrected in an earlier session, read back on load, falls back to the
   * reduced amount-and-date line — never guessed, never re-posted to find out.
   */
  private justPosted = new Map<number, RateCorrectionResponse>();

  private readonly subscriptions = new Subscription();

  constructor(private api: RechargeApiService) {}

  ngOnInit(): void {
    this.load();
    this.subscriptions.add(
      this.api.config().subscribe({
        next: (config) => {
          this.operators = config.operators;
          this.routes = config.routes;
        },
        error: () => undefined
      })
    );
  }

  ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
  }

  load(): void {
    this.loading = true;
    this.loadError = '';
    this.subscriptions.add(
      this.api.rates().subscribe({
        next: (rates) => {
          this.loading = false;
          this.rates = rates;
        },
        error: (error) => {
          this.loading = false;
          this.loadError = errorSentence(error);
        }
      })
    );
  }

  operatorNameOf(code: string): string {
    return this.operators.find((o) => o.code === code)?.name ?? code;
  }

  routeNameOf(code: string): string {
    return this.routes.find((r) => r.code === code)?.name ?? code;
  }

  trackByRateId(_index: number, rate: RateResponse): number {
    return rate.rateId;
  }

  /** `ck_rate_band`: `maxAmount` null means uncapped. */
  bandLabel(rate: RateResponse): string {
    const min = formatRupees(rate.minAmount);
    return rate.maxAmount === null ? `₹${min} – no cap` : `₹${min} – ₹${formatRupees(rate.maxAmount)}`;
  }

  // -- Filters, and the two groups ------------------------------------------------------

  get availableOperators(): string[] {
    return unique(this.rates.map((r) => r.operatorCode)).sort();
  }

  get availableRoutes(): string[] {
    return unique(this.rates.map((r) => r.routeCode)).sort();
  }

  chooseStatus(status: StatusFilter): void {
    this.statusFilter = status;
  }

  private get filteredRates(): RateResponse[] {
    return this.rates.filter((r) => {
      if (this.operatorFilter && r.operatorCode !== this.operatorFilter) {
        return false;
      }
      if (this.routeFilter && r.routeCode !== this.routeFilter) {
        return false;
      }
      if (this.statusFilter === 'OPEN' && r.effectiveTo !== null) {
        return false;
      }
      if (this.statusFilter === 'CLOSED' && r.effectiveTo === null) {
        return false;
      }
      return true;
    });
  }

  /**
   * Only an OPEN row with a note that reads as provisional — a closed one has already
   * been dealt with (superseded, and possibly corrected), even if its own note still
   * says "provisional", so it belongs in the confirmed group instead (artboard 15).
   */
  isFlagged(rate: RateResponse): boolean {
    return rate.effectiveTo === null && /provisional/i.test(rate.note ?? '');
  }

  get flaggedRates(): RateResponse[] {
    return sortRates(this.filteredRates.filter((r) => this.isFlagged(r)));
  }

  get confirmedRates(): RateResponse[] {
    return sortRates(this.filteredRates.filter((r) => !this.isFlagged(r)));
  }

  get totalVisibleCount(): number {
    return this.flaggedRates.length + this.confirmedRates.length;
  }

  // -- Supersede -------------------------------------------------------------------------

  /** Never on a closed row — superseding one that already has a successor is the
   *  in-place edit this screen must not offer, and the server would refuse it anyway. */
  canSupersede(rate: RateResponse): boolean {
    return rate.effectiveTo === null;
  }

  isSuperseding(rate: RateResponse): boolean {
    return this.supersedingRateId === rate.rateId;
  }

  startSupersede(rate: RateResponse): void {
    this.closeCorrectPanel();
    this.supersedingRateId = rate.rateId;
    this.supersedeNewRatePctInput = '';
    this.supersedeCloseDateInput = todayIso();
    this.supersedeNoteInput = '';
    this.supersedeError = '';
  }

  closeSupersedePanel(): void {
    this.supersedingRateId = null;
    this.supersedeError = '';
    this.supersedeSubmitting = false;
  }

  get supersedeNewRatePct(): number | null {
    return parsePercent(this.supersedeNewRatePctInput);
  }

  get supersedeNewRatePctIsUnreadable(): boolean {
    return this.supersedeNewRatePctInput.trim() !== '' && this.supersedeNewRatePct === null;
  }

  get supersedeCloseDateTooEarly(): boolean {
    return !!this.supersedeCloseDateInput && this.supersedeCloseDateInput < todayIso();
  }

  get canSubmitSupersede(): boolean {
    return (
      !this.supersedeSubmitting
      && this.supersedeNewRatePct !== null
      && !!this.supersedeCloseDateInput
      && !this.supersedeCloseDateTooEarly
    );
  }

  submitSupersede(rate: RateResponse): void {
    const newRatePct = this.supersedeNewRatePct;
    if (newRatePct === null || !this.canSubmitSupersede) {
      return;
    }
    this.supersedeSubmitting = true;
    this.supersedeError = '';
    const request: SupersedeRateRequest = {
      newRatePct,
      closeDate: this.supersedeCloseDateInput,
      note: this.supersedeNoteInput.trim() || undefined
    };
    this.subscriptions.add(
      this.api.supersedeRate(rate.rateId, request).subscribe({
        next: (response) => {
          this.supersedeSubmitting = false;
          const closedIndex = this.rates.findIndex((r) => r.rateId === response.closed.rateId);
          if (closedIndex >= 0) {
            this.rates[closedIndex] = response.closed;
          }
          this.rates = [...this.rates, response.opened];
          this.closeSupersedePanel();
        },
        error: (error) => {
          this.supersedeSubmitting = false;
          this.supersedeError = errorSentence(error);
        }
      })
    );
  }

  // -- Correct -----------------------------------------------------------------------

  /** `correctable && supersededBy != null && correctionVoucherId == null` — exactly, per
   *  the server's own flag; never guessed from `routeCode`. */
  canCorrect(rate: RateResponse): boolean {
    return rate.correctable && rate.supersededBy !== null && rate.correctionVoucherId === null;
  }

  isCorrecting(rate: RateResponse): boolean {
    return this.correctingRateId === rate.rateId;
  }

  startCorrect(rate: RateResponse): void {
    this.closeSupersedePanel();
    this.correctingRateId = rate.rateId;
    this.correctAsOfDateInput = todayIso();
    this.correctNoteInput = '';
    this.correctError = '';
  }

  closeCorrectPanel(): void {
    this.correctingRateId = null;
    this.correctError = '';
    this.correctSubmitting = false;
  }

  get correctAsOfDateInFuture(): boolean {
    return !!this.correctAsOfDateInput && this.correctAsOfDateInput > todayIso();
  }

  get canSubmitCorrect(): boolean {
    return (
      !this.correctSubmitting
      && !!this.correctAsOfDateInput
      && !this.correctAsOfDateInFuture
      && this.correctNoteInput.trim() !== ''
    );
  }

  submitCorrect(rate: RateResponse): void {
    if (!this.canSubmitCorrect) {
      return;
    }
    this.correctSubmitting = true;
    this.correctError = '';
    const request: RateCorrectionRequest = {
      asOfDate: this.correctAsOfDateInput,
      note: this.correctNoteInput.trim()
    };
    this.subscriptions.add(
      this.api.correctRate(rate.rateId, request).subscribe({
        next: (response) => {
          this.correctSubmitting = false;
          this.justPosted.set(rate.rateId, response);
          const index = this.rates.findIndex((r) => r.rateId === rate.rateId);
          if (index >= 0) {
            this.rates[index] = {
              ...this.rates[index],
              correctionVoucherId: response.voucherId,
              correctionAmount: response.amount,
              correctionAsOfDate: response.asOfDate
            };
          }
          this.closeCorrectPanel();
        },
        error: (error) => {
          this.correctSubmitting = false;
          this.correctError = errorSentence(error);
        }
      })
    );
  }

  /** The full posted correction for this rate, if it was placed THIS session — carries
   *  the debit/credit direction the reduced `RateResponse` fields cannot. */
  justPostedCorrection(rate: RateResponse): RateCorrectionResponse | null {
    return this.justPosted.get(rate.rateId) ?? null;
  }
}

// -- Small helpers, kept local — see `float.component.ts`'s own copy for why --------------

function unique(values: string[]): string[] {
  return Array.from(new Set(values));
}

/** Route, then operator, then chronological — a closed row's own history sits above the
 *  open row that followed it (artboard 15, scope item 6). */
function sortRates(rates: RateResponse[]): RateResponse[] {
  return [...rates].sort((a, b) => {
    if (a.routeCode !== b.routeCode) {
      return a.routeCode.localeCompare(b.routeCode);
    }
    if (a.operatorCode !== b.operatorCode) {
      return a.operatorCode.localeCompare(b.operatorCode);
    }
    return a.effectiveFrom.localeCompare(b.effectiveFrom);
  });
}

/** A percentage, `ck_rate_pct`'s own bounds: `0 <= value < 100`, up to six decimals. */
export function parsePercent(input: string): number | null {
  const trimmed = (input ?? '').trim();
  if (!/^\d{1,3}(\.\d{1,6})?$/.test(trimmed)) {
    return null;
  }
  const value = Number(trimmed);
  return Number.isFinite(value) && value >= 0 && value < 100 ? value : null;
}

function isoOf(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

function todayIso(): string {
  return isoOf(new Date());
}

function formatRupees(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

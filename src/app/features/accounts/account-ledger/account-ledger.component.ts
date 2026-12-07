import { Component, OnDestroy, OnInit } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { Subscription } from 'rxjs';
import { errorSentence } from '../../recharge/services/recharge-error';
import { LedgerLineResponse } from '../model/reports.models';
import { AccountsApiService } from '../services/accounts-api.service';
import { ReportsApiService } from '../services/reports-api.service';

const PAGE_SIZE = 20;

/**
 * Endpoint 15 — one account's running transaction list. Reached only by drilling into a
 * balance-sheet row, never from the Reports hub directly.
 *
 * ⚠ **There is no `voucherType` on the wire.** `LedgerLineResponse` carries `sourceType`
 * (who posted it — `MANUAL`, `OPENING`, …) and `sourceRef`, not the voucher-type codes
 * (`PAYMENT`, `CONTRA`, `JOURNAL`, …) the illustrative sketch's ledger artboard showed in
 * its "Voucher" column — confirmed against the real record, which has no such field. The
 * column here shows what actually exists: the voucher id and `sourceType`.
 */
@Component({
  selector: 'app-account-ledger',
  templateUrl: './account-ledger.component.html',
  styleUrl: './account-ledger.component.scss'
})
export class AccountLedgerComponent implements OnInit, OnDestroy {
  accountCode = '';
  displayName = '';

  loading = true;
  loadError = '';
  lines: LedgerLineResponse[] = [];
  page = 0;
  totalPages = 0;
  first = true;
  last = true;

  fromInput = '';
  toInput = '';

  private subscriptions = new Subscription();

  constructor(
    private route: ActivatedRoute,
    private reports: ReportsApiService,
    private accounts: AccountsApiService
  ) {}

  ngOnInit(): void {
    this.accountCode = this.route.snapshot.paramMap.get('accountCode') ?? '';
    this.displayName = this.accountCode;
    this.subscriptions.add(
      this.accounts.accounts().subscribe({
        next: (list) => {
          const match = list.find((a) => a.accountCode === this.accountCode);
          if (match) {
            this.displayName = match.displayName;
          }
        },
        // Cosmetic only — the ledger itself still loads and shows the code.
        error: () => undefined
      })
    );
    this.load();
  }

  ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
  }

  load(page = 0): void {
    this.loading = true;
    this.loadError = '';
    this.subscriptions.add(
      this.reports
        .accountLedger(this.accountCode, this.fromInput || undefined, this.toInput || undefined, page, PAGE_SIZE)
        .subscribe({
          next: (result) => {
            this.loading = false;
            this.lines = result.content;
            this.page = result.number;
            this.totalPages = result.totalPages;
            this.first = result.first;
            this.last = result.last;
          },
          error: (error) => {
            this.loading = false;
            this.loadError = errorSentence(error);
          }
        })
    );
  }

  onRangeChanged(): void {
    this.load(0);
  }

  prevPage(): void {
    if (!this.first) {
      this.load(this.page - 1);
    }
  }

  nextPage(): void {
    if (!this.last) {
      this.load(this.page + 1);
    }
  }

  /**
   * The most recent entry shown on this page — not claimed as "the current balance" when a
   * date filter or a later page could be hiding something more recent.
   */
  get mostRecentBalance(): number | null {
    return this.lines.length ? this.lines[0].runningBalance : null;
  }

  get isCurrent(): boolean {
    return this.first && !this.toInput;
  }

  /** Oldest to newest, for the sparkline — the list itself arrives newest-first. */
  get chronological(): LedgerLineResponse[] {
    return [...this.lines].reverse();
  }

  sparklinePoints(width: number, height: number): string {
    const points = this.chronological;
    if (points.length < 2) {
      return '';
    }
    const values = points.map((p) => p.runningBalance);
    const min = Math.min(...values);
    const max = Math.max(...values);
    const span = max - min || 1;
    const step = width / (points.length - 1);
    return points
      .map((p, i) => {
        const x = i * step;
        const y = height - ((p.runningBalance - min) / span) * height;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
  }

  trackByLine(_index: number, line: LedgerLineResponse): number {
    return line.lineId;
  }
}

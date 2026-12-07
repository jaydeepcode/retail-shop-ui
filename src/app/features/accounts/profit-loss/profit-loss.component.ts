import { Component, OnInit } from '@angular/core';
import { Subscription } from 'rxjs';
import { errorCode, errorSentence } from '../../recharge/services/recharge-error';
import { ProfitAndLossResponse } from '../model/reports.models';
import { ReportsApiService } from '../services/reports-api.service';

/** The three businesses this app knows about in v1 (bookkeeping-frd.md §9). Fixed, not config. */
const BUSINESSES: { code: string; label: string }[] = [
  { code: 'WATER', label: 'Water' },
  { code: 'RECHARGE', label: 'Recharge' },
  { code: 'TICKET', label: 'Ticket' }
];

interface BarRow {
  label: string;
  netProfit: number;
  share: number;
}

/**
 * Endpoint 13. Income less expense, per business and combined.
 *
 * ⚠ **No per-account breakdown here, by design.** `ProfitAndLossResponse` is only
 * `(from, to, totalIncome, totalExpense, netProfit, byBusiness)`, and `byBusiness` is only
 * `(businessCode, income, expense, netProfit)` — there is nothing at the
 * `INC_WATER_TRIP` / `EXP_ELEC_WATER` level to expand into. An illustrative sketch drew a
 * collapsible "Income accounts" / "Expense accounts" list; this screen deliberately does
 * not, because the endpoint has no field to back it (`next-session-s7-web-reports.md`
 * correction #1).
 */
@Component({
  selector: 'app-profit-loss',
  templateUrl: './profit-loss.component.html',
  styleUrl: './profit-loss.component.scss'
})
export class ProfitLossComponent implements OnInit {
  loading = true;
  loadError = '';
  /** Set only on `PNL_RANGE_BEFORE_OPENING` — a dedicated state, not a generic fault. */
  beforeOpening = false;

  fromInput = '';
  toInput = '';
  business = '';
  readonly businesses = BUSINESSES;

  report: ProfitAndLossResponse | null = null;

  private subscriptions = new Subscription();

  constructor(private api: ReportsApiService) {}

  ngOnInit(): void {
    const today = new Date();
    this.fromInput = isoDate(new Date(today.getFullYear(), today.getMonth(), 1));
    this.toInput = isoDate(today);
    this.load();
  }

  load(): void {
    this.loading = true;
    this.loadError = '';
    this.beforeOpening = false;
    this.subscriptions.add(
      this.api.profitAndLoss(this.fromInput, this.toInput, this.business || undefined).subscribe({
        next: (report) => {
          this.loading = false;
          this.report = report;
        },
        error: (error) => {
          this.loading = false;
          this.report = null;
          this.beforeOpening = errorCode(error) === 'PNL_RANGE_BEFORE_OPENING';
          this.loadError = errorSentence(error);
        }
      })
    );
  }

  onFiltersChanged(): void {
    this.load();
  }

  /** `byBusiness` as diverging bars, scaled against the largest magnitude in the list. */
  get bars(): BarRow[] {
    const figures = this.report?.byBusiness ?? [];
    const maxAbs = Math.max(1, ...figures.map((f) => Math.abs(f.netProfit)));
    return figures.map((f) => ({
      label: labelFor(f.businessCode),
      netProfit: f.netProfit,
      share: (Math.abs(f.netProfit) / maxAbs) * 100
    }));
  }

  trackByBusiness(_index: number, row: BarRow): string {
    return row.label;
  }
}

function labelFor(code: string): string {
  return BUSINESSES.find((b) => b.code === code)?.label ?? code;
}

function isoDate(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

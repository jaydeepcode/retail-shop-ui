import { Component, OnInit } from '@angular/core';
import { Subscription } from 'rxjs';
import { errorSentence } from '../../recharge/services/recharge-error';
import { DriftReportResponse } from '../model/reports.models';
import { ReportsApiService } from '../services/reports-api.service';

type CheckState = 'CLEAN' | 'DRIFTED' | 'NOT_APPLICABLE';

interface Check {
  title: string;
  description: string;
  state: CheckState;
  /** What the right-hand figure reads — a count, a single balance, or the "n/a" sentence. */
  figure: string;
  rows: string[];
}

/**
 * Endpoint 17. The drift/imbalance checks of `design-ledger.md` §6.4.
 *
 * ⚠ **Four typed lists plus one balance figure, not six independent pass/fail checks.** An
 * illustrative sketch drew "5 of 6 checks pass" with six always-live cards — the real shape
 * is `(openingDate, unbalancedOrUnsealedVouchers, ledgerNetBalance, water, recharge,
 * missingVouchers, floats)`, and two of those lists (`recharge`, `missingVouchers`) are
 * ALWAYS empty while `openingDate` is `null` — not because nothing drifted, but because
 * neither query has a go-live date to filter from yet. Those two read "not applicable until
 * the ledger is opened" here, never "no drift found" — an empty list there would otherwise
 * read as a clean check that was never actually run (correction #3).
 */
@Component({
  selector: 'app-drift-report',
  templateUrl: './drift-report.component.html',
  styleUrl: './drift-report.component.scss'
})
export class DriftReportComponent implements OnInit {
  loading = true;
  loadError = '';
  report: DriftReportResponse | null = null;
  checks: Check[] = [];

  private subscriptions = new Subscription();

  constructor(private api: ReportsApiService) {}

  ngOnInit(): void {
    this.load();
  }

  load(): void {
    this.loading = true;
    this.loadError = '';
    this.subscriptions.add(
      this.api.drift().subscribe({
        next: (report) => {
          this.loading = false;
          this.report = report;
          this.checks = buildChecks(report);
        },
        error: (error) => {
          this.loading = false;
          this.loadError = errorSentence(error);
        }
      })
    );
  }

  get cleanCount(): number {
    return this.checks.filter((c) => c.state === 'CLEAN').length;
  }

  get applicableCount(): number {
    return this.checks.filter((c) => c.state !== 'NOT_APPLICABLE').length;
  }

  get drifted(): Check[] {
    return this.checks.filter((c) => c.state === 'DRIFTED');
  }
}

function buildChecks(report: DriftReportResponse): Check[] {
  const opened = report.openingDate !== null;

  const unbalanced = report.unbalancedOrUnsealedVouchers;
  const water = report.water;
  const floats = report.floats;
  const ledgerClean = Math.round(report.ledgerNetBalance * 100) === 0;

  return [
    {
      title: '1. Every voucher balances and is sealed',
      description: "Every line's debits equal its credits, and nothing is left unsealed.",
      state: unbalanced.length ? 'DRIFTED' : 'CLEAN',
      figure: unbalanced.length ? `${unbalanced.length} voucher${unbalanced.length === 1 ? '' : 's'}` : 'No drift found',
      rows: unbalanced.map((v) => `Voucher #${v.voucherId} — Dr ₹${v.dr.toFixed(2)} / Cr ₹${v.cr.toFixed(2)}`)
    },
    {
      title: '2. The whole ledger nets to zero',
      description: 'Total debits minus total credits, across every voucher line ever posted.',
      state: ledgerClean ? 'CLEAN' : 'DRIFTED',
      figure: `${report.ledgerNetBalance < 0 ? '−' : ''}₹${Math.abs(report.ledgerNetBalance).toFixed(2)}`,
      rows: []
    },
    {
      title: "3. Water's cached balance agrees with AR_WATER",
      description: "Per customer — the trip screen's running total against the ledger's own receivable.",
      state: water.length ? 'DRIFTED' : 'CLEAN',
      figure: water.length ? `${water.length} customer${water.length === 1 ? '' : 's'}` : 'No drift found',
      rows: water.map(
        (w) => `Customer #${w.custId} — cached ₹${w.cachedBalance.toFixed(2)}, ledger ₹${w.ledgerBalance.toFixed(2)}`
      )
    },
    {
      title: "4. Recharge's cached total agrees with its sale voucher",
      description: "Post-go-live sales only — the counter's stored total against what actually posted.",
      state: !opened ? 'NOT_APPLICABLE' : report.recharge.length ? 'DRIFTED' : 'CLEAN',
      figure: !opened
        ? 'Not applicable until the ledger is opened'
        : report.recharge.length
          ? `${report.recharge.length} sale${report.recharge.length === 1 ? '' : 's'}`
          : 'No drift found',
      rows: report.recharge.map(
        (r) => `Txn #${r.txnId} — voucher ₹${r.voucherDr.toFixed(2)}, recorded ₹${r.txnTotalAmt.toFixed(2)}`
      )
    },
    {
      title: '5. A sale with no voucher at all',
      description: 'The silent-miss detector — an operational sale that never posted to the ledger.',
      state: !opened ? 'NOT_APPLICABLE' : report.missingVouchers.length ? 'DRIFTED' : 'CLEAN',
      figure: !opened
        ? 'Not applicable until the ledger is opened'
        : report.missingVouchers.length
          ? `${report.missingVouchers.length} sale${report.missingVouchers.length === 1 ? '' : 's'}`
          : 'No drift found',
      rows: report.missingVouchers.map((m) => `Txn #${m.txnId}, ${m.txnDttm} — ₹${m.txnTotalAmt.toFixed(2)}`)
    },
    {
      title: "6. The float wallets agree with their GL account",
      description: 'Airtel, Jio, Vi and A1Topup — face-value movements against the ledger’s own balance.',
      state: floats.length ? 'DRIFTED' : 'CLEAN',
      figure: floats.length ? `${floats.length} float${floats.length === 1 ? '' : 's'}` : 'No drift found',
      rows: floats.map(
        (f) => `${f.accountCode} — GL ₹${f.glCost.toFixed(2)}, cost table ₹${f.costSum.toFixed(2)}`
      )
    }
  ];
}

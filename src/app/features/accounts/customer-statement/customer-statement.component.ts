import { Component, OnDestroy, OnInit } from '@angular/core';
import { Subject, Subscription, catchError, debounceTime, distinctUntilChanged, of, switchMap } from 'rxjs';
import { CreditCustomerResponse } from '../../recharge/model/recharge.models';
import { errorSentence } from '../../recharge/services/recharge-error';
import { RechargeApiService } from '../../recharge/services/recharge-api.service';
import { CustomerStatementResponse, StatementLine } from '../model/reports.models';
import { ReportsApiService } from '../services/reports-api.service';

/** `accountCode` prefix → a business label. `ADV_*` and `AR_*` both carry the business suffix. */
const BUSINESS_BY_PREFIX: { prefix: string; label: string }[] = [
  { prefix: 'WATER', label: 'Water' },
  { prefix: 'RECHARGE', label: 'Recharge' },
  { prefix: 'TICKET', label: 'Ticket' }
];

/** One statement line, with the two fields the API deliberately does not send. */
interface DisplayLine extends StatementLine {
  business: string;
  runningBalance: number;
}

/**
 * Endpoint 16. One customer's net position across every business, as a cross-business
 * statement.
 *
 * ⚠ **`runningBalance` and `business` are both computed here, never from the server.**
 * `StatementLine` is only `(voucherId, voucherDate, accountCode, drAmount, crAmount,
 * lineNarration)` — no cumulative balance, no business label
 * (`next-session-s7-web-reports.md` correction #2). `business` comes from `accountCode`'s
 * suffix; `runningBalance` is a client-side cumulative `dr − cr`, walked oldest to newest.
 *
 * ⚠ **No date filter on this screen, although the endpoint accepts one.** `netPosition` is
 * always computed over the WHOLE history server-side (`ReportService.customerStatement`
 * calls `voucherLines.netPosition` with no `from`/`to`), while `lines` can be windowed. A
 * running balance walked only within a filtered window would not tie back to `netPosition`
 * — there is an opening balance before the window that the filtered lines cannot see — and
 * showing a confident figure that is quietly wrong is worse than not offering the filter.
 *
 * ⚠ **Lines arrive newest-first** (`AccVoucherLineRepository.customerStatementLines`,
 * `ORDER BY VOUCHER_DTTM DESC`), the same convention endpoint 15 uses. The running balance
 * is walked oldest-to-newest so it reconciles with `netPosition`, then the table is shown
 * oldest-first too — a statement reads top-to-bottom as time passing, same as the
 * illustrative sketch drew it.
 */
@Component({
  selector: 'app-customer-statement',
  templateUrl: './customer-statement.component.html',
  styleUrl: './customer-statement.component.scss'
})
export class CustomerStatementComponent implements OnInit, OnDestroy {
  query = '';
  searching = false;
  results: CreditCustomerResponse[] = [];

  selected: CreditCustomerResponse | null = null;
  statementLoading = false;
  statementError = '';
  statement: CustomerStatementResponse | null = null;
  lines: DisplayLine[] = [];

  private readonly searchProbe = new Subject<string>();
  private readonly statementProbe = new Subject<number>();
  private subscriptions = new Subscription();

  constructor(private recharge: RechargeApiService, private reports: ReportsApiService) {}

  ngOnInit(): void {
    this.subscriptions.add(
      this.searchProbe
        .pipe(
          distinctUntilChanged(),
          debounceTime(250),
          switchMap((value) => {
            if (value.length < 2) {
              this.searching = false;
              return of(null);
            }
            this.searching = true;
            return this.recharge.searchCustomers(value, 15).pipe(catchError(() => of([])));
          })
        )
        .subscribe((found) => {
          this.searching = false;
          this.results = found ?? [];
        })
    );

    this.subscriptions.add(
      this.statementProbe
        .pipe(
          switchMap((customerId) => {
            this.statementLoading = true;
            this.statementError = '';
            return this.reports.customerStatement(customerId).pipe(
              catchError((error) => {
                this.statementError = errorSentence(error);
                return of(null);
              })
            );
          })
        )
        .subscribe((statement) => {
          this.statementLoading = false;
          this.statement = statement;
          this.lines = statement ? buildLines(statement) : [];
        })
    );
  }

  ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
  }

  onQuery(value: string): void {
    this.query = value;
    this.searchProbe.next(value.trim());
  }

  select(customer: CreditCustomerResponse): void {
    this.selected = customer;
    this.query = '';
    this.results = [];
    this.statement = null;
    this.statementError = '';
    this.statementProbe.next(customer.customerId);
  }

  clearSelection(): void {
    this.selected = null;
    this.statement = null;
    this.statementError = '';
  }

  get positionWord(): string {
    const net = this.statement?.netPosition ?? 0;
    if (Math.round(net * 100) === 0) {
      return 'Settled up';
    }
    return net > 0 ? 'Owes us' : 'We hold an advance';
  }

  /** Each business's share of total activity, by magnitude — informational, not exact. */
  get businessBreakdown(): { label: string; amount: number; share: number }[] {
    const totals = new Map<string, number>();
    for (const line of this.lines) {
      totals.set(line.business, (totals.get(line.business) ?? 0) + (line.drAmount - line.crAmount));
    }
    const magnitudeSum = [...totals.values()].reduce((sum, v) => sum + Math.abs(v), 0);
    if (magnitudeSum <= 0) {
      return [];
    }
    return [...totals.entries()]
      .filter(([, amount]) => Math.abs(amount) > 0)
      .map(([label, amount]) => ({
        label,
        amount: Math.abs(amount),
        share: (Math.abs(amount) / magnitudeSum) * 100
      }));
  }

  trackByLine(_index: number, line: DisplayLine): number {
    return line.voucherId;
  }

  trackByCustomer(_index: number, customer: CreditCustomerResponse): number {
    return customer.customerId;
  }
}

function buildLines(statement: CustomerStatementResponse): DisplayLine[] {
  // Oldest to newest, so the walk below accumulates the same direction time moves in.
  const chronological = [...statement.lines].reverse();
  let running = 0;
  const withBalance = chronological.map((line) => {
    running += line.drAmount - line.crAmount;
    return { ...line, business: businessFor(line.accountCode), runningBalance: round2(running) };
  });
  return withBalance;
}

function businessFor(accountCode: string): string {
  const match = BUSINESS_BY_PREFIX.find((b) => accountCode.endsWith(b.prefix));
  return match?.label ?? accountCode;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

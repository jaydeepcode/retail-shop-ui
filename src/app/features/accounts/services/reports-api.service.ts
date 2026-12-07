import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { environment } from '../../../../environments/environment';
import {
  BalanceSheetResponse,
  CustomerStatementResponse,
  DriftReportResponse,
  LedgerLineResponse,
  ProfitAndLossResponse,
  SpringPage
} from '../model/reports.models';

/**
 * `ReportsController`'s endpoints 13-17 of design-ledger-api.md §1.4, all under `/reports`.
 * Read-only projections with no stored numbers (A6) — there is nothing here to write.
 */
@Injectable({ providedIn: 'root' })
export class ReportsApiService {
  private readonly base = `${environment.apiUrl}/reports`;

  constructor(private http: HttpClient) {}

  /**
   * #13. Income less expense, per business and combined.
   *
   * ⚠ `422` (`PNL_RANGE_BEFORE_OPENING`) when D does not exist yet, or `from` precedes it —
   * not an empty `ProfitAndLossResponse`. The caller shows that refusal, never a zero report.
   */
  profitAndLoss(from: string, to: string, business?: string): Observable<ProfitAndLossResponse> {
    let params = new HttpParams().set('from', from).set('to', to);
    if (business) {
      params = params.set('business', business);
    }
    return this.http.get<ProfitAndLossResponse>(`${this.base}/profit-and-loss`, { params });
  }

  /** #14. Every account's balance as of a date. `asOf` omitted means today, server-decided. */
  balanceSheet(asOf?: string): Observable<BalanceSheetResponse> {
    const params = asOf ? new HttpParams().set('asOf', asOf) : undefined;
    return this.http.get<BalanceSheetResponse>(`${this.base}/balance-sheet`, { params });
  }

  /**
   * #15. One account's running transaction list, newest first. `404` (`ACCOUNT_NOT_FOUND`)
   * for an unknown code.
   */
  accountLedger(
    accountCode: string,
    from?: string,
    to?: string,
    page = 0,
    size = 20
  ): Observable<SpringPage<LedgerLineResponse>> {
    let params = new HttpParams().set('page', String(page)).set('size', String(size));
    if (from) {
      params = params.set('from', from);
    }
    if (to) {
      params = params.set('to', to);
    }
    return this.http.get<SpringPage<LedgerLineResponse>>(
      `${this.base}/accounts/${encodeURIComponent(accountCode)}/ledger`,
      { params }
    );
  }

  /**
   * #16. One customer's cross-business net position and statement. `404`
   * (`CUSTOMER_NOT_FOUND`) for an unknown id.
   */
  customerStatement(customerId: number, from?: string, to?: string): Observable<CustomerStatementResponse> {
    let params = new HttpParams();
    if (from) {
      params = params.set('from', from);
    }
    if (to) {
      params = params.set('to', to);
    }
    return this.http.get<CustomerStatementResponse>(
      `${this.base}/customers/${customerId}/statement`,
      { params }
    );
  }

  /** #17. The drift/imbalance checks of design-ledger.md §6.4. No parameters, always 200. */
  drift(): Observable<DriftReportResponse> {
    return this.http.get<DriftReportResponse>(`${this.base}/drift`);
  }
}

import { NgModule } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterModule, Routes } from '@angular/router';
import { SectionChromeModule } from '../shared/section-chrome.module';
import { AccountLedgerComponent } from './account-ledger/account-ledger.component';
import { AccountsShellComponent } from './accounts-shell/accounts-shell.component';
import { BalanceSheetComponent } from './balance-sheet/balance-sheet.component';
import { CloseComponent } from './close/close.component';
import { CustomerStatementComponent } from './customer-statement/customer-statement.component';
import { DaySummaryComponent } from './day-summary/day-summary.component';
import { DriftReportComponent } from './drift-report/drift-report.component';
import { ExpensesComponent } from './expenses/expenses.component';
import { ProfitLossComponent } from './profit-loss/profit-loss.component';
import { ReportsHubComponent } from './reports-hub/reports-hub.component';
import { TransfersComponent } from './transfers/transfers.component';
import { UpiComponent } from './upi/upi.component';

/** Artboards 9, 10, 12 (right-hand panel), 13 and 14, plus the one screen of FRD §9 not drawn yet. */
const routes: Routes = [
  {
    path: '',
    component: AccountsShellComponent,
    children: [
      { path: '', redirectTo: 'close', pathMatch: 'full' },
      // ⚠ No `copy` any more: the placeholder this route carried copy for is gone, replaced
      // rather than kept beside the built half. The screen is artboard 9 whole — the count,
      // the difference, the four reasons, the sweep and closing the day.
      { path: 'close', component: CloseComponent },
      // ⚠ No `copy` any more, for the same reason `close` carries none: the placeholder
      // this route stood for is gone, replaced rather than kept beside it. Endpoints 5
      // and 6 of §1.2 — what is still in transit, and recording what the bank credited.
      { path: 'upi', component: UpiComponent },
      // ⚠ No `copy` any more, for the same reason `close` and `upi` carry none: the
      // placeholder this route stood for is gone, replaced rather than kept beside it.
      // Endpoint 7 (artboard 14, whole) — a category, a source and an amount.
      { path: 'expenses', component: ExpensesComponent },
      // ⚠ No `copy` any more, for the same reason `close` and `upi` carry none: the
      // placeholder this route stood for is gone, replaced rather than kept beside it.
      // Endpoint 8 (artboard 13, whole) only — the float top-up half of artboard 12 that
      // used to live here (endpoint 19) moved to `/recharge/float` 2026-12-07, consolidated
      // with the wallet balances and the portal check rather than split across two screens.
      { path: 'transfers', component: TransfersComponent },
      // ⚠ No `copy` any more, for the same reason every other screen on this bar carries
      // none: the placeholder this route stood for is gone, replaced rather than kept
      // beside it. Endpoints 13-17 of §1.4 — a hub (artboard-less; the illustrative sketch
      // canvas drew it first) plus four real screens. The account ledger (#15) is never
      // its own route here — only reached by drilling into a balance-sheet row — which is
      // why `balance-sheet/:accountCode` sits beside `balance-sheet` rather than nested
      // under a shell of its own; both are leaves of this componentless `reports` node.
      {
        path: 'reports',
        children: [
          { path: '', component: ReportsHubComponent },
          { path: 'balance-sheet', component: BalanceSheetComponent },
          { path: 'balance-sheet/:accountCode', component: AccountLedgerComponent },
          { path: 'profit-loss', component: ProfitLossComponent },
          { path: 'customer-statement', component: CustomerStatementComponent },
          { path: 'drift', component: DriftReportComponent }
        ]
      }
    ]
  }
];

@NgModule({
  imports: [SectionChromeModule, FormsModule, RouterModule.forChild(routes)],
  declarations: [
    AccountLedgerComponent,
    AccountsShellComponent,
    BalanceSheetComponent,
    CloseComponent,
    CustomerStatementComponent,
    DaySummaryComponent,
    DriftReportComponent,
    ExpensesComponent,
    ProfitLossComponent,
    ReportsHubComponent,
    TransfersComponent,
    UpiComponent
  ]
})
export class AccountsModule {}

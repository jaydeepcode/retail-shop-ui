import { Component } from '@angular/core';

/**
 * The Reports tab's entry screen — endpoints 13-17 of design-ledger-api.md §1.4.
 *
 * Four real entry points (balance sheet, P&L, customer statement, drift) plus one card
 * that is never a link: the account ledger (#15) is reached only by drilling into a
 * balance-sheet row, never from here — the same shape the illustrative sketch canvas drew
 * (`DNhhSvD4d4jDEpqD3jutsy`, `Main.dc.html`) before any of these screens were built against
 * the real, merged `ReportsController`.
 */
@Component({
  selector: 'app-reports-hub',
  templateUrl: './reports-hub.component.html',
  styleUrl: './reports-hub.component.scss'
})
export class ReportsHubComponent {}

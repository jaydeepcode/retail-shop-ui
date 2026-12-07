import { Component, OnInit } from '@angular/core';
import { Subscription } from 'rxjs';
import { errorSentence } from '../../recharge/services/recharge-error';
import { AccountBalance, BalanceSheetResponse } from '../model/reports.models';
import { ReportsApiService } from '../services/reports-api.service';

/** One `reportGroup`, in the order a reader expects assets, then liabilities, then equity. */
interface Group {
  reportGroup: string;
  label: string;
  accounts: AccountBalance[];
  subtotal: number;
  open: boolean;
}

/** `reportGroup` → a friendly label, in display order. Anything else falls in at the end. */
const GROUP_ORDER: { reportGroup: string; label: string }[] = [
  { reportGroup: 'CASH_AND_BANK', label: 'Cash & bank' },
  { reportGroup: 'RECEIVABLES', label: 'Receivables' },
  { reportGroup: 'FLOAT', label: 'Float' },
  { reportGroup: 'ADVANCES', label: 'Advances (liability)' },
  { reportGroup: 'CUSTOMER_HELD', label: 'Customer-held' },
  { reportGroup: 'EQUITY', label: 'Equity' }
];

const ASSET_GROUPS = new Set(['CASH_AND_BANK', 'RECEIVABLES', 'FLOAT']);

/**
 * Endpoint 14. Every account's balance as of a date, grouped by `reportGroup`.
 *
 * ⚠ **The real response also carries every `INCOME` and `EXPENSE` account**, each with a
 * real, nonzero `balance` once the ledger has traded — confirmed by calling
 * `/reports/balance-sheet` against a running backend, not assumed from the design doc,
 * which only says "every account" and does not say this screen should exclude any of them.
 * A balance sheet is assets, liabilities and equity by definition; it is not that endpoint's
 * job to decide a P&L account does not belong on it. So this screen filters to
 * `accountType` of `ASSET` / `LIABILITY` / `EQUITY` itself, never a `reportGroup` allowlist —
 * the type is what actually distinguishes a balance-sheet account from a P&L one, and a
 * reportGroup allowlist would silently drop a real asset seeded under a group this list
 * has not seen yet.
 */
@Component({
  selector: 'app-balance-sheet',
  templateUrl: './balance-sheet.component.html',
  styleUrl: './balance-sheet.component.scss'
})
export class BalanceSheetComponent implements OnInit {
  loading = true;
  loadError = '';
  asOf = '';
  asOfInput = '';

  groups: Group[] = [];
  totalAssets = 0;
  totalLiabilities = 0;
  totalEquity = 0;

  private subscriptions = new Subscription();

  constructor(private api: ReportsApiService) {}

  ngOnInit(): void {
    this.asOfInput = todayIso();
    this.load();
  }

  load(): void {
    this.loading = true;
    this.loadError = '';
    this.subscriptions.add(
      this.api.balanceSheet(this.asOfInput || undefined).subscribe({
        next: (response) => this.apply(response),
        error: (error) => {
          this.loading = false;
          this.loadError = errorSentence(error);
        }
      })
    );
  }

  onAsOfChanged(): void {
    this.load();
  }

  toggleGroup(group: Group): void {
    group.open = !group.open;
  }

  get allOpen(): boolean {
    return this.groups.length > 0 && this.groups.every((g) => g.open);
  }

  toggleAll(): void {
    const next = !this.allOpen;
    this.groups.forEach((g) => (g.open = next));
  }

  /** The asset groups as a share of total assets, for the composition bar. */
  get assetComposition(): { label: string; amount: number; share: number }[] {
    if (this.totalAssets <= 0) {
      return [];
    }
    return this.groups
      .filter((g) => ASSET_GROUPS.has(g.reportGroup) && g.subtotal > 0)
      .map((g) => ({ label: g.label, amount: g.subtotal, share: (g.subtotal / this.totalAssets) * 100 }));
  }

  /** Assets equal liabilities plus equity, compared in paise to dodge float drift. */
  get balances(): boolean {
    const assets = Math.round(this.totalAssets * 100);
    const other = Math.round((this.totalLiabilities + this.totalEquity) * 100);
    return assets === other;
  }

  trackByGroup(_index: number, group: Group): string {
    return group.reportGroup;
  }

  trackByAccount(_index: number, account: AccountBalance): string {
    return account.accountCode;
  }

  private apply(response: BalanceSheetResponse): void {
    this.loading = false;
    this.asOf = response.asOf;

    const balanceSheetAccounts = response.accounts.filter(
      (a) => a.accountType === 'ASSET' || a.accountType === 'LIABILITY' || a.accountType === 'EQUITY'
    );

    const byGroup = new Map<string, AccountBalance[]>();
    for (const account of balanceSheetAccounts) {
      const list = byGroup.get(account.reportGroup) ?? [];
      list.push(account);
      byGroup.set(account.reportGroup, list);
    }

    const known = GROUP_ORDER.filter((g) => byGroup.has(g.reportGroup));
    const unknown = [...byGroup.keys()]
      .filter((code) => !GROUP_ORDER.some((g) => g.reportGroup === code))
      .map((code) => ({ reportGroup: code, label: code }));

    const previousOpen = new Map(this.groups.map((g) => [g.reportGroup, g.open]));
    this.groups = [...known, ...unknown].map(({ reportGroup, label }) => {
      const accounts = byGroup.get(reportGroup) ?? [];
      return {
        reportGroup,
        label,
        accounts,
        subtotal: sum(accounts.map((a) => a.balance)),
        open: previousOpen.get(reportGroup) ?? false
      };
    });

    this.totalAssets = sum(
      balanceSheetAccounts.filter((a) => a.accountType === 'ASSET').map((a) => a.balance)
    );
    this.totalLiabilities = sum(
      balanceSheetAccounts.filter((a) => a.accountType === 'LIABILITY').map((a) => a.balance)
    );
    this.totalEquity = sum(
      balanceSheetAccounts.filter((a) => a.accountType === 'EQUITY').map((a) => a.balance)
    );
  }
}

function sum(values: number[]): number {
  const paise = values.reduce((total, value) => total + Math.round(value * 100), 0);
  return paise / 100;
}

function todayIso(): string {
  const date = new Date();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

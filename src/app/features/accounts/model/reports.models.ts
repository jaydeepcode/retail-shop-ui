/**
 * The wire shapes of `ReportsController` — endpoints 13-17 of design-ledger-api.md §1.4.
 * Mirrors `reports/model/response/*.java` field for field.
 *
 * ⚠ These were drawn once from an illustrative sketch that predated the real records and
 * invented fields the API does not return — see `next-session-s7-web-reports.md`'s four
 * corrections. Every interface below is read from the real `*.java` records, not from that
 * sketch; do not add a field back in because an earlier mockup drew it.
 */

// ---------------------------------------------------------------------------
// Endpoint 13 — GET /reports/profit-and-loss
// ---------------------------------------------------------------------------

export interface BusinessFigures {
  businessCode: string;
  income: number;
  expense: number;
  netProfit: number;
}

/**
 * ⚠ **No per-account breakdown.** `byBusiness` is the only split this endpoint returns —
 * nothing at the `INC_WATER_TRIP` / `EXP_ELEC_WATER` level. A collapsible "Income accounts" /
 * "Expense accounts" list has nothing to expand into; don't build one.
 *
 * Never requested for a range starting before D — that is a `422` (`PNL_RANGE_BEFORE_OPENING`),
 * not an empty instance of this interface.
 */
export interface ProfitAndLossResponse {
  from: string;
  to: string;
  totalIncome: number;
  totalExpense: number;
  netProfit: number;
  byBusiness: BusinessFigures[];
}

// ---------------------------------------------------------------------------
// Endpoint 14 — GET /reports/balance-sheet
// ---------------------------------------------------------------------------

export interface AccountBalance {
  accountCode: string;
  displayName: string;
  accountType: string;
  businessCode: string;
  reportGroup: string;
  balance: number;
}

/** Every account's balance as of a date, grouped client-side by `reportGroup`. */
export interface BalanceSheetResponse {
  asOf: string;
  accounts: AccountBalance[];
}

// ---------------------------------------------------------------------------
// Endpoint 15 — GET /reports/accounts/{accountCode}/ledger
// ---------------------------------------------------------------------------

/**
 * `ReportsController.accountLedger` returns Spring Data's own `Page<T>` directly rather
 * than the recharge module's `PageResponse` DTO, and this app has no Jackson module
 * reshaping that — confirmed by calling the real endpoint — so the wire shape is Spring's
 * default `PageImpl` serialization, not the flat `{content, page, size, …}` shape
 * `PageResponse<T>` in `recharge.models.ts` describes. Only the fields this app reads are
 * declared; `pageable` and `sort` exist on the wire but nothing here needs them.
 */
export interface SpringPage<T> {
  content: T[];
  number: number;
  size: number;
  totalElements: number;
  totalPages: number;
  first: boolean;
  last: boolean;
}

/**
 * One row of an account's running transaction list, newest first.
 *
 * `runningBalance` is signed in the account's own normal direction — the same convention
 * `acc_account_balance` uses — rather than always debit-positive, so a reader does not have
 * to know the account's type to tell whether it is growing or shrinking.
 */
export interface LedgerLineResponse {
  voucherId: number;
  voucherDate: string;
  voucherDttm: string;
  narration: string | null;
  sourceType: string | null;
  sourceRef: string | null;
  lineId: number;
  drAmount: number;
  crAmount: number;
  partyCustId: number | null;
  lineNarration: string | null;
  runningBalance: number;
}

// ---------------------------------------------------------------------------
// Endpoint 16 — GET /reports/customers/{customerId}/statement
// ---------------------------------------------------------------------------

/**
 * One line of a customer's cross-business statement.
 *
 * ⚠ **No running balance and no business label** — only `accountCode` (e.g. `AR_WATER`).
 * Both the running balance shown on screen and the business chip are computed client-side;
 * see `customer-statement.component.ts`. Do not ask the backend to add either without
 * checking with the owner first (correction #2 of `next-session-s7-web-reports.md`).
 */
export interface StatementLine {
  voucherId: number;
  voucherDate: string;
  accountCode: string;
  drAmount: number;
  crAmount: number;
  lineNarration: string | null;
}

/**
 * One customer's position across every business — `AR_WATER`, `AR_RECHARGE`, `AR_TICKET`
 * and the `ADV_*` accounts together.
 *
 * ⚠ **One signed `netPosition`, not an owed/advance pair.** Positive means the customer owes
 * the shop; negative means the shop holds an advance. This is deliberately not the two-number
 * shape the recharge module's own credit screen uses.
 */
export interface CustomerStatementResponse {
  customerId: number;
  customerName: string;
  netPosition: number;
  lines: StatementLine[];
}

// ---------------------------------------------------------------------------
// Endpoint 17 — GET /reports/drift
// ---------------------------------------------------------------------------

/** Query 1: a voucher whose legs do not sum, or that was never sealed. */
export interface UnbalancedVoucher {
  voucherId: number;
  dr: number;
  cr: number;
}

/** Query 3: a water customer whose cached tally disagrees with AR_WATER. */
export interface WaterBalanceDrift {
  custId: number;
  cachedBalance: number;
  ledgerBalance: number;
}

/** Query 4: a recharge sale whose voucher disagrees with its cached total. */
export interface RechargeAmountDrift {
  txnId: number;
  txnTotalAmt: number;
  voucherDr: number;
}

/** Query 5: an operational sale with no voucher at all — the silent-miss detector. */
export interface MissingVoucher {
  txnId: number;
  txnDttm: string;
  txnTotalAmt: number;
}

/** Query 6: a float's face table disagrees with its GL cost balance. */
export interface FloatDrift {
  accountCode: string;
  glCost: number;
  costSum: number;
}

/**
 * The drift/imbalance checks of `design-ledger.md` §6.4, as one response.
 *
 * ⚠ **Four typed lists plus one balance figure, not six independent pass/fail checks.**
 * Every list is empty on a clean ledger; a nonempty one names the rows that drifted rather
 * than just a count.
 *
 * ⚠ **When `openingDate` is `null`, `recharge` and `missingVouchers` are ALWAYS empty** —
 * not because nothing drifted, but because neither query has a go-live date to filter from
 * yet. Render that as "not applicable until the ledger is opened", never as "no drift found"
 * — an empty list there would otherwise read as a clean check that was never actually run.
 */
export interface DriftReportResponse {
  openingDate: string | null;
  unbalancedOrUnsealedVouchers: UnbalancedVoucher[];
  ledgerNetBalance: number;
  water: WaterBalanceDrift[];
  recharge: RechargeAmountDrift[];
  missingVouchers: MissingVoucher[];
  floats: FloatDrift[];
}

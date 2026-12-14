import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { ComponentFixture, TestBed, fakeAsync, tick } from '@angular/core/testing';
import { FormsModule } from '@angular/forms';
import { environment } from '../../../../environments/environment';
import {
  AccountPreview,
  AccountResponse,
  ClosePreviewResponse,
  ReconciliationResponse,
  SharedConfigResponse,
  VoucherResponse
} from '../../accounts/model/accounts.models';
import { FloatComponent } from './float.component';

const base = environment.apiUrl;

function account(overrides: Partial<AccountResponse>): AccountResponse {
  return {
    accountCode: 'X',
    displayName: 'X',
    accountType: 'ASSET',
    businessCode: 'SHARED',
    reportGroup: 'CASH_AND_BANK',
    cashPool: null,
    isPoolPrimary: false,
    allowManual: true,
    requiresParty: false,
    reconcilable: true,
    floatPattern: null,
    sortOrder: 0,
    ...overrides
  };
}

/** V21's actual seed, trimmed to what this screen's pickers care about. */
function accountsResponse(): AccountResponse[] {
  return [
    account({ accountCode: 'CASH_SAFE', displayName: 'Cash-Safe', sortOrder: 125 }),
    account({ accountCode: 'BANK_JANATA', displayName: 'Janata Sahakari Bank', sortOrder: 130 }),
    account({
      accountCode: 'FLOAT_ARTL',
      displayName: 'Airtel Float',
      reportGroup: 'FLOAT',
      allowManual: false,
      floatPattern: 'BONUS_TOPUP',
      sortOrder: 900
    }),
    account({
      accountCode: 'FLOAT_RJIO',
      displayName: 'Jio Float',
      reportGroup: 'FLOAT',
      allowManual: false,
      floatPattern: 'BONUS_TOPUP',
      sortOrder: 910
    }),
    account({
      accountCode: 'FLOAT_VI',
      displayName: 'Vi Float',
      reportGroup: 'FLOAT',
      allowManual: false,
      floatPattern: 'BONUS_TOPUP',
      sortOrder: 920
    }),
    account({
      accountCode: 'FLOAT_A1TOPUP',
      displayName: 'A1Topup Float',
      reportGroup: 'FLOAT',
      allowManual: false,
      floatPattern: 'TXN_RATE',
      sortOrder: 930
    })
  ];
}

function accountPreview(overrides: Partial<AccountPreview>): AccountPreview {
  return {
    accountCode: 'X',
    displayName: 'X',
    derivedBalance: 0,
    faceLedger: null,
    lastClosedAt: null,
    lastReconDate: null,
    ...overrides
  };
}

function previewResponse(accounts: AccountPreview[] = []): ClosePreviewResponse {
  return { pools: [], accounts };
}

function config(overrides: Partial<SharedConfigResponse> = {}): SharedConfigResponse {
  return { changeDisplayThreshold: 5, floatImpsFee: 5, ...overrides };
}

function voucher(overrides: Partial<VoucherResponse> = {}): VoucherResponse {
  return {
    voucherId: 9201,
    voucherType: 'PURCHASE',
    voucherDate: '2026-12-07',
    voucherDttm: '2026-12-07T10:00:00',
    narration: 'Float top-up',
    sourceType: null,
    sourceRef: null,
    reversesVoucherId: null,
    sealedAt: '2026-12-07T10:00:00',
    legs: [
      { lineNo: 1, accountCode: 'FLOAT_A1TOPUP', dr: 10000, cr: 0, partyCustId: null, paymentMethod: null, lineNarration: null },
      { lineNo: 2, accountCode: 'CASH_SAFE', dr: 0, cr: 10000, partyCustId: null, paymentMethod: null, lineNarration: null }
    ],
    replayed: false,
    ...overrides
  };
}

function reconciliation(overrides: Partial<ReconciliationResponse> = {}): ReconciliationResponse {
  return {
    reconId: 501,
    accountCode: 'FLOAT_ARTL',
    reconDate: '2026-12-07',
    countedAmount: 2000,
    ledgerAmount: 2000,
    varianceAmount: 0,
    faceCounted: 2060,
    faceLedger: 2060,
    note: null,
    varianceVoucherId: null,
    closedAt: '2026-12-07T10:00:00',
    ...overrides
  };
}

describe('FloatComponent', () => {
  let fixture: ComponentFixture<FloatComponent>;
  let float: FloatComponent;
  let http: HttpTestingController;

  function open(
    accounts = accountsResponse(),
    preview = previewResponse([
      accountPreview({ accountCode: 'FLOAT_ARTL', displayName: 'Airtel Float', derivedBalance: 2000 }),
      accountPreview({ accountCode: 'FLOAT_RJIO', displayName: 'Jio Float', derivedBalance: 0 }),
      accountPreview({ accountCode: 'FLOAT_VI', displayName: 'Vi Float', derivedBalance: 0 }),
      accountPreview({ accountCode: 'FLOAT_A1TOPUP', displayName: 'A1Topup Float', derivedBalance: 5000 })
    ]),
    cfg = config()
  ): void {
    fixture.detectChanges();
    http.expectOne(`${base}/accounts`).flush(accounts);
    http.expectOne(`${base}/accounts/close-preview`).flush(preview);
    http.expectOne(`${base}/config`).flush(cfg);
    fixture.detectChanges();
  }

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [HttpClientTestingModule, FormsModule],
      declarations: [FloatComponent]
    }).compileComponents();

    fixture = TestBed.createComponent(FloatComponent);
    float = fixture.componentInstance;
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  // -- The pickers --------------------------------------------------------

  it('offers the four FLOAT_* accounts by floatPattern, never by a hardcoded code list', () => {
    open();
    const codes = float.floatAccounts.map((a) => a.accountCode);
    expect(codes).toEqual(['FLOAT_ARTL', 'FLOAT_RJIO', 'FLOAT_VI', 'FLOAT_A1TOPUP']);
  });

  it('defaults the selected float to the first one', () => {
    open();
    expect(float.selectedFloat).toBe('FLOAT_ARTL');
    expect(float.selectedIsBonusWallet).toBe(true);
  });

  it('reads each tile\'s balance from the close-preview call, not the accounts list', () => {
    open();
    expect(float.balanceOf('FLOAT_ARTL')).toBe(2000);
    expect(float.balanceOf('FLOAT_A1TOPUP')).toBe(5000);
  });

  it('reads each tile\'s face ledger from the close-preview call, null when absent', () => {
    open(
      accountsResponse(),
      previewResponse([
        accountPreview({ accountCode: 'FLOAT_ARTL', displayName: 'Airtel Float', derivedBalance: 2000, faceLedger: 2060 }),
        accountPreview({ accountCode: 'FLOAT_A1TOPUP', displayName: 'A1Topup Float', derivedBalance: 5000 })
      ])
    );
    expect(float.faceLedgerOf('FLOAT_ARTL')).toBe(2060);
    expect(float.faceLedgerOf('FLOAT_A1TOPUP')).toBeNull();
  });

  it('clears a stale costPaid and recon figure when the selected float changes', () => {
    open();
    float.topupCostPaidInput = '2,000';
    float.reconFaceInput = '2,060';
    float.selectFloat('FLOAT_A1TOPUP');
    expect(float.topupCostPaidInput).toBe('');
    expect(float.reconFaceInput).toBe('');
    expect(float.selectedIsBonusWallet).toBe(false);
  });

  // -- The top-up, endpoint 19, a TXN_RATE wallet --------------------------

  it('sends transferFee: 0 for a cash top-up on a TXN_RATE wallet, with no costPaid', () => {
    open();
    float.selectFloat('FLOAT_A1TOPUP');
    float.topupAmountInput = '10,000';
    float.topupDateInput = '2026-10-04';
    float.chooseTopupPaidFrom('CASH_SAFE');

    expect(float.topupIsCash).toBe(true);
    expect(float.canSubmitTopup).toBe(true);

    float.submitTopup();
    const request = http.expectOne(`${base}/vouchers/purchases`);
    expect(request.request.headers.get('Idempotency-Key')).toBeTruthy();
    expect(request.request.body).toEqual({
      voucherDate: '2026-10-04',
      floatAccountCode: 'FLOAT_A1TOPUP',
      amount: 10000,
      sourceAccountCode: 'CASH_SAFE',
      transferFee: 0
    });
    request.flush(voucher(), { status: 201, statusText: 'Created' });
    // The top-up re-reads balances — another close-preview call follows.
    http.expectOne(`${base}/accounts/close-preview`).flush(previewResponse());
  });

  it('treats a 409 on the top-up as the answer it carries and mints a fresh key', () => {
    open();
    float.selectFloat('FLOAT_A1TOPUP');
    float.topupAmountInput = '10,000';
    float.chooseTopupPaidFrom('CASH_SAFE');
    float.submitTopup();

    const first = http.expectOne(`${base}/vouchers/purchases`);
    const firstKey = first.request.headers.get('Idempotency-Key');
    first.flush(voucher({ replayed: true }), { status: 409, statusText: 'Conflict' });
    http.expectOne(`${base}/accounts/close-preview`).flush(previewResponse());
    fixture.detectChanges();

    expect(float.topupError).toBe('');
    expect(float.topupResult?.replayed).toBe(true);

    float.topupAmountInput = '2,000';
    float.submitTopup();
    const second = http.expectOne(`${base}/vouchers/purchases`);
    expect(second.request.headers.get('Idempotency-Key')).not.toBe(firstKey);
    second.flush(voucher({ voucherId: 9203 }), { status: 201, statusText: 'Created' });
    http.expectOne(`${base}/accounts/close-preview`).flush(previewResponse());
  });

  // -- The top-up, a BONUS_TOPUP wallet -------------------------------------

  it('refuses to submit a BONUS_TOPUP wallet without costPaid', () => {
    open();
    float.topupAmountInput = '2,060';
    float.chooseTopupPaidFrom('CASH_SAFE');
    expect(float.selectedIsBonusWallet).toBe(true);
    expect(float.canSubmitTopup).toBe(false);
  });

  it('refuses, client-side, a costPaid exceeding the face credited', () => {
    open();
    float.topupAmountInput = '2,060';
    float.topupCostPaidInput = '2,100';
    float.chooseTopupPaidFrom('CASH_SAFE');
    expect(float.topupCostPaidExceedsAmount).toBe(true);
    expect(float.canSubmitTopup).toBe(false);
  });

  it('sends costPaid for a bonus wallet and posts the cost, not the face, as the total out', () => {
    open();
    float.topupAmountInput = '2,060';
    float.topupCostPaidInput = '2,000';
    float.topupDateInput = '2026-12-07';
    float.chooseTopupPaidFrom('CASH_SAFE');

    expect(float.topupBonus).toBe(60);
    expect(float.topupTotalOut).toBe(2000);

    float.submitTopup();
    const request = http.expectOne(`${base}/vouchers/purchases`);
    expect(request.request.body).toEqual({
      voucherDate: '2026-12-07',
      floatAccountCode: 'FLOAT_ARTL',
      amount: 2060,
      sourceAccountCode: 'CASH_SAFE',
      transferFee: 0,
      costPaid: 2000
    });
    request.flush(voucher({ voucherId: 9301 }), { status: 201, statusText: 'Created' });
    http.expectOne(`${base}/accounts/close-preview`).flush(previewResponse());
  });

  it('refuses a free top-up (costPaid 0) without a narration, requires one, then allows it', () => {
    open();
    float.topupAmountInput = '2,060';
    float.topupCostPaidInput = '0';
    float.topupDateInput = '2026-12-07';
    float.chooseTopupPaidFrom('CASH_SAFE');

    expect(float.topupCostPaid).toBe(0);
    expect(float.topupNarrationRequired).toBe(true);
    expect(float.canSubmitTopup).toBe(false);

    float.topupNarrationInput = '   ';
    expect(float.canSubmitTopup).toBe(false);

    float.topupNarrationInput = 'Sale incentive — operator credited full face, no cash paid';
    expect(float.canSubmitTopup).toBe(true);
  });

  it('does not require a narration for an ordinary at-parity bonus-wallet top-up', () => {
    open();
    float.topupAmountInput = '2,060';
    float.topupCostPaidInput = '2,060';
    float.topupDateInput = '2026-12-07';
    float.chooseTopupPaidFrom('CASH_SAFE');

    expect(float.topupNarrationRequired).toBe(false);
    expect(float.canSubmitTopup).toBe(true);
  });

  it('sends narration only when typed, for a free top-up', () => {
    open();
    float.topupAmountInput = '2,060';
    float.topupCostPaidInput = '0';
    float.topupDateInput = '2026-12-07';
    float.chooseTopupPaidFrom('CASH_SAFE');
    float.topupNarrationInput = 'Sale incentive, no cash paid';

    float.submitTopup();
    const request = http.expectOne(`${base}/vouchers/purchases`);
    expect(request.request.body).toEqual({
      voucherDate: '2026-12-07',
      floatAccountCode: 'FLOAT_ARTL',
      amount: 2060,
      sourceAccountCode: 'CASH_SAFE',
      transferFee: 0,
      costPaid: 0,
      narration: 'Sale incentive, no cash paid'
    });
    request.flush(voucher({ voucherId: 9302 }), { status: 201, statusText: 'Created' });
    http.expectOne(`${base}/accounts/close-preview`).flush(previewResponse());
  });

  it('clears the narration once the top-up posts or the selected float changes', () => {
    open();
    float.topupAmountInput = '2,060';
    float.topupCostPaidInput = '0';
    float.topupDateInput = '2026-12-07';
    float.chooseTopupPaidFrom('CASH_SAFE');
    float.topupNarrationInput = 'Sale incentive, no cash paid';

    float.submitTopup();
    http.expectOne(`${base}/vouchers/purchases`).flush(voucher({ voucherId: 9303 }), { status: 201, statusText: 'Created' });
    http.expectOne(`${base}/accounts/close-preview`).flush(previewResponse());
    expect(float.topupNarrationInput).toBe('');

    float.topupNarrationInput = 'left over';
    float.selectFloat('FLOAT_A1TOPUP');
    expect(float.topupNarrationInput).toBe('');
  });

  it('still refuses a bonus wallet top-up with a negative or unreadable costPaid', () => {
    open();
    float.topupAmountInput = '2,060';
    float.chooseTopupPaidFrom('CASH_SAFE');

    // parseRupees' digits-only regex can't produce a negative number from typed input —
    // a leading "-" already lands here, as unreadable, not as a parsed negative value.
    float.topupCostPaidInput = '-1';
    expect(float.topupCostPaid).toBeNull();
    expect(float.canSubmitTopup).toBe(false);

    float.topupCostPaidInput = 'abc';
    expect(float.topupCostPaid).toBeNull();
    expect(float.canSubmitTopup).toBe(false);
  });

  it('shows the zero-cost hint when costPaid is exactly 0 on a bonus wallet, not otherwise', () => {
    open();
    float.topupAmountInput = '2,060';
    float.topupCostPaidInput = '2,000';
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).not.toContain('No cash actually leaves this account');

    float.topupCostPaidInput = '0';
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('No cash actually leaves this account');
  });

  // -- The top-up, IMPS vs UPI on a bank-sourced top-up ---------------------

  it('defaults a bank-sourced top-up to IMPS and charges the configured fee', () => {
    open();
    float.selectFloat('FLOAT_A1TOPUP');
    float.topupAmountInput = '10,000';
    float.topupDateInput = '2026-10-04';
    float.chooseTopupPaidFrom('BANK_JANATA');

    expect(float.topupIsCash).toBe(false);
    expect(float.topupTransferMethod).toBe('IMPS');
    expect(float.topupFee).toBe(5);

    float.submitTopup();
    const request = http.expectOne(`${base}/vouchers/purchases`);
    expect(request.request.body).toEqual({
      voucherDate: '2026-10-04',
      floatAccountCode: 'FLOAT_A1TOPUP',
      amount: 10000,
      sourceAccountCode: 'BANK_JANATA',
      transferFee: 5
    });
    request.flush(voucher(), { status: 201, statusText: 'Created' });
    http.expectOne(`${base}/accounts/close-preview`).flush(previewResponse());
  });

  it('sends transferFee: 0 for a bank-sourced top-up sent by UPI', () => {
    open();
    float.selectFloat('FLOAT_A1TOPUP');
    float.topupAmountInput = '10,000';
    float.topupDateInput = '2026-10-04';
    float.chooseTopupPaidFrom('BANK_JANATA');
    float.chooseTopupTransferMethod('UPI');

    expect(float.topupFee).toBe(0);

    float.submitTopup();
    const request = http.expectOne(`${base}/vouchers/purchases`);
    expect(request.request.body).toEqual({
      voucherDate: '2026-10-04',
      floatAccountCode: 'FLOAT_A1TOPUP',
      amount: 10000,
      sourceAccountCode: 'BANK_JANATA',
      transferFee: 0
    });
    request.flush(voucher(), { status: 201, statusText: 'Created' });
    http.expectOne(`${base}/accounts/close-preview`).flush(previewResponse());
  });

  it('resets the transfer method to IMPS when the paying account changes', () => {
    open();
    float.chooseTopupPaidFrom('BANK_JANATA');
    float.chooseTopupTransferMethod('UPI');
    expect(float.topupTransferMethod).toBe('UPI');

    float.chooseTopupPaidFrom('CASH_SAFE');
    float.chooseTopupPaidFrom('BANK_JANATA');
    expect(float.topupTransferMethod).toBe('IMPS');
  });

  it('resets the transfer method to IMPS when the selected float changes', () => {
    open();
    float.chooseTopupPaidFrom('BANK_JANATA');
    float.chooseTopupTransferMethod('UPI');
    float.selectFloat('FLOAT_A1TOPUP');
    expect(float.topupTransferMethod).toBe('IMPS');
  });

  // -- Pre-filling costPaid from GET /vouchers/purchases/expected-cost -----

  it('pre-fills costPaid with expectedCostPaid once amount is typed, on a bonus wallet', fakeAsync(() => {
    open();
    float.topupAmountInput = '1,030';
    float.onTopupAmountChanged();
    tick(250);

    const request = http.expectOne(
      (r) => r.url === `${base}/vouchers/purchases/expected-cost`
        && r.params.get('floatAccountCode') === 'FLOAT_ARTL'
        && r.params.get('amount') === '1030.00'
    );
    request.flush({ floatAccountCode: 'FLOAT_ARTL', operatorCode: 'ARTL', ratePct: 3, expectedCostPaid: 999.10 });

    expect(float.topupCostPaidInput).toBe('999.10');
  }));

  it('leaves costPaid untouched when expected-cost comes back null (no rate on file)', fakeAsync(() => {
    open();
    float.topupAmountInput = '1,030';
    float.onTopupAmountChanged();
    tick(250);

    http.expectOne((r) => r.url === `${base}/vouchers/purchases/expected-cost`)
      .flush({ floatAccountCode: 'FLOAT_ARTL', operatorCode: 'ARTL', ratePct: null, expectedCostPaid: null });

    expect(float.topupCostPaidInput).toBe('');
  }));

  it('does not call expected-cost for a TXN_RATE wallet — it has no costPaid field to fill', fakeAsync(() => {
    open();
    float.selectFloat('FLOAT_A1TOPUP');
    float.topupAmountInput = '10,000';
    float.onTopupAmountChanged();
    tick(250);

    http.expectNone((r) => r.url === `${base}/vouchers/purchases/expected-cost`);
    expect(float.topupCostPaidInput).toBe('');
  }));

  it('stops pre-filling once the staff types into costPaid themselves, even if amount changes again', fakeAsync(() => {
    open();
    float.topupAmountInput = '1,030';
    float.onTopupAmountChanged();
    tick(250);
    http.expectOne((r) => r.url === `${base}/vouchers/purchases/expected-cost`)
      .flush({ floatAccountCode: 'FLOAT_ARTL', operatorCode: 'ARTL', ratePct: 3, expectedCostPaid: 999.10 });
    expect(float.topupCostPaidInput).toBe('999.10');

    float.topupCostPaidInput = '950.00';
    float.onTopupCostPaidChanged();

    float.topupAmountInput = '2,060';
    float.onTopupAmountChanged();
    tick(250);
    http.expectNone((r) => r.url === `${base}/vouchers/purchases/expected-cost`);
    expect(float.topupCostPaidInput).toBe('950.00');
  }));

  it('does not block submission when the staff\'s costPaid disagrees with the pre-fill', () => {
    open();
    float.topupAmountInput = '1,030';
    float.topupCostPaidInput = '100'; // the real typo this whole feature exists to catch early
    float.chooseTopupPaidFrom('CASH_SAFE');

    expect(float.canSubmitTopup).toBe(true);
  });

  it('re-probes expected-cost, fresh, after switching floats', fakeAsync(() => {
    open();
    float.topupAmountInput = '1,030';
    float.onTopupAmountChanged();
    tick(250);
    http.expectOne((r) => r.url === `${base}/vouchers/purchases/expected-cost`)
      .flush({ floatAccountCode: 'FLOAT_ARTL', operatorCode: 'ARTL', ratePct: 3, expectedCostPaid: 999.10 });

    float.selectFloat('FLOAT_RJIO');
    expect(float.topupCostPaidInput).toBe('');
    float.topupAmountInput = '515';
    float.onTopupAmountChanged();
    tick(250);

    const second = http.expectOne(
      (r) => r.url === `${base}/vouchers/purchases/expected-cost` && r.params.get('floatAccountCode') === 'FLOAT_RJIO'
    );
    second.flush({ floatAccountCode: 'FLOAT_RJIO', operatorCode: 'RJIO', ratePct: 3, expectedCostPaid: 499.55 });
    expect(float.topupCostPaidInput).toBe('499.55');
  }));

  // -- The portal check, endpoint 4 -----------------------------------------

  it('sends countedAmount as the float\'s own ledger balance, never a typed figure, and no explained block', () => {
    open();
    float.reconFaceInput = '2,060';
    float.reconDateInput = '2026-12-07';
    float.submitRecon();

    const request = http.expectOne(`${base}/accounts/FLOAT_ARTL/reconciliations`);
    expect(request.request.body).toEqual({
      reconDate: '2026-12-07',
      countedAmount: 2000,
      faceCounted: 2060
    });
    request.flush(reconciliation(), { status: 201, statusText: 'Created' });
    http.expectOne(`${base}/accounts/close-preview`).flush(previewResponse());
  });

  it('shows "agrees" when the portal matches the books\' face ledger', () => {
    open();
    float.reconFaceInput = '2,060';
    float.submitRecon();
    http.expectOne(`${base}/accounts/FLOAT_ARTL/reconciliations`)
      .flush(reconciliation({ faceCounted: 2060, faceLedger: 2060 }), { status: 201, statusText: 'Created' });
    http.expectOne(`${base}/accounts/close-preview`).flush(previewResponse());

    expect(float.reconAgrees).toBe(true);
    expect(float.reconPortalAhead).toBe(false);
    expect(float.reconBooksAhead).toBe(false);
  });

  it('flags "portal ahead" and prefills the top-up\'s face field with the drift', () => {
    open();
    float.reconFaceInput = '2,120';
    float.submitRecon();
    http.expectOne(`${base}/accounts/FLOAT_ARTL/reconciliations`)
      .flush(reconciliation({ faceCounted: 2120, faceLedger: 2060 }), { status: 201, statusText: 'Created' });
    http.expectOne(`${base}/accounts/close-preview`).flush(previewResponse());

    expect(float.reconPortalAhead).toBe(true);
    expect(float.reconDrift).toBe(60);

    float.fixWithTopup();
    expect(float.topupAmountInput).toBe('60');
  });

  it('flags "books ahead" after the fact with no correction attempted, when the preview '
      + "didn't know the drift in advance", () => {
    open(); // default preview: FLOAT_ARTL.faceLedger is unknown (null)
    float.reconFaceInput = '2,000';
    float.submitRecon();

    const request = http.expectOne(`${base}/accounts/FLOAT_ARTL/reconciliations`);
    expect(request.request.body.explained).toBeUndefined();
    request.flush(reconciliation({ faceCounted: 2000, faceLedger: 2060 }), { status: 201, statusText: 'Created' });
    http.expectOne(`${base}/accounts/close-preview`).flush(previewResponse());

    expect(float.reconBooksAhead).toBe(true);
    expect(float.reconPortalAhead).toBe(false);
    expect(float.reconFaceAdjustmentPosted).toBeNull();
  });

  // -- "Books ahead", known from the preview — the FACE_ADJUSTMENT path (log §25) ----------

  function openWithKnownFaceLedger(faceLedger: number): void {
    open(accountsResponse(), previewResponse([
      accountPreview({
        accountCode: 'FLOAT_ARTL', displayName: 'Airtel Float', derivedBalance: 2000, faceLedger
      }),
      accountPreview({ accountCode: 'FLOAT_RJIO', displayName: 'Jio Float', derivedBalance: 0 }),
      accountPreview({ accountCode: 'FLOAT_VI', displayName: 'Vi Float', derivedBalance: 0 }),
      accountPreview({ accountCode: 'FLOAT_A1TOPUP', displayName: 'A1Topup Float', derivedBalance: 5000 })
    ]));
  }

  it('shows the books-ahead drift BEFORE submitting, from the preview\'s faceLedger alone', () => {
    openWithKnownFaceLedger(2060);
    float.reconFaceInput = '2,000';

    expect(float.reconPreviewBooksAhead).toBe(true);
    expect(float.reconPreviewDrift).toBe(60);
    expect(float.reconNoteRequired).toBe(false);
    expect(float.reconSubmitLabel).toBe('Check it & post the correction');
  });

  it('posts explained.reason=FACE_ADJUSTMENT, direction OUT, in the SAME call that '
      + 'records the check — at or under ₹200, with no note required', () => {
    openWithKnownFaceLedger(2060);
    float.reconFaceInput = '2,000';
    float.reconDateInput = '2026-12-07';

    expect(float.canSubmitRecon).toBe(true);

    float.submitRecon();
    const request = http.expectOne(`${base}/accounts/FLOAT_ARTL/reconciliations`);
    expect(request.request.body).toEqual({
      reconDate: '2026-12-07',
      countedAmount: 2000,
      faceCounted: 2000,
      explained: { direction: 'OUT', reason: 'FACE_ADJUSTMENT', amount: 60 }
    });
    request.flush(reconciliation({ faceCounted: 2000, faceLedger: 2060 }), { status: 201, statusText: 'Created' });
    http.expectOne(`${base}/accounts/close-preview`).flush(previewResponse());

    expect(float.reconBooksAhead).toBe(true);
    expect(float.reconFaceAdjustmentPosted).toBe(60);
  });

  it('refuses to submit a correction over ₹200 without a note, then sends it once one is typed', () => {
    openWithKnownFaceLedger(2500);
    float.reconFaceInput = '2,000'; // drift = 500, over the ₹200 threshold
    float.reconDateInput = '2026-12-07';

    expect(float.reconNoteRequired).toBe(true);
    expect(float.canSubmitRecon).toBe(false);

    float.reconNoteInput = 'Portal double-counted a reversal';
    expect(float.canSubmitRecon).toBe(true);

    float.submitRecon();
    const request = http.expectOne(`${base}/accounts/FLOAT_ARTL/reconciliations`);
    expect(request.request.body).toEqual({
      reconDate: '2026-12-07',
      countedAmount: 2000,
      faceCounted: 2000,
      explained: { direction: 'OUT', reason: 'FACE_ADJUSTMENT', amount: 500 },
      note: 'Portal double-counted a reversal'
    });
    request.flush(reconciliation({ faceCounted: 2000, faceLedger: 2500 }), { status: 201, statusText: 'Created' });
    http.expectOne(`${base}/accounts/close-preview`).flush(previewResponse());

    expect(float.reconFaceAdjustmentPosted).toBe(500);
  });

  it('⚠ a 409 on an attempted correction carries the ORIGINAL, unexplained row — and says '
      + "so, rather than rendering it as if the correction had posted", () => {
    openWithKnownFaceLedger(2060);
    float.reconFaceInput = '2,000';
    float.submitRecon();

    http.expectOne(`${base}/accounts/FLOAT_ARTL/reconciliations`)
      .flush(reconciliation({ faceCounted: 2060, faceLedger: 2060 }), { status: 409, statusText: 'Conflict' });
    http.expectOne(`${base}/accounts/close-preview`).flush(previewResponse());

    expect(float.reconError).not.toBe('');
    expect(float.reconFaceAdjustmentPosted).toBeNull();
  });

  it('treats a 409 on the check as the already-recorded answer, same as a fresh one', () => {
    open();
    float.reconFaceInput = '2,060';
    float.submitRecon();
    http.expectOne(`${base}/accounts/FLOAT_ARTL/reconciliations`)
      .flush(reconciliation(), { status: 409, statusText: 'Conflict' });
    http.expectOne(`${base}/accounts/close-preview`).flush(previewResponse());

    expect(float.reconError).toBe(
      "Already checked today — a second call today can't check it again. "
      + "Showing today's original check below."
    );
    expect(float.reconResult?.reconId).toBe(501);
  });

  it('refuses, client-side, a check dated in the future', () => {
    open();
    float.reconFaceInput = '2,060';
    float.reconDateInput = farFutureIso();
    expect(float.reconDateInFuture).toBe(true);
    expect(float.canSubmitRecon).toBe(false);
  });
});

function farFutureIso(): string {
  const date = new Date();
  date.setDate(date.getDate() + 3);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

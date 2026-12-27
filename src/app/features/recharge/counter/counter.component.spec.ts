import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormsModule } from '@angular/forms';
import { RouterTestingModule } from '@angular/router/testing';
import { PaymentModule } from '../../shared/payment/payment.module';
import { SectionChromeModule } from '../../shared/section-chrome.module';
import { environment } from '../../../../environments/environment';
import { CounterConfigResponse, TransactionResponse, TvConnectionResponse } from '../model/recharge.models';
import { CounterComponent } from './counter.component';
import { NumberGroupsPipe } from '../number-groups.pipe';

const CONFIG: CounterConfigResponse = {
  operators: [
    {
      code: 'JIO',
      name: 'Jio',
      serviceType: 'MOBILE',
      defaultRouteCode: 'DIRECT',
      presets: [299, 123, 349, 239]
    },
    // ⚠ Vi has none. §14.10 measured the pre-merge VI code at 23 recharges, "too thin to
    // preset", and V20 then merged IDEA into VI — so the shop's third-largest float has
    // no chips. Open item 1. The screen must render a bare field, not a spinner.
    { code: 'VI', name: 'Vi', serviceType: 'MOBILE', defaultRouteCode: 'DIRECT', presets: [] },
    // TV operators have none at all, by measurement.
    {
      code: 'DISHTV',
      name: 'Dish Tv',
      serviceType: 'TV',
      defaultRouteCode: 'A1TOPUP',
      presets: []
    }
  ],
  routes: [
    { code: 'DIRECT', name: 'Direct' },
    { code: 'A1TOPUP', name: 'A1Topup' }
  ],
  creditWarningDays: 30,
  fyStartMonth: 4,
  currentFinancialYear: '2026-27',
  changeDisplayThreshold: 5,
  surchargeDefaultTv: 10,
  surchargeDefaultMobile: 0
};

function transaction(overrides: Partial<TransactionResponse> = {}): TransactionResponse {
  return {
    paymentId: 73485,
    paymentReference: 'P-73485',
    takenAt: '2026-10-13T14:06:00',
    staff: 'jaydeep',
    financialYear: '2026-27',
    totalDue: 299,
    totalSurcharge: 0,
    cashTendered: 300,
    changeDue: 1,
    recharges: [
      {
        rechargeId: 99051,
        reference: 'R-99051',
        serviceType: 'MOBILE',
        number: '9823014772',
        operatorCode: 'JIO',
        operatorName: 'Jio',
        routeCode: 'DIRECT',
        routeName: 'Direct',
        routeConfirmed: false,
        amount: 299,
        surcharge: 0,
        status: 'AWAITING_RECHARGE',
        resolution: 'NONE',
        vendorRef: null,
        retryOfRechargeId: null,
        failureReason: null,
        rechargeAt: '2026-10-13T14:06:00',
        statusChangedAt: '2026-10-13T14:06:00',
        staffName: 'counterstaff',
        vendorStatus: null,
        vendorMessage: null,
        statusCheckedAt: null
      }
    ],
    settlementLines: [
      {
        lineId: 1,
        method: 'CASH',
        amount: 299,
        amountTendered: 300,
        changeGiven: 1,
        // ⚠ ₹1 is change the customer waves away, so the server says do not show it.
        changeDisplayed: false,
        reference: null,
        customerId: null,
        customerName: null,
        extendedBy: null,
        note: null
      }
    ],
    credit: null,
    ...overrides
  };
}

describe('CounterComponent', () => {
  const realClipboard = Object.getOwnPropertyDescriptor(Navigator.prototype, 'clipboard');

  /** Replace `navigator.clipboard`, which is a getter-only property. */
  function withClipboard(value: unknown): void {
    Object.defineProperty(navigator, 'clipboard', { value, configurable: true, writable: true });
  }

  afterEach(() => {
    delete (navigator as unknown as Record<string, unknown>)['clipboard'];
    if (realClipboard) {
      Object.defineProperty(Navigator.prototype, 'clipboard', realClipboard);
    }
  });

  let fixture: ComponentFixture<CounterComponent>;
  let counter: CounterComponent;
  let http: HttpTestingController;
  const base = `${environment.apiUrl}/recharge`;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [
        HttpClientTestingModule,
        FormsModule,
        RouterTestingModule,
        SectionChromeModule,
        // ⚠ The only change to this file. The payment block is a child component as
        // of the S4 extraction, so the testing module has to know it — every one of
        // the assertions below is untouched, and they are the guard on that move.
        PaymentModule
      ],
      declarations: [CounterComponent, NumberGroupsPipe]
    }).compileComponents();

    fixture = TestBed.createComponent(CounterComponent);
    counter = fixture.componentInstance;
    http = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
    http.expectOne(`${base}/config`).flush(CONFIG);
    fixture.detectChanges();
  });

  afterEach(() => {
    // Drain anything still in flight (a background refresh, say) WITHOUT flushing a body
    // into it: match() removes the requests, so verify() is still meaningful about the
    // ones each test asserted on.
    http.match(() => true);
    http.verify();
  });

  // ---------------------------------------------------------------- presets

  it('shows an operator its own presets', () => {
    counter.chooseOperator('JIO');
    expect(counter.presets).toEqual([299, 123, 349, 239]);
  });

  it('renders a bare amount field for an operator with no presets, not a spinner', () => {
    counter.chooseOperator('VI');
    fixture.detectChanges();
    expect(counter.presets).toEqual([]);
    const html = fixture.nativeElement.textContent as string;
    expect(html).toContain('No common amounts on file for Vi');
    expect(fixture.nativeElement.querySelector('.chip-amount')).toBeNull();
    // And the field itself is still there to type into.
    expect(fixture.nativeElement.querySelector('#counter-amount')).toBeTruthy();
  });

  it('gives TV a stepper instead of chips', () => {
    counter.chooseService('TV');
    fixture.detectChanges();
    expect(counter.usesStepper).toBe(true);
    expect(fixture.nativeElement.querySelectorAll('.stepper').length).toBe(2);
  });

  it('steps the TV amount by ten and never below zero', () => {
    counter.chooseService('TV');
    counter.amountText = '240';
    counter.stepAmount(10);
    expect(counter.amountText).toBe('250');
    counter.amountText = '5';
    counter.stepAmount(-10);
    expect(counter.amountText).toBe('0');
  });

  // ---------------------------------------------------------------- surcharge

  it('⚠ offers our charge on TV only, never on mobile', () => {
    // Owner, 2026-10-15: "only applicable for TV, not for Mobile". It used to be
    // shown on both — defaulted to 10 on TV and blank on mobile, per log §15.11 —
    // which left an always-blank box on every mobile sale for staff to ignore.
    //
    // The DATA side of §15.11 is untouched: rc_recharge.SURCHARGE and V28's
    // ck_rech_surcharge (>= 0, deliberately not keyed to RECHARGE_KIND) still
    // allow a mobile surcharge, so the 198 historical mobile-attached cases stay
    // reproducible and the API still accepts one. Only this screen narrows.
    expect(counter.serviceType).toBe('MOBILE');
    expect(counter.chargeApplies).toBe(false);

    counter.chooseService('TV');
    expect(counter.chargeApplies).toBe(true);
    expect(counter.surchargeText).toBe('10');
  });

  it('the charge field is absent from the DOM on mobile', () => {
    // Asserted on the rendered template, not just the getter: the field being
    // hidden is the whole of what the owner asked for.
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('#counter-surcharge')).toBeNull();

    counter.chooseService('TV');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('#counter-surcharge')).not.toBeNull();
  });

  it('never sends a surcharge on a mobile line, even one left over from a TV entry', () => {
    // The sequence that would have leaked one: start on TV, type a charge, switch
    // to mobile without clearing it. surchargeTouched is still true, so the guard
    // has to be on chargeApplies rather than on the touched flag alone.
    counter.chooseService('TV');
    counter.onSurchargeInput('10');

    counter.chooseService('MOBILE');
    counter.numberText = '9000000002';
    counter.chooseOperator('JIO');
    counter.amountText = '199';
    counter.addToBasket();

    expect(counter.basket.length).toBe(1);
    expect(counter.basket[0].surcharge).toBeUndefined();
  });

  it('omits the surcharge when untouched, so the server stays authoritative', () => {
    counter.chooseService('TV');
    counter.numberText = '02700000001';
    counter.chooseOperator('DISHTV');
    counter.amountText = '240';
    counter.addToBasket();
    expect(counter.basket[0].surcharge).toBeUndefined();
  });

  it('sends an explicit zero when the staff clear our charge on a DTH line', () => {
    counter.chooseService('TV');
    counter.numberText = '02700000001';
    counter.chooseOperator('DISHTV');
    counter.amountText = '240';
    counter.onSurchargeInput('');
    counter.addToBasket();
    expect(counter.basket[0].surcharge).toBe(0);
  });

  // ---------------------------------------------------------------- basket

  it('rejects a mobile number that is not ten digits before calling anything', () => {
    counter.numberText = '98230';
    counter.chooseOperator('JIO');
    counter.amountText = '299';
    counter.addToBasket();
    expect(counter.basket.length).toBe(0);
    expect(counter.entryError).toContain('10 digits');
  });

  it('mints a new idempotency key whenever the basket changes', () => {
    const keyOf = () => (counter as unknown as Record<string, string>)['idempotencyKey'];
    const before = keyOf();
    counter.numberText = '9823014772';
    counter.chooseOperator('JIO');
    counter.amountText = '299';
    counter.addToBasket();
    const afterAdd = keyOf();
    expect(afterAdd).not.toBe(before);
    counter.removeLine(0);
    expect(keyOf()).not.toBe(afterAdd);
  });

  // ---------------------------------------------------------------- settling

  function addJioLine(): void {
    counter.numberText = '9823014772';
    counter.chooseOperator('JIO');
    counter.amountText = '299';
    counter.addToBasket();
  }

  it('settles with the key it holds and moves to the waiting state', () => {
    addJioLine();
    // As ngModel writes it: a string from a text input.
    counter.line('CASH')!.amountTendered = '300';
    const key = (counter as unknown as Record<string, string>)['idempotencyKey'];
    counter.takePayment();

    const request = http.expectOne(`${base}/transactions`);
    expect(request.request.headers.get('Idempotency-Key')).toBe(key);
    // No total, no change, no status, no route in the body.
    expect(request.request.body.recharges[0]).toEqual({
      serviceType: 'MOBILE',
      number: '9823014772',
      operatorCode: 'JIO',
      amount: 299
    });
    // ⚠ Numbers on the wire, even though the tender was typed into a text input.
    expect(request.request.body.settlementLines[0].amount).toBe(299);
    expect(request.request.body.settlementLines[0].amountTendered).toBe(300);
    expect(typeof request.request.body.settlementLines[0].amountTendered).toBe('number');

    request.flush(transaction());
    fixture.detectChanges();

    expect(counter.state).toBe('waiting');
  });

  it('keeps the same key when a settle is retried after a failure', () => {
    addJioLine();
    const key = (counter as unknown as Record<string, string>)['idempotencyKey'];
    counter.takePayment();
    http.expectOne(`${base}/transactions`).flush(
      { code: 'INTERNAL_ERROR', message: 'boom', traceId: 'a' },
      { status: 500, statusText: 'Server Error' }
    );
    expect(counter.state).toBe('entry');

    counter.takePayment();
    const retry = http.expectOne(`${base}/transactions`);
    expect(retry.request.headers.get('Idempotency-Key')).toBe(key);
    retry.flush(transaction());
  });

  it('puts the cursor on the line the server named in fieldErrors', () => {
    addJioLine();
    counter.takePayment();
    http.expectOne(`${base}/transactions`).flush(
      {
        code: 'INVALID_REQUEST',
        message: 'bad',
        traceId: 'a',
        fieldErrors: [{ field: 'recharges[0].amount', message: 'an amount is at least 1.00' }]
      },
      { status: 400, statusText: 'Bad Request' }
    );
    expect(counter.badLineIndex).toBe(0);
  });

  // ---------------------------------------------------------------- change

  it('shows no change row when the server says the change is not displayed', () => {
    addJioLine();
    counter.takePayment();
    http.expectOne(`${base}/transactions`).flush(transaction());
    fixture.detectChanges();

    // ₹1 of change exists on the line and is deliberately not surfaced.
    expect(counter.held!.settlementLines[0].changeGiven).toBe(1);
    expect(counter.changeToShow).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('nothing to hand back');
  });

  it('shows the change the server does display, without re-deriving it', () => {
    addJioLine();
    counter.takePayment();
    const settled = transaction();
    settled.settlementLines[0] = {
      ...settled.settlementLines[0],
      amountTendered: 500,
      changeGiven: 201,
      changeDisplayed: true
    };
    http.expectOne(`${base}/transactions`).flush(settled);
    fixture.detectChanges();

    expect(counter.changeToShow).toBe(201);
    expect(fixture.nativeElement.textContent).toContain('hand back');
  });

  // ---------------------------------------------------------------- answering

  it('answers one recharge per call, never in bulk', () => {
    addJioLine();
    counter.takePayment();
    const two = transaction();
    two.recharges = [
      two.recharges[0],
      { ...two.recharges[0], rechargeId: 99052, reference: 'R-99052', number: '9881203114' }
    ];
    http.expectOne(`${base}/transactions`).flush(two);
    fixture.detectChanges();

    expect(counter.current!.rechargeId).toBe(99051);
    counter.markDone();
    // ⚠ The flushed body must actually be resolved — `complete()` means the server moved
    // this to `COMPLETED`, and the screen now advances off that status rather than off
    // the mere fact a response arrived (§6.1: "mechanically that's what happened").
    http.expectOne(`${base}/recharges/99051/complete`)
      .flush({ ...two.recharges[0], status: 'COMPLETED' });
    fixture.detectChanges();

    // The second one is now in hand — and nothing was sent for it until the first answered.
    expect(counter.state).toBe('waiting');
    expect(counter.current!.rechargeId).toBe(99052);

    counter.markDone();
    http.expectOne(`${base}/recharges/99052/complete`)
      .flush({ ...two.recharges[1], status: 'COMPLETED' });
    fixture.detectChanges();
    expect(counter.state).toBe('entry');
  });

  // ------------------------------------------------- vendor-pending (§6)

  it('holds briefly on a recharge the vendor already resolved, with no Yes/No panel shown, then returns to entry', () => {
    addJioLine();
    counter.takePayment();
    const resolved = transaction();
    resolved.recharges = [{ ...resolved.recharges[0], status: 'COMPLETED', vendorRef: '5977763' }];
    http.expectOne(`${base}/transactions`).flush(resolved);
    fixture.detectChanges();

    // Resolved on the very same response — but it still gets a moment on screen
    // (next-session-vendor-gateway-manual-fallback.md §1) rather than vanishing
    // the instant it resolves.
    expect(counter.state).toBe('waiting');
    expect(counter.isHolding).toBe(true);
    expect(fixture.nativeElement.querySelector('.answer-heading')).toBeNull();
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Completed');
    const ref = fixture.nativeElement.querySelector('#counter-vendor-ref') as HTMLInputElement;
    expect(ref.value).toBe('5977763');

    counter.skipHold();
    fixture.detectChanges();
    expect(counter.state).toBe('entry');
  });

  it('holds on a synchronously-failed recharge too, showing the vendor reason, before returning to entry', () => {
    addJioLine();
    counter.takePayment();
    const failed = transaction();
    failed.recharges = [{
      ...failed.recharges[0],
      status: 'FAILED',
      failureReason: 'Low Balance'
    }];
    http.expectOne(`${base}/transactions`).flush(failed);
    fixture.detectChanges();

    expect(counter.state).toBe('waiting');
    expect(counter.isHolding).toBe(true);
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Failed');
    expect(text).toContain('Low Balance');

    counter.skipHold();
    fixture.detectChanges();
    expect(counter.state).toBe('entry');
  });

  it('never holds on a line staff answered themselves with F8/F9', () => {
    addJioLine();
    counter.takePayment();
    http.expectOne(`${base}/transactions`).flush(transaction());
    fixture.detectChanges();

    counter.markDone();
    http.expectOne(`${base}/recharges/99051/complete`)
      .flush({ ...transaction().recharges[0], status: 'COMPLETED' });
    fixture.detectChanges();

    expect(counter.isHolding).toBe(false);
    expect(counter.state).toBe('entry');
  });

  it('shows the vendor status line and Check now, not the manual heading, while PENDING', () => {
    addJioLine();
    counter.takePayment();
    const pending = transaction();
    pending.recharges = [{
      ...pending.recharges[0],
      status: 'PENDING',
      vendorStatus: 'Pending',
      statusChangedAt: new Date().toISOString()
    }];
    http.expectOne(`${base}/transactions`).flush(pending);
    fixture.detectChanges();

    expect(counter.isPending).toBe(true);
    expect(counter.isStuck).toBe(false);
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('waiting for confirmation');
    expect(text).toContain('Check now');
    expect(text).toContain('Already know the answer?');
    expect(text).not.toContain('Did it go through?');
    const ref = fixture.nativeElement.querySelector('#counter-vendor-ref') as HTMLInputElement;
    expect(ref.disabled).toBe(true);

    // Leaves a live foreground-poll timer running (elapsed < 90s) — torn down explicitly
    // rather than left for the rest of the suite.
    fixture.destroy();
  });

  it('shows the stuck layout once PENDING has sat over an hour, with no set-aside box', () => {
    addJioLine();
    counter.takePayment();
    const stuck = transaction();
    const overAnHourAgo = new Date(Date.now() - 65 * 60_000).toISOString();
    stuck.recharges = [{
      ...stuck.recharges[0],
      status: 'PENDING',
      vendorStatus: 'Pending',
      statusChangedAt: overAnHourAgo,
      statusCheckedAt: overAnHourAgo
    }];
    http.expectOne(`${base}/transactions`).flush(stuck);
    fixture.detectChanges();

    expect(counter.isStuck).toBe(true);
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('over an hour');
    expect(text).toContain('Also on the Worklist');
    expect(text).not.toContain('Someone else is waiting?');
    expect(fixture.nativeElement.querySelector('.check-now.is-prominent')).toBeTruthy();
  });

  it('calls check-status for "Check now", holds briefly once it resolves, then advances', () => {
    addJioLine();
    counter.takePayment();
    const stuck = transaction();
    const overAnHourAgo = new Date(Date.now() - 65 * 60_000).toISOString();
    stuck.recharges = [{
      ...stuck.recharges[0],
      status: 'PENDING',
      vendorStatus: 'Pending',
      statusChangedAt: overAnHourAgo,
      statusCheckedAt: overAnHourAgo
    }];
    http.expectOne(`${base}/transactions`).flush(stuck);
    fixture.detectChanges();

    counter.checkNow();
    const request = http.expectOne(`${base}/recharges/99051/check-status`);
    request.flush({ ...stuck.recharges[0], status: 'COMPLETED' });
    fixture.detectChanges();

    // Resolved by a poll with nobody watching — holds (§1) rather than snapping
    // straight to entry.
    expect(counter.state).toBe('waiting');
    expect(counter.isHolding).toBe(true);

    counter.skipHold();
    fixture.detectChanges();
    expect(counter.state).toBe('entry');
  });

  it('sends the route override on completion, which is the only moment it can be set', () => {
    addJioLine();
    counter.takePayment();
    http.expectOne(`${base}/transactions`).flush(transaction());
    fixture.detectChanges();

    counter.routeOverride = 'A1TOPUP';
    counter.vendorRef = ' ABC123 ';
    counter.markDone();
    const request = http.expectOne(`${base}/recharges/99051/complete`);
    expect(request.request.body).toEqual({ vendorRef: 'ABC123', routeCode: 'A1TOPUP' });
    request.flush(transaction().recharges[0]);
  });

  it('attributes no route when a recharge failed, because none was consumed', () => {
    addJioLine();
    counter.takePayment();
    http.expectOne(`${base}/transactions`).flush(transaction());
    fixture.detectChanges();

    counter.routeOverride = 'A1TOPUP';
    counter.markFailed();
    const request = http.expectOne(`${base}/recharges/99051/fail`);
    expect(request.request.body).toEqual({});
    request.flush(transaction().recharges[0]);
  });

  it('holds the sale after payment rather than clearing the screen', () => {
    addJioLine();
    counter.takePayment();
    http.expectOne(`${base}/transactions`).flush(transaction());
    fixture.detectChanges();
    expect(counter.state).toBe('waiting');
    expect(counter.basket.length).toBe(1);
  });

  it('sets a sale aside and returns an empty counter', () => {
    addJioLine();
    counter.takePayment();
    http.expectOne(`${base}/transactions`).flush(transaction());
    fixture.detectChanges();

    counter.setAside();
    fixture.detectChanges();
    expect(counter.state).toBe('entry');
    expect(counter.basket).toEqual([]);
    expect(counter.held).toBeNull();
  });

  // ---------------------------------------------------------------- payment panel

  it('starts on one method, cash, with splitting opt-in', () => {
    expect(counter.payment.length).toBe(1);
    expect(counter.payment[0].method).toBe('CASH');
    expect(counter.isSingleMethod).toBe(true);
  });

  it('refuses to drop the last payment line', () => {
    counter.toggleMethod('CASH');
    expect(counter.payment.length).toBe(1);
  });

  it('will not take a credit payment without a named customer', () => {
    addJioLine();
    counter.toggleMethod('CREDIT');
    counter.line('CREDIT')!.amount = 299;
    counter.line('CASH')!.amount = 0;
    expect(counter.canTakePayment).toBe(false);
  });

  it('requires split lines to add up before the button works', () => {
    addJioLine();
    counter.toggleMethod('UPI');
    counter.line('CASH')!.amount = 100;
    counter.line('UPI')!.amount = 100;
    expect(counter.leftToAllocate).toBe(99);
    expect(counter.canTakePayment).toBe(false);

    counter.line('UPI')!.amount = 199;
    expect(counter.leftToAllocate).toBe(0);
    expect(counter.canTakePayment).toBe(true);
  });

  // ------------------------------------------------- the split cash row's two boxes

  /**
   * The two cash boxes mean different things and the screen has to say so: the first is
   * the share of the bill settled in cash, the second is what was physically handed over.
   * Artboard 3 draws the difference as "back ₹200", and without it the row is unreadable
   * — which is exactly the question it prompted.
   */
  it('labels both cash boxes, not just the tender', () => {
    addJioLine();
    counter.toggleMethod('CREDIT');
    fixture.detectChanges();
    const labels = Array.from(fixture.nativeElement.querySelectorAll('.pay-row .pay-row-sub'))
      .map((l) => (l as HTMLElement).textContent?.trim());
    expect(labels).toContain('of the bill');
    expect(labels).toContain('taken');
  });

  it('every split input is reachable by its own label', () => {
    addJioLine();
    counter.toggleMethod('CREDIT');
    fixture.detectChanges();
    const unlabelled = Array.from(
      fixture.nativeElement.querySelectorAll('.pay-row input')
    ).filter((el) => {
      const input = el as HTMLInputElement;
      const byFor = input.id && fixture.nativeElement.querySelector(`label[for="${input.id}"]`);
      return !byFor && !input.getAttribute('aria-label');
    });
    expect(unlabelled.length).toBe(0);
  });

  it('shows what goes back once a tender is typed', () => {
    addJioLine();
    counter.toggleMethod('CREDIT');
    counter.line('CASH')!.amount = '100';
    counter.line('CASH')!.amountTendered = '500';
    fixture.detectChanges();
    expect(counter.provisionalChange(counter.line('CASH')!)).toBe(400);
    expect(fixture.nativeElement.textContent).toContain('back ₹400.00');
  });

  /** §14.5: a rupee is not change — nobody hands it over and the customer waves it away. */
  it('says nothing about change below the configured threshold', () => {
    addJioLine();
    counter.toggleMethod('CREDIT');
    counter.line('CASH')!.amount = '100';
    counter.line('CASH')!.amountTendered = '101';
    fixture.detectChanges();
    expect(counter.provisionalChange(counter.line('CASH')!)).toBeNull();
    expect(fixture.nativeElement.textContent).not.toContain('back ₹');
  });

  it('shows nothing when no tender has been typed yet', () => {
    addJioLine();
    counter.toggleMethod('CREDIT');
    counter.line('CASH')!.amount = '100';
    expect(counter.provisionalChange(counter.line('CASH')!)).toBeNull();
  });

  it('catches a tender below its own cash line before the server refuses it', () => {
    addJioLine();
    counter.toggleMethod('CREDIT');
    counter.line('CASH')!.amount = '200';
    counter.line('CASH')!.amountTendered = '100';
    counter.line('CREDIT')!.amount = '99';
    counter.chooseCustomer({
      customerId: 403, name: 'Ramesh Pawar', contactNumber: '9960448201',
      outstanding: 340, advanceHeld: 0, oldestDebtDays: 54, warn: true
    });
    fixture.detectChanges();
    expect(counter.tenderIsShort(counter.line('CASH')!)).toBe(true);
    // The rows sum, so only the short tender is holding it back.
    expect(counter.leftToAllocate).toBe(0);
    expect(counter.canTakePayment).toBe(false);
    expect(fixture.nativeElement.textContent).toContain('less than the');
  });

  /**
   * ⚠ Completing on a route with no wallet behind it — BSNL or any TV operator on Direct.
   * The server's own message names the operator, the route and what to use instead, so it
   * is passed through unchanged; the screen's job is to point at the control that fixes it.
   */
  it('points at the route picker when the route has no wallet', () => {
    addJioLine();
    counter.takePayment();
    http.expectOne(`${base}/transactions`).flush(transaction());
    fixture.detectChanges();

    counter.markDone();
    http.expectOne(`${base}/recharges/99051/complete`).flush(
      {
        code: 'FLOAT_ACCOUNT_NOT_DERIVABLE',
        message: 'BSNL has no DIRECT connection, so there is no FLOAT_BSNL wallet to draw from'
          + ' — complete it on A1 Topup instead.',
        traceId: 'a',
        details: { operatorCode: 'BSNL', routeCode: 'DIRECT', derivedAccount: 'FLOAT_BSNL' }
      },
      { status: 422, statusText: 'Unprocessable Entity' });
    fixture.detectChanges();

    expect(counter.answerNeedsRoute).toBe(true);
    // The server's sentence, not a reworded one — it is better than anything composed here.
    expect(counter.answerError).toContain('complete it on A1 Topup instead');
    expect(fixture.nativeElement.querySelector('.route-switch.is-called-out')).toBeTruthy();
  });

  it('stops pointing at the route picker once another answer is tried', () => {
    addJioLine();
    counter.takePayment();
    http.expectOne(`${base}/transactions`).flush(transaction());
    fixture.detectChanges();

    counter.markDone();
    http.expectOne(`${base}/recharges/99051/complete`).flush(
      { code: 'FLOAT_ACCOUNT_NOT_DERIVABLE', message: 'no wallet', traceId: 'a' },
      { status: 422, statusText: 'Unprocessable Entity' });
    expect(counter.answerNeedsRoute).toBe(true);

    counter.routeOverride = 'A1TOPUP';
    counter.markDone();
    expect(counter.answerNeedsRoute).toBe(false);
    const retry = http.expectOne(`${base}/recharges/99051/complete`);
    expect(retry.request.body).toEqual({ routeCode: 'A1TOPUP' });
    retry.flush(transaction().recharges[0]);
  });

  it('does not point at the route for an unrelated failure', () => {
    addJioLine();
    counter.takePayment();
    http.expectOne(`${base}/transactions`).flush(transaction());
    fixture.detectChanges();

    counter.markDone();
    http.expectOne(`${base}/recharges/99051/complete`).flush(
      { code: 'NO_COMMISSION_RATE', message: 'no rate', traceId: 'a', details: { operatorCode: 'BIGTV' } },
      { status: 422, statusText: 'Unprocessable Entity' });
    expect(counter.answerNeedsRoute).toBe(false);
  });

  // ------------------------------------------------- TV, when nothing is on file (artboard 3b)

  /**
   * ⚠ Artboard `TvAdd.dc.html` asserts "No connection matches" outright, reversing the
   * earlier decision recorded above `connectionSearchFoundNothing` — now that the answer
   * either way is the same action (add the box), the distinction between "nothing
   * matches" and "nothing is on file" stopped carrying weight. Followed as the spec,
   * per `next-session-tv-connections-screens.md`'s own rule for when a document and an
   * artboard disagree.
   */
  it('offers to add the box inline when nothing matches the search', () => {
    counter.chooseService('TV');
    // The lookup is debounced, so the state the empty result leaves behind is set directly.
    counter.connectionSearching = false;
    counter.connectionResults = [];
    counter.connectionQuery = 'kulkarni';
    fixture.detectChanges();

    expect(counter.connectionSearchFoundNothing).toBe(true);
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('No connection matches');
    expect(text).toContain('kulkarni');
    expect(fixture.nativeElement.querySelector('#add-box')).toBeTruthy();
  });

  it('prefills the box number from what was typed', () => {
    counter.chooseService('TV');
    counter.connectionSearching = false;
    counter.connectionResults = [];
    counter.onConnectionInput('9421500238');
    fixture.detectChanges();

    expect(counter.addBoxNumber).toBe('9421500238');
    // This fixture configures exactly one TV operator, so — same rule as
    // `pickDefaultOperator` — it is the one default worth picking automatically.
    expect(counter.addOperatorCode).toBe('DISHTV');
  });

  /**
   * ⚠ `TvAdd.dc.html`'s "optional" row gives Name/Contact number/WhatsApp number a
   * plain, sentence-case label — never the bold uppercase treatment Box number and
   * Operator get. The two must not look like the same kind of field.
   */
  it('gives Name/Contact/WhatsApp a plain label, not the Box-number/Operator treatment', () => {
    counter.chooseService('TV');
    counter.onConnectionInput('9421500238');
    fixture.detectChanges();

    const plainLabels = fixture.nativeElement.querySelectorAll('.add-connection .field-plain > label');
    expect(plainLabels.length).toBe(3);
    const texts = Array.from(plainLabels).map((el) => (el as HTMLElement).textContent?.trim());
    expect(texts).toEqual(['Name', 'Contact number', 'WhatsApp number']);

    const boxLabel = fixture.nativeElement.querySelector('label[for="add-box"]');
    expect(boxLabel.closest('.field-plain')).toBeNull();
  });

  it('saves a new connection and carries it into the sale, same as a found match', () => {
    counter.chooseService('TV');
    counter.onConnectionInput('9421500238');
    counter.chooseAddOperator('DISHTV');
    fixture.detectChanges();

    counter.saveConnectionAndContinue();
    // ⚠ A matcher naming the method, not just the URL — the search this typing already
    // triggered is a GET to this same path and is still outstanding.
    const req = http.expectOne({ url: `${base}/tv-connections`, method: 'POST' });
    expect(req.request.body.dishtvNo).toBe('9421500238');
    expect(req.request.body.operatorCode).toBe('DISHTV');
    // Blank optional fields are omitted, not sent as empty strings.
    expect(req.request.body.contactNum).toBeUndefined();
    expect(req.request.body.name).toBeUndefined();
    expect(req.request.body.whatsappNum).toBeUndefined();
    req.flush({
      connectionNumber: '9421500238',
      operatorCode: 'DISHTV',
      name: null,
      contactNumber: null,
      whatsappNumber: null,
      active: true,
      retiredOn: null,
      retiredReason: null
    });
    http.expectOne(`${base}/number-hints/TV/9421500238`).flush({
      known: false, operatorCode: null, routeCode: null, lastAmount: null, lastRechargeAt: null,
      dishtvNo: null
    });
    fixture.detectChanges();

    expect(counter.chosenConnection?.connectionNumber).toBe('9421500238');
    expect(counter.numberText).toBe('9421500238');
    expect(counter.operatorCode).toBe('DISHTV');
  });

  it('treats a 409 on save as a found match, not an error', () => {
    counter.chooseService('TV');
    counter.onConnectionInput('9421500238');
    counter.chooseAddOperator('DISHTV');
    counter.saveConnectionAndContinue();

    http.expectOne({ url: `${base}/tv-connections`, method: 'POST' }).flush({
      connectionNumber: '9421500238',
      operatorCode: 'DISHTV',
      name: 'Someone Else',
      contactNumber: '9900000000',
      whatsappNumber: null,
      active: true,
      retiredOn: null,
      retiredReason: null
    }, { status: 409, statusText: 'Conflict' });
    http.expectOne(`${base}/number-hints/TV/9421500238`).flush({
      known: false, operatorCode: null, routeCode: null, lastAmount: null, lastRechargeAt: null,
      dishtvNo: null
    });
    fixture.detectChanges();

    expect(counter.addError).toBe('');
    expect(counter.chosenConnection?.name).toBe('Someone Else');
  });

  it('keeps "Just this once" working exactly as before — not a regression', () => {
    counter.chooseService('TV');
    counter.connectionSearching = false;
    counter.connectionResults = [];
    counter.connectionQuery = 'kulkarni';
    fixture.detectChanges();

    const action = Array.from(fixture.nativeElement.querySelectorAll('.add-connection-actions .link'))
      .find((el) => (el as HTMLElement).textContent?.includes("Just this once")) as HTMLButtonElement;
    expect(action).toBeTruthy();
    action.click();
    fixture.detectChanges();
    expect(counter.tvMode).toBe('manual');
    // No POST is ever made for this path.
    http.expectNone(`${base}/tv-connections`);
  });

  it('a hand-typed box still sells, with our charge defaulted on', () => {
    counter.chooseService('TV');
    counter.enterConnectionByHand();
    counter.numberText = '02700431198';
    counter.chooseOperator('DISHTV');
    counter.amountText = '240';
    counter.addToBasket();

    expect(counter.basket.length).toBe(1);
    expect(counter.basket[0].serviceType).toBe('TV');
    // Untouched, so the server applies its own ₹10 — the field is not sent.
    expect(counter.basket[0].surcharge).toBeUndefined();
    expect(counter.provisionalTotal).toBe(250);
  });

  // ------------------------------------------------- the number staff have to retype

  function settleAndWait() {
    addJioLine();
    counter.takePayment();
    http.expectOne(`${base}/transactions`).flush(transaction());
    fixture.detectChanges();
  }

  it('groups the waiting number 4-3-3 so it can be read off', () => {
    settleAndWait();
    const groups = Array.from(fixture.nativeElement.querySelectorAll('.held-number .digit-group'))
      .map((g) => (g as HTMLElement).textContent);
    expect(groups).toEqual(['9823', '014', '772']);
  });

  /**
   * ⚠ THE POINT OF THE SPANS. The gaps are CSS, not spaces, so selecting the number and
   * pasting it into the operator's app yields the digits the server holds. A literal
   * space here would paste "9823 014 772", which some operator apps refuse.
   */
  it('still reads as one unbroken run of digits, so it pastes cleanly', () => {
    settleAndWait();
    const shown = fixture.nativeElement.querySelector('.held-number') as HTMLElement;
    expect(shown.textContent).toBe('9823014772');
    // And a screen reader gets the plain digits, not three separate numbers.
    expect(shown.getAttribute('aria-label')).toBe('9823014772');
  });

  it('copies the plain digits, never what is on screen', async () => {
    settleAndWait();
    let copiedText = '';
    // `navigator.clipboard` is getter-only, so it is redefined rather than assigned.
    withClipboard({ writeText: (text: string) => { copiedText = text; return Promise.resolve(); } });
    await counter.copyNumber();
    fixture.detectChanges();

    expect(copiedText).toBe('9823014772');
    expect(counter.copied).toBe(true);
    expect(fixture.nativeElement.textContent).toContain('Copied');
  });

  it('says so rather than silently failing when the clipboard is unavailable', async () => {
    settleAndWait();
    // What a page served over plain HTTP from the shop LAN actually sees.
    withClipboard(undefined);
    spyOn(document, 'execCommand').and.returnValue(false);
    await counter.copyNumber();
    fixture.detectChanges();

    expect(counter.copied).toBe(false);
    expect(counter.copyFailed).toBe(true);
    expect(fixture.nativeElement.textContent).toContain('Could not copy');
  });

  it('the copy button names the number it copies', () => {
    settleAndWait();
    const button = fixture.nativeElement.querySelector('.copy-button') as HTMLElement;
    expect(button.getAttribute('aria-label')).toBe('Copy the number 9823014772');
  });

  it('groups the basket strip the same way', () => {
    addJioLine();
    fixture.detectChanges();
    const groups = Array.from(fixture.nativeElement.querySelectorAll('.basket-number .digit-group'))
      .map((g) => (g as HTMLElement).textContent);
    expect(groups).toEqual(['9823', '014', '772']);
    expect((fixture.nativeElement.querySelector('.basket-number') as HTMLElement).textContent)
      .toBe('9823014772');
  });

  it('leaves a TV connection number ungrouped in the basket', () => {
    counter.chooseService('TV');
    counter.numberText = '02700431198';
    counter.chooseOperator('DISHTV');
    counter.amountText = '240';
    counter.addToBasket();
    fixture.detectChanges();
    const groups = fixture.nativeElement.querySelectorAll('.basket-number .digit-group');
    expect(groups.length).toBe(1);
    expect((groups[0] as HTMLElement).textContent).toBe('02700431198');
  });

  // ---------------------------------------------------------------- credit

  function creditCustomer(overrides = {}) {
    return {
      customerId: 403, name: 'Ramesh Pawar', contactNumber: '9960448201',
      outstanding: 340, advanceHeld: 0, oldestDebtDays: 54, warn: true, ...overrides
    };
  }

  function addJioLineAndCredit() {
    addJioLine();
    counter.toggleMethod('CREDIT');
    counter.toggleMethod('CASH');          // credit alone, so it covers the basket
  }

  it('shows what the customer will owe after this sale, which artboard 3 draws', () => {
    addJioLineAndCredit();
    counter.chooseCustomer(creditCustomer());
    fixture.detectChanges();
    // 340 already owed + 299 on this sale.
    expect(counter.willOweAfterThis).toBe(639);
    expect(fixture.nativeElement.textContent).toContain('Will owe after this');
    expect(fixture.nativeElement.textContent).toContain('639.00');
  });

  /** §14.8's mirror rule: a charge consumes any advance first, then becomes debt. */
  it('spends an advance before creating debt, matching what the server will do', () => {
    addJioLineAndCredit();
    counter.chooseCustomer(creditCustomer({ customerId: 287, outstanding: 0, advanceHeld: 37, warn: false }));
    fixture.detectChanges();
    expect(counter.willOweAfterThis).toBe(262);     // 299 - 37
    expect(counter.advanceLeftAfterThis).toBe(0);
    expect(fixture.nativeElement.textContent).toContain('comes off what they already have with us');
  });

  it('leaves an advance that more than covers the sale, owing nothing', () => {
    addJioLineAndCredit();
    counter.chooseCustomer(creditCustomer({ outstanding: 0, advanceHeld: 500, warn: false }));
    fixture.detectChanges();
    expect(counter.willOweAfterThis).toBe(0);
    expect(counter.advanceLeftAfterThis).toBe(201); // 500 - 299
  });

  it('takes the credit amount from the typed row when the payment is split', () => {
    addJioLine();
    counter.toggleMethod('CREDIT');
    counter.line('CASH')!.amount = 100;
    counter.line('CREDIT')!.amount = 199;
    counter.chooseCustomer(creditCustomer());
    expect(counter.creditAmount).toBe(199);
    expect(counter.willOweAfterThis).toBe(539);     // 340 + 199
  });

  // -- adding a customer who is not in the book --------------------------

  it('offers a way to add a walk-in who is not in the book', () => {
    addJioLineAndCredit();
    counter.onCustomerQuery('zzzz');
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Not in the book');
  });

  it('seeds the new-customer form from whatever was typed', () => {
    addJioLineAndCredit();
    counter.customerQuery = 'Sunita';
    counter.startAddingCustomer();
    expect(counter.newCustomer.firstName).toBe('Sunita');

    counter.customerQuery = '9876543210';
    counter.startAddingCustomer();
    expect(counter.newCustomer.mobile).toBe('9876543210');
    expect(counter.newCustomer.firstName).toBe('');
  });

  it('will not save without a first name and a ten-digit mobile', () => {
    addJioLineAndCredit();
    counter.startAddingCustomer();
    counter.newCustomer = { firstName: '', lastName: '', mobile: '9876543210' };
    expect(counter.canCreateCustomer).toBe(false);
    counter.newCustomer = { firstName: 'Sunita', lastName: '', mobile: '98765' };
    expect(counter.canCreateCustomer).toBe(false);
    counter.newCustomer = { firstName: 'Sunita', lastName: '', mobile: '9876543210' };
    expect(counter.canCreateCustomer).toBe(true);
  });

  it('omits a blank last name rather than sending an empty string', () => {
    addJioLineAndCredit();
    counter.startAddingCustomer();
    counter.newCustomer = { firstName: 'Sunita', lastName: '  ', mobile: '9876543210' };
    counter.createCustomer();
    const request = http.expectOne(`${base}/customers`);
    expect(request.request.body).toEqual({ firstName: 'Sunita', mobile: '9876543210' });
    request.flush(creditCustomer({ customerId: 900, name: 'Sunita', outstanding: 0, warn: false }));
  });

  it('uses a newly created customer straight away', () => {
    addJioLineAndCredit();
    counter.startAddingCustomer();
    counter.newCustomer = { firstName: 'Sunita', lastName: 'Rao', mobile: '9876543210' };
    counter.createCustomer();
    http.expectOne(`${base}/customers`).flush(
      creditCustomer({ customerId: 900, name: 'Sunita Rao', contactNumber: '9876543210',
                       outstanding: 0, oldestDebtDays: null, warn: false }));
    expect(counter.line('CREDIT')!.customer!.customerId).toBe(900);
    expect(counter.addingCustomer).toBe(false);
    expect(counter.canTakePayment).toBe(true);
  });

  /**
   * ⚠ A duplicate mobile answers 409 with the EXISTING customer rather than an error
   * body — the one response on this surface that breaks the single error shape.
   */
  it('offers the existing customer when the mobile is already taken', () => {
    addJioLineAndCredit();
    counter.startAddingCustomer();
    counter.newCustomer = { firstName: 'Sunita', lastName: '', mobile: '9960448201' };
    counter.createCustomer();
    http.expectOne(`${base}/customers`).flush(
      { existingCustomerId: 403, name: 'Ramesh Pawar', contactNumber: '9960448201' },
      { status: 409, statusText: 'Conflict' });
    fixture.detectChanges();

    expect(counter.existingCustomer!.existingCustomerId).toBe(403);
    expect(counter.createCustomerError).toBe('');
    expect(fixture.nativeElement.textContent).toContain('already has that mobile');
  });

  it('reads the existing customer back rather than assuming they owe nothing', () => {
    addJioLineAndCredit();
    counter.startAddingCustomer();
    counter.newCustomer = { firstName: 'Sunita', lastName: '', mobile: '9960448201' };
    counter.createCustomer();
    http.expectOne(`${base}/customers`).flush(
      { existingCustomerId: 403, name: 'Ramesh Pawar', contactNumber: '9960448201' },
      { status: 409, statusText: 'Conflict' });

    counter.useExistingCustomer();
    const lookup = http.expectOne((r) => r.url === `${base}/customers` && r.method === 'GET');
    expect(lookup.request.params.get('query')).toBe('9960448201');
    lookup.flush([creditCustomer()]);

    // The real figures, not zeroes.
    expect(counter.line('CREDIT')!.customer!.outstanding).toBe(340);
    expect(counter.line('CREDIT')!.customer!.warn).toBe(true);
  });

  it('reports an ordinary failure to create rather than treating it as a duplicate', () => {
    addJioLineAndCredit();
    counter.startAddingCustomer();
    counter.newCustomer = { firstName: 'Sunita', lastName: '', mobile: '9876543210' };
    counter.createCustomer();
    http.expectOne(`${base}/customers`).flush(
      { code: 'INVALID_REQUEST', message: 'A mobile number is 10 digits.', traceId: 'a' },
      { status: 400, statusText: 'Bad Request' });
    expect(counter.existingCustomer).toBeNull();
    expect(counter.createCustomerError).toBe('A mobile number is 10 digits.');
  });

  // ---------------------------------------------------------------- TV entry

  it('offers a way in for a box that is not in the connection table', () => {
    counter.chooseService('TV');
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Not in the list');
    counter.enterConnectionByHand();
    fixture.detectChanges();
    expect(counter.tvMode).toBe('manual');
    expect(fixture.nativeElement.querySelector('#counter-number')).toBeTruthy();
  });

  function kulkarni(overrides: Partial<TvConnectionResponse> = {}): TvConnectionResponse {
    return {
      connectionNumber: '02700431198',
      operatorCode: 'DISHTV',
      name: 'S. R. Kulkarni',
      contactNumber: '9881203114',
      whatsappNumber: null,
      active: true,
      retiredOn: null,
      retiredReason: null,
      ...overrides
    };
  }

  function flushConnectionHint(known = false): void {
    http.expectOne(`${base}/number-hints/TV/02700431198`).flush({
      known,
      operatorCode: known ? 'DISHTV' : null,
      routeCode: known ? 'A1TOPUP' : null,
      lastAmount: known ? 240 : null,
      lastRechargeAt: known ? '2026-10-05T00:00:00' : null,
      dishtvNo: known ? '02700431198' : null
    });
  }

  it('takes the operator from a chosen connection rather than asking twice', () => {
    counter.chooseService('TV');
    counter.chooseConnection(kulkarni());
    flushConnectionHint();
    fixture.detectChanges();
    expect(counter.numberText).toBe('02700431198');
    expect(counter.operatorCode).toBe('DISHTV');
    expect(fixture.nativeElement.querySelector('.chip-operator')).toBeNull();
  });

  // ------------------------------------------------- picked connection card (3c-1)

  it('prefills the amount from the connection\'s own last recharge, never a guess', () => {
    counter.chooseService('TV');
    counter.chooseConnection(kulkarni());
    flushConnectionHint(true);
    fixture.detectChanges();

    expect(counter.amountText).toBe('240');
    expect(fixture.nativeElement.textContent).toContain('Last recharge');
  });

  it('shows the amber nudge only when a detail is missing, never when both are on file', () => {
    counter.chooseService('TV');
    counter.chooseConnection(kulkarni({ whatsappNumber: null }));
    flushConnectionHint();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.detail-nudge')).toBeTruthy();

    counter.chooseConnection(kulkarni({ contactNumber: '9881203114', whatsappNumber: '9881203114' }));
    flushConnectionHint();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.detail-nudge')).toBeNull();
  });

  it('never opens the editor by itself — only a click does', () => {
    counter.chooseService('TV');
    counter.chooseConnection(kulkarni({ whatsappNumber: null }));
    flushConnectionHint();
    fixture.detectChanges();
    expect(counter.editingConnection).toBe(false);
    expect(fixture.nativeElement.querySelector('.edit-form')).toBeNull();
  });

  it('"Add them" opens the editor with the cursor in the first empty field', () => {
    counter.chooseService('TV');
    counter.chooseConnection(kulkarni({ whatsappNumber: null }));
    flushConnectionHint();
    fixture.detectChanges();

    const addThem = fixture.nativeElement.querySelector('.detail-nudge .btn') as HTMLButtonElement;
    addThem.click();
    fixture.detectChanges();

    expect(counter.editingConnection).toBe(true);
    expect(fixture.nativeElement.querySelector('#edit-whatsapp')).toBeTruthy();
  });

  it('Alt+E opens the editor on a picked connection', () => {
    counter.chooseService('TV');
    counter.chooseConnection(kulkarni());
    flushConnectionHint();
    fixture.detectChanges();

    counter.onKeydown(new KeyboardEvent('keydown', { key: 'e', altKey: true }));
    fixture.detectChanges();
    expect(counter.editingConnection).toBe(true);
  });

  // ------------------------------------------------- the editor (3c-2)

  it('gives the editor\'s Name/Contact/WhatsApp a plain label too', () => {
    counter.chooseService('TV');
    counter.chooseConnection(kulkarni({ whatsappNumber: null }));
    flushConnectionHint();
    counter.openConnectionEditor();
    fixture.detectChanges();

    const plainLabels = fixture.nativeElement.querySelectorAll('.edit-form .field-plain > label');
    const texts = Array.from(plainLabels).map((el) => (el as HTMLElement).textContent?.trim());
    expect(texts).toEqual(['Name', 'Contact number', 'WhatsApp number']);
  });

  it('saves name, contact and WhatsApp, and never the box number or operator', () => {
    counter.chooseService('TV');
    counter.chooseConnection(kulkarni({ whatsappNumber: null }));
    flushConnectionHint();
    counter.openConnectionEditor();
    counter.editName = 'S. R. Kulkarni';
    counter.editContact = '9881203114';
    counter.editWhatsapp = '9881203114';
    counter.saveConnectionEdit();

    const req = http.expectOne(`${base}/tv-connections/02700431198`);
    expect(req.request.method).toBe('PUT');
    expect(req.request.body).toEqual({
      name: 'S. R. Kulkarni',
      contactNum: '9881203114',
      whatsappNum: '9881203114'
    });
    req.flush(kulkarni({ whatsappNumber: '9881203114' }));
    fixture.detectChanges();

    expect(counter.editingConnection).toBe(false);
    expect(counter.chosenConnection?.whatsappNumber).toBe('9881203114');
  });

  it('Cancel, or Esc, discards the edit and asks the server nothing', () => {
    counter.chooseService('TV');
    counter.chooseConnection(kulkarni());
    flushConnectionHint();
    counter.openConnectionEditor();
    counter.editName = 'Someone else entirely';
    fixture.detectChanges();

    counter.cancelConnectionEdit();
    fixture.detectChanges();
    expect(counter.editingConnection).toBe(false);
    expect(counter.chosenConnection?.name).toBe('S. R. Kulkarni');
    http.expectNone(`${base}/tv-connections/02700431198`);
  });

  it('Esc cancels the open editor without setting the sale aside', () => {
    counter.chooseService('TV');
    counter.chooseConnection(kulkarni());
    flushConnectionHint();
    counter.openConnectionEditor();
    fixture.detectChanges();

    counter.onKeydown(new KeyboardEvent('keydown', { key: 'Escape' }));
    fixture.detectChanges();
    expect(counter.editingConnection).toBe(false);
    expect(counter.state).toBe('entry');
  });

  it('never lets the edit form send operatorCode or dishtvNo', () => {
    counter.chooseService('TV');
    counter.chooseConnection(kulkarni());
    flushConnectionHint();
    counter.openConnectionEditor();
    counter.saveConnectionEdit();

    const req = http.expectOne(`${base}/tv-connections/02700431198`);
    expect(req.request.body.operatorCode).toBeUndefined();
    expect(req.request.body.dishtvNo).toBeUndefined();
    req.flush(kulkarni());
  });
});

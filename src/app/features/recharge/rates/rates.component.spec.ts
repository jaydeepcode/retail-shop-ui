import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormsModule } from '@angular/forms';
import { environment } from '../../../../environments/environment';
import { CounterConfigResponse, RateResponse } from '../model/recharge.models';
import { RatesComponent } from './rates.component';

function rate(overrides: Partial<RateResponse> = {}): RateResponse {
  return {
    rateId: 1,
    operatorCode: 'RJIO',
    routeCode: 'DIRECT',
    planTier: 'Standard',
    minAmount: 0,
    maxAmount: null,
    ratePct: 2.5,
    effectiveFrom: '2026-10-07',
    effectiveTo: null,
    note: 'Provisional — from memory, confirm with the business',
    supersededBy: null,
    correctable: false,
    correctionVoucherId: null,
    correctionAmount: null,
    correctionAsOfDate: null,
    ...overrides
  };
}

const CONFIG: CounterConfigResponse = {
  operators: [{ code: 'RJIO', name: 'Jio', serviceType: 'MOBILE', defaultRouteCode: 'DIRECT', presets: [] }],
  routes: [{ code: 'DIRECT', name: 'Direct' }],
  creditWarningDays: 30,
  fyStartMonth: 4,
  currentFinancialYear: '2026-27',
  changeDisplayThreshold: 5,
  surchargeDefaultTv: 10,
  surchargeDefaultMobile: 0
};

describe('RatesComponent', () => {
  let fixture: ComponentFixture<RatesComponent>;
  let component: RatesComponent;
  let http: HttpTestingController;
  const base = `${environment.apiUrl}/recharge`;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [HttpClientTestingModule, FormsModule],
      declarations: [RatesComponent]
    }).compileComponents();

    fixture = TestBed.createComponent(RatesComponent);
    component = fixture.componentInstance;
    http = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
    http.expectOne(`${base}/rates`).flush([rate()]);
    http.expectOne(`${base}/config`).flush(CONFIG);
    fixture.detectChanges();
  });

  afterEach(() => {
    http.match(() => true);
    http.verify();
  });

  // -- grouping: an open row with a provisional-sounding note is flagged ------------------

  it('groups an open, provisional-sounding row under "needs the owner\'s confirmation"', () => {
    expect(component.flaggedRates.length).toBe(1);
    expect(component.confirmedRates.length).toBe(0);
    expect(fixture.nativeElement.textContent).toContain("Needs the owner's confirmation");
  });

  it('does not flag a CLOSED row even if its own note still reads as provisional', () => {
    component.rates = [rate({ effectiveTo: '2026-12-10', supersededBy: 2 })];
    fixture.detectChanges();

    expect(component.flaggedRates.length).toBe(0);
    expect(component.confirmedRates.length).toBe(1);
  });

  it('never classifies the free-text note into a lookup of categories', () => {
    // ⚠ Must not build a 3-value enum out of `note` — it renders whatever text is there,
    // verbatim, never a derived "PORTAL"/"CONFIRMED" label.
    component.rates = [rate({ note: 'Some unusual free text nobody wrote a case for' })];
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('Some unusual free text nobody wrote a case for');
  });

  // -- Supersede: never offered on a closed row -------------------------------------------

  it('never offers Supersede on an already-closed row', () => {
    expect(component.canSupersede(rate({ effectiveTo: null }))).toBe(true);
    expect(component.canSupersede(rate({ effectiveTo: '2026-12-10' }))).toBe(false);
  });

  it('expands two boxes and an arrow in place, never an in-place edit form', () => {
    component.startSupersede(rate());
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.supersede-panel')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('.box-closing')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('.box-opening')).toBeTruthy();
    // No input is prefilled with the row's own rate — the new rate is always typed fresh.
    const pctInput = fixture.nativeElement.querySelector('.pct-input') as HTMLInputElement;
    expect(pctInput.value).toBe('');
  });

  it('splices closed/opened from the response directly, without refetching the list', () => {
    component.startSupersede(rate());
    component.supersedeNewRatePctInput = '2.60';
    component.supersedeCloseDateInput = '2026-12-10';
    component.submitSupersede(rate());

    const req = http.expectOne(`${base}/rates/1/supersede`);
    expect(req.request.body).toEqual({ newRatePct: 2.6, closeDate: '2026-12-10', note: undefined });
    req.flush({
      closed: rate({ effectiveTo: '2026-12-10', supersededBy: 2, correctable: false }),
      opened: rate({
        rateId: 2,
        ratePct: 2.6,
        effectiveFrom: '2026-12-10',
        effectiveTo: null,
        note: 'Confirmed with Jio',
        supersededBy: null
      })
    });
    fixture.detectChanges();

    http.expectNone(`${base}/rates`);
    expect(component.rates.length).toBe(2);
    expect(component.supersedingRateId).toBeNull();
  });

  // -- Correct: only ever offered under the exact three-field condition -------------------

  it('offers Correct only when correctable, superseded, and not yet corrected', () => {
    expect(component.canCorrect(rate({ correctable: true, supersededBy: 2, correctionVoucherId: null }))).toBe(true);
    expect(component.canCorrect(rate({ correctable: false, supersededBy: 2, correctionVoucherId: null }))).toBe(false);
    expect(component.canCorrect(rate({ correctable: true, supersededBy: null, correctionVoucherId: null }))).toBe(false);
    expect(component.canCorrect(rate({ correctable: true, supersededBy: 2, correctionVoucherId: 9 }))).toBe(false);
  });

  it('shows a quiet reason, never a button, when correctable is false', () => {
    const notCorrectable = rate({ effectiveTo: '2026-12-10', supersededBy: 2, correctable: false, note: 'Confirmed' });
    component.rates = [notCorrectable];
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('margin is checked fresh at top-up time');
    expect(fixture.nativeElement.querySelector('.btn-correct')).toBeNull();
  });

  it('posts the correction and never recomputes the amount client-side', () => {
    const closed = rate({ effectiveTo: '2026-12-10', supersededBy: 2, correctable: true, correctionVoucherId: null });
    component.rates = [closed];
    fixture.detectChanges();

    component.startCorrect(closed);
    component.correctNoteInput = 'Re-confirmed with the business';
    component.submitCorrect(closed);

    const req = http.expectOne(`${base}/rates/1/corrections`);
    expect(req.request.body).toEqual({
      asOfDate: component.correctAsOfDateInput,
      note: 'Re-confirmed with the business'
    });
    req.flush({
      voucherId: 55,
      debitAccountCode: 'FLOAT_A1TOPUP',
      creditAccountCode: 'INC_RCHG_COMM',
      amount: 2.0,
      asOfDate: '2026-12-10'
    });
    fixture.detectChanges();

    expect(component.rates[0].correctionVoucherId).toBe(55);
    expect(component.rates[0].correctionAmount).toBe(2.0);
    expect(fixture.nativeElement.textContent).toContain('Dr FLOAT_A1TOPUP');
    expect(fixture.nativeElement.querySelector('.badge-corrected')).toBeTruthy();
  });

  it('renders the reduced settled state, with no guessed direction, for a row read already-corrected from the server', () => {
    const alreadyCorrected = rate({
      effectiveTo: '2026-12-10',
      supersededBy: 2,
      correctable: true,
      correctionVoucherId: 55,
      correctionAmount: 2.0,
      correctionAsOfDate: '2026-12-10'
    });
    component.rates = [alreadyCorrected];
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.badge-corrected')).toBeTruthy();
    expect(fixture.nativeElement.textContent).not.toContain('Dr ');
    expect(fixture.nativeElement.textContent).toContain('2.00');
  });

  it('requires a note before Correct can be submitted', () => {
    const closed = rate({ effectiveTo: '2026-12-10', supersededBy: 2, correctable: true });
    component.startCorrect(closed);
    expect(component.canSubmitCorrect).toBe(false);
    component.correctNoteInput = 'why';
    expect(component.canSubmitCorrect).toBe(true);
  });

  // -- Load failure ------------------------------------------------------------------------

  it('shows the server error and offers to retry', () => {
    component.load();
    http.expectOne(`${base}/rates`).flush(
      { code: 'INTERNAL_ERROR', message: 'Something broke', traceId: 't1' },
      { status: 500, statusText: 'Server Error' }
    );
    fixture.detectChanges();

    expect(component.loadError).toBeTruthy();
    expect(fixture.nativeElement.querySelector('.fault')).toBeTruthy();
  });
});

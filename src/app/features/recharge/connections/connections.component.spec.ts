import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { ComponentFixture, TestBed, fakeAsync, tick } from '@angular/core/testing';
import { FormsModule } from '@angular/forms';
import { environment } from '../../../../environments/environment';
import { CounterConfigResponse, TvConnectionResponse } from '../model/recharge.models';
import { ConnectionsComponent } from './connections.component';

function row(overrides: Partial<TvConnectionResponse> = {}): TvConnectionResponse {
  return {
    connectionNumber: '02700431198',
    operatorCode: 'DISHTV',
    name: 'R. Pawar',
    contactNumber: '9960448201',
    whatsappNumber: '9823012345',
    active: true,
    retiredOn: null,
    retiredReason: null,
    ...overrides
  };
}

const CONFIG: CounterConfigResponse = {
  operators: [
    { code: 'DISHTV', name: 'Dish TV', serviceType: 'TV', defaultRouteCode: 'A1TOPUP', presets: [] }
  ],
  routes: [{ code: 'A1TOPUP', name: 'A1Topup' }],
  creditWarningDays: 30,
  fyStartMonth: 4,
  currentFinancialYear: '2026-27',
  changeDisplayThreshold: 5,
  surchargeDefaultTv: 10,
  surchargeDefaultMobile: 0
};

describe('ConnectionsComponent', () => {
  let fixture: ComponentFixture<ConnectionsComponent>;
  let component: ConnectionsComponent;
  let http: HttpTestingController;
  const base = `${environment.apiUrl}/recharge`;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [HttpClientTestingModule, FormsModule],
      declarations: [ConnectionsComponent]
    }).compileComponents();

    fixture = TestBed.createComponent(ConnectionsComponent);
    component = fixture.componentInstance;
    http = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
    http.expectOne(`${base}/config`).flush(CONFIG);
  });

  afterEach(() => {
    http.match(() => true);
    http.verify();
  });

  // -- the 2-character minimum, same rule the counter's own search follows -------------

  it('does not search under 2 characters, and says so', fakeAsync(() => {
    component.onQuery('p');
    tick(300);
    fixture.detectChanges();

    expect(component.queryTooShort).toBe(true);
    expect(fixture.nativeElement.textContent).toContain('Type at least 2 characters');
    http.expectNone((req) => req.url === `${base}/tv-connections`);
  }));

  it('searches once 2 characters are typed', fakeAsync(() => {
    component.onQuery('pa');
    tick(300);

    const req = http.expectOne(
      (r) => r.url === `${base}/tv-connections` && r.params.get('query') === 'pa'
    );
    // The counter's own search always passes `includeRetired=false`; Active is this
    // screen's own default, so the first search omits the parameter the same way.
    expect(req.request.params.has('includeRetired')).toBe(false);
    req.flush([row()]);
    fixture.detectChanges();

    expect(component.rows.length).toBe(1);
    expect(fixture.nativeElement.textContent).toContain('R. Pawar');
  }));

  // -- the status filter -----------------------------------------------------------------

  it('asks the server for the combined set on "All", not just active', fakeAsync(() => {
    component.onQuery('pa');
    tick(300);
    http.expectOne(() => true).flush([row()]);

    component.chooseStatus('ALL');
    tick(300);
    const req = http.expectOne((r) => r.url === `${base}/tv-connections`);
    expect(req.request.params.get('includeRetired')).toBe('true');
    req.flush([row(), row({ connectionNumber: '1183518891', active: false, retiredOn: '2026-11-12' })]);
    fixture.detectChanges();

    expect(component.visibleRows.length).toBe(2);
  }));

  /**
   * ⚠ The server's `includeRetired` is a plain boolean — active-only, or
   * active-and-retired together — not a three-way filter. "Retired" asks for the
   * combined set and narrows it client-side; there is no server parameter for
   * "retired only".
   */
  it('narrows "Retired" from the combined set client-side', fakeAsync(() => {
    component.onQuery('pa');
    tick(300);
    http.expectOne(() => true).flush([row()]);

    component.chooseStatus('RETIRED');
    tick(300);
    const req = http.expectOne((r) => r.url === `${base}/tv-connections`);
    expect(req.request.params.get('includeRetired')).toBe('true');
    req.flush([row(), row({ connectionNumber: '1183518891', active: false, retiredOn: '2026-11-12' })]);
    fixture.detectChanges();

    expect(component.visibleRows.length).toBe(1);
    expect(component.visibleRows[0].connectionNumber).toBe('1183518891');
  }));

  // -- retiring, in place, never a modal --------------------------------------------------

  it('expands a row in place to retire it, with no reason required', fakeAsync(() => {
    component.onQuery('pa');
    tick(300);
    http.expectOne(() => true).flush([row()]);
    fixture.detectChanges();

    component.startRetire(row());
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.retire-panel')).toBeTruthy();

    component.confirmRetire(row());
    const req = http.expectOne(`${base}/tv-connections/02700431198/retire`);
    expect(req.request.body.reason).toBeUndefined();
    req.flush(row({ active: false, retiredOn: '2026-12-01' }));
    fixture.detectChanges();

    expect(component.retiringNumber).toBeNull();
    expect(component.rows[0].active).toBe(false);
  }));

  /**
   * ⚠ The artboard's own mid-retire row merges Name/contact/WhatsApp, Linked customer
   * and Status into one wide `colspan="3"` cell — the confirm panel gets the row's full
   * width, not the narrow Status column alone.
   */
  it('gives the confirm panel the row\'s full width while retiring, not just the Status column', fakeAsync(() => {
    component.onQuery('pa');
    tick(300);
    http.expectOne(() => true).flush([row()]);
    fixture.detectChanges();

    component.startRetire(row());
    fixture.detectChanges();
    const retiringCell = fixture.nativeElement.querySelector('.conn-retiring-cell') as HTMLTableCellElement;
    expect(retiringCell).toBeTruthy();
    expect(retiringCell.colSpan).toBe(3);
    expect(retiringCell.querySelector('.retire-panel')).toBeTruthy();
  }));

  it('shows an operator\'s human name, never the lookup code', fakeAsync(() => {
    component.onQuery('pa');
    tick(300);
    http.expectOne(() => true).flush([row()]);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.conn-operator')?.textContent?.trim()).toBe('Dish TV');
  }));

  it('sends a typed reason, trimmed, or omits it entirely', fakeAsync(() => {
    component.onQuery('pa');
    tick(300);
    http.expectOne(() => true).flush([row()]);

    component.startRetire(row());
    component.retireReason = '  replaced with a new box  ';
    component.confirmRetire(row());

    const req = http.expectOne(`${base}/tv-connections/02700431198/retire`);
    expect(req.request.body).toEqual({ reason: 'replaced with a new box' });
    req.flush(row({ active: false, retiredOn: '2026-12-01', retiredReason: 'replaced with a new box' }));
  }));

  it('Cancel closes the panel and asks the server nothing', fakeAsync(() => {
    component.onQuery('pa');
    tick(300);
    http.expectOne(() => true).flush([row()]);
    fixture.detectChanges();

    component.startRetire(row());
    fixture.detectChanges();
    component.closeRetirePanel();
    fixture.detectChanges();

    expect(component.retiringNumber).toBeNull();
    http.expectNone(`${base}/tv-connections/02700431198/retire`);
  }));

  it('renders an already-retired row\'s own status line, under "All"', fakeAsync(() => {
    const retired = row({ active: false, retiredOn: '2026-11-01', retiredReason: 'wrong CONTACT_NUM' });
    // A real "Active" search never returns a retired row at all — the server's own
    // `includeRetired=false` already excludes it. "All" is the realistic path here.
    component.chooseStatus('ALL');
    component.onQuery('pa');
    tick(300);
    http.expectOne(() => true).flush([retired]);
    fixture.detectChanges();

    // ⚠ No Retire button at all on an already-retired row — only its own status line.
    expect(fixture.nativeElement.querySelector('.retire-panel')).toBeNull();
    const html = fixture.nativeElement.textContent as string;
    expect(html).toContain('RETIRED');
    expect(html).toContain('wrong CONTACT_NUM');
  }));

  it('an "Active" view stops showing a row the instant it is retired, not just dims it', fakeAsync(() => {
    component.onQuery('pa');
    tick(300);
    http.expectOne(() => true).flush([row()]);
    fixture.detectChanges();
    expect(component.visibleRows.length).toBe(1);

    component.startRetire(row());
    component.confirmRetire(row());
    http.expectOne(`${base}/tv-connections/02700431198/retire`)
      .flush(row({ active: false, retiredOn: '2026-12-01' }));
    fixture.detectChanges();

    expect(component.visibleRows.length).toBe(0);
    expect(fixture.nativeElement.textContent).not.toContain('RETIRED');
  }));

  // -- no add, no edit, and no linked-customer computation --------------------------------

  it('offers no add and no edit action anywhere on this screen', fakeAsync(() => {
    component.onQuery('pa');
    tick(300);
    http.expectOne(() => true).flush([row()]);
    fixture.detectChanges();

    const html = fixture.nativeElement.textContent as string;
    expect(html).not.toContain('Edit');
    expect(html).not.toContain('Add');
    expect(fixture.nativeElement.querySelector('#add-box')).toBeNull();
  }));

  /**
   * ⚠ `TvConnectionResponse` carries no `customerId` at all (design-domain.md §4.6) —
   * always "—", never computed from a name or contact match.
   */
  it('shows "—" for the linked customer on every row', fakeAsync(() => {
    component.onQuery('pa');
    tick(300);
    http.expectOne(() => true).flush([row()]);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.conn-linked')?.textContent?.trim()).toBe('—');
  }));
});

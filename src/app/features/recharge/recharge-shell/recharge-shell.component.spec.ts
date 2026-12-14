import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { environment } from '../../../../environments/environment';
import { AccountPreview, AccountResponse, ClosePreviewResponse } from '../../accounts/model/accounts.models';

const base = environment.apiUrl;

function account(overrides: Partial<AccountResponse>): AccountResponse {
  return {
    accountCode: 'X',
    displayName: 'X',
    accountType: 'ASSET',
    businessCode: 'SHARED',
    reportGroup: 'FLOAT',
    cashPool: null,
    isPoolPrimary: false,
    allowManual: false,
    requiresParty: false,
    reconcilable: true,
    floatPattern: 'BONUS_TOPUP',
    sortOrder: 0,
    ...overrides
  };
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

/**
 * The section shell, exercised through the real router so the redirect, the tab
 * highlighting and the Alt map are all tested as they actually resolve.
 */
describe('RechargeShellComponent', () => {
  let harness: RouterTestingHarness;
  let router: Router;
  let http: HttpTestingController;

  beforeEach(async () => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([
          {
            path: 'recharge',
            loadChildren: () => import('../recharge.module').then((m) => m.RechargeModule)
          }
        ])
      ]
    });

    harness = await RouterTestingHarness.create();
    router = TestBed.inject(Router);
    http = TestBed.inject(HttpTestingController);
  });

  /** Flushes every pending request for a URL — the shell's own NavigationEnd re-sync can
   *  fire a second request for the very navigation that just created it, so a single
   *  `expectOne` is not safe here. */
  function flushAll(url: string, body: AccountResponse[] | ClosePreviewResponse): void {
    http.match(url).forEach((req) => req.flush(body));
  }

  /** The bar's tabs, in the order they are rendered. */
  function tabs(): HTMLAnchorElement[] {
    return Array.from(harness.fixture.nativeElement.querySelectorAll('.tab'));
  }

  function currentTabLabel(): string | undefined {
    const current = harness.fixture.nativeElement.querySelector('.tab.is-current');
    return current?.querySelector('.tab-label')?.textContent?.trim();
  }

  it('opens on the counter, not on a search screen', async () => {
    await harness.navigateByUrl('/recharge');

    expect(router.url).toBe('/recharge/counter');
    expect(currentTabLabel()).toBe('Counter');
  });

  it('draws the six tabs the artboards draw, and no Failures tab', async () => {
    await harness.navigateByUrl('/recharge/counter');

    const labels = tabs().map((tab) => tab.querySelector('.tab-label')?.textContent?.trim());
    expect(labels).toEqual(['Counter', 'Worklist', 'History', 'Float top-up', 'Rates', 'Connections']);
  });

  it('hints and declares a shortcut on every tab, matching its position', async () => {
    await harness.navigateByUrl('/recharge/counter');

    tabs().forEach((tab, index) => {
      expect(tab.querySelector('.tab-shortcut')?.textContent?.trim()).toBe(`Alt+${index + 1}`);
      expect(tab.getAttribute('aria-keyshortcuts')).toBe(`Alt+${index + 1}`);
    });
  });

  it('navigates on Alt + the tab position', async () => {
    await harness.navigateByUrl('/recharge/counter');

    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit4', altKey: true }));
    await harness.fixture.whenStable();

    expect(router.url).toBe('/recharge/float');
    expect(currentTabLabel()).toBe('Float top-up');
  });

  it('navigates to Connections on Alt+6, its own screen reached independently of the counter', async () => {
    await harness.navigateByUrl('/recharge/counter');

    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit6', altKey: true }));
    await harness.fixture.whenStable();

    expect(router.url).toBe('/recharge/connections');
    expect(currentTabLabel()).toBe('Connections');
  });

  it('leaves Alt+7 alone, because there is no seventh tab', async () => {
    await harness.navigateByUrl('/recharge/counter');

    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit7', altKey: true }));
    await harness.fixture.whenStable();

    expect(router.url).toBe('/recharge/counter');
  });

  it('ignores Alt when the browser or the OS already owns the combination', async () => {
    await harness.navigateByUrl('/recharge/counter');

    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit2', altKey: true, metaKey: true }));
    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit2', altKey: true, ctrlKey: true }));
    await harness.fixture.whenStable();

    expect(router.url).toBe('/recharge/counter');
  });

  it('keeps the Worklist tab lit while a failure is being sorted out', async () => {
    await harness.navigateByUrl('/recharge/worklist/9881203114');

    expect(currentTabLabel()).toBe('Worklist');
  });

  it('carries the float strip on the counter and drops it on the failure screen', async () => {
    await harness.navigateByUrl('/recharge/counter');
    expect(harness.fixture.nativeElement.querySelector('.float-strip')).toBeTruthy();

    await harness.navigateByUrl('/recharge/worklist/9881203114');
    expect(harness.fixture.nativeElement.querySelector('.float-strip')).toBeNull();
  });

  it('shows each float wallet\'s face value, read from accounts and close-preview', async () => {
    await harness.navigateByUrl('/recharge/counter');

    const accounts: AccountResponse[] = [
      account({ accountCode: 'CASH_SAFE', displayName: 'Cash-Safe', floatPattern: null, reportGroup: 'CASH_AND_BANK' }),
      account({ accountCode: 'FLOAT_ARTL', displayName: 'Airtel Float' }),
      account({ accountCode: 'FLOAT_VI', displayName: 'Vi Float' }),
      // No face ledger yet — a float account can have none, same as a non-float one.
      account({ accountCode: 'FLOAT_RJIO', displayName: 'Jio Float' })
    ];
    const preview: ClosePreviewResponse = {
      pools: [],
      accounts: [
        accountPreview({ accountCode: 'FLOAT_ARTL', displayName: 'Airtel Float', derivedBalance: 2000, faceLedger: 2060 }),
        accountPreview({ accountCode: 'FLOAT_VI', displayName: 'Vi Float', derivedBalance: 1500.5, faceLedger: 1500.5 }),
        accountPreview({ accountCode: 'FLOAT_RJIO', displayName: 'Jio Float', derivedBalance: 0, faceLedger: null })
      ]
    };

    flushAll(`${base}/accounts`, accounts);
    flushAll(`${base}/accounts/close-preview`, preview);
    harness.fixture.detectChanges();

    const wallets = Array.from<HTMLElement>(harness.fixture.nativeElement.querySelectorAll('.float-wallet'));
    expect(wallets.map((wallet) => wallet.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
      'Airtel Float ₹2,060.00',
      'Vi Float ₹1,500.50',
      // No face ledger yet — falls back to the em-dash rather than "₹null".
      'Jio Float —'
    ]);
  });

  it('shows nothing on the strip rather than breaking the shell when accounts fails to load', async () => {
    await harness.navigateByUrl('/recharge/counter');

    http.match(`${base}/accounts`).forEach((req) => req.error(new ProgressEvent('error')));
    http.match(`${base}/accounts/close-preview`).forEach((req) => req.error(new ProgressEvent('error')));
    harness.fixture.detectChanges();

    expect(harness.fixture.nativeElement.querySelector('.float-strip')).toBeTruthy();
    expect(harness.fixture.nativeElement.querySelectorAll('.float-wallet').length).toBe(0);
  });

  it('offers a way back to the dashboard, which the artboards leave as plain text', async () => {
    await harness.navigateByUrl('/recharge/counter');

    const name: HTMLAnchorElement = harness.fixture.nativeElement.querySelector('.section-name');
    expect(name.getAttribute('href')).toBe('/home');
  });
});

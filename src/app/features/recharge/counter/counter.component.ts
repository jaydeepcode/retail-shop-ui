import { Component, ElementRef, HostListener, OnDestroy, OnInit, ViewChild } from '@angular/core';
import { Subject, Subscription } from 'rxjs';
import { catchError, debounceTime, distinctUntilChanged, of, switchMap } from 'rxjs';
import {
  AddTvConnectionRequest,
  CounterConfigResponse,
  CreateCustomerRequest,
  CreateCustomerRequestResult,
  CreditCustomerResponse,
  EditTvConnectionRequest,
  MarkCompleteRequest,
  MarkFailedRequest,
  NumberHintResponse,
  OperatorConfig,
  RechargeResponse,
  ServiceType,
  SettlementMethod,
  TransactionResponse,
  TvConnectionResponse
} from '../model/recharge.models';
import { formatElapsed } from '../../shared/elapsed';
import { newIdempotencyKey } from '../../shared/idempotency-key';
import { RechargeApiService } from '../services/recharge-api.service';
import {
  asExistingCustomer,
  asExistingTvConnection,
  errorSentence,
  firstBadRechargeIndex,
  isRouteFixable
} from '../services/recharge-error';
import { basketTotal, BasketLine, toRechargeLines } from './basket';
import { PaymentLine, Tender } from '../../shared/payment/tender';

/** Artboard 1 and 3 are this in `entry`; artboard 2 is this in `waiting`. */
type CounterState = 'entry' | 'waiting';

/** How a TV connection got into the basket. */
type TvMode = 'search' | 'manual';

/**
 * The counter — artboards 1, 2 and 3, which are one screen in two states.
 *
 * Entry and payment share a screen because 94% of sales never need a second one, and the
 * screen does NOT clear when payment is taken: the job is not finished until the recharge
 * has been done in the operator's app. Artboard 2's note is explicit that this is a state
 * and not a dialog — "you have to leave this app to do the recharge. A dialog would sit on
 * top of everything while you were away, and you would come back unsure whether it was
 * still live." §8.1:550 rejected a modal once already, for the same reason.
 *
 * Keyboard first, because the whole point of the counter is that it never needs a mouse:
 * F1/F2 pick the service, Enter adds to the basket, F12 takes payment, F8/F9 answer
 * "did it go through?", Esc sets a sale aside. Alt+1..5 belong to the section bar.
 */
@Component({
  selector: 'app-counter',
  templateUrl: './counter.component.html',
  styleUrl: './counter.component.scss'
})
export class CounterComponent implements OnInit, OnDestroy {
  config: CounterConfigResponse | null = null;
  configError = '';

  state: CounterState = 'entry';

  // -- the entry form ------------------------------------------------------
  serviceType: ServiceType = 'MOBILE';
  numberText = '';
  operatorCode = '';
  amountText = '';
  surchargeText = '';
  /** Until the staff touch it, the server's configured default is authoritative. */
  private surchargeTouched = false;

  /** The seen-before hint. `known: false` is ordinary — `rc_recharge` is empty until V15. */
  hintChecked = false;
  hintKnown = false;
  hintSummary = '';

  // -- TV entry ------------------------------------------------------------
  tvMode: TvMode = 'search';
  connectionQuery = '';
  connectionResults: TvConnectionResponse[] = [];
  connectionSearching = false;
  chosenConnection: TvConnectionResponse | null = null;
  /** The last-recharge hint for a chosen connection — artboards 3c-1/3c-2's "Last recharge"
   *  line and the amount's prefill. Reuses `/number-hints`, which is generic over
   *  `ServiceType` — nothing server-side is TV-specific here. */
  connectionHint: NumberHintResponse | null = null;
  connectionHintLoading = false;

  // -- TV inline add (artboard 3b) — replaces the bare fallback when search finds nothing --
  addBoxNumber = '';
  addOperatorCode = '';
  addName = '';
  addContact = '';
  addWhatsapp = '';
  addSaving = false;
  addError = '';

  // -- TV inline edit (artboards 3c-1/3c-2), on a picked connection's card -----------------
  editingConnection = false;
  editName = '';
  editContact = '';
  editWhatsapp = '';
  editSaving = false;
  editError = '';

  // -- the basket ----------------------------------------------------------
  basket: BasketLine[] = [];
  entryError = '';
  /** Set from `fieldErrors`' index paths, so the cursor lands on the line the server named. */
  badLineIndex: number | null = null;

  settling = false;
  settleError = '';

  // -- the waiting state ---------------------------------------------------
  /** The settled payment this screen is holding until every recharge is answered. */
  held: TransactionResponse | null = null;
  /** Which of `held.recharges` is being answered. One at a time, never in bulk (§4.4). */
  answeringIndex = 0;
  vendorRef = '';
  routeOverride = '';
  answering = false;
  answerError = '';
  /** The failure is one a different route would fix, so the picker is called out. */
  answerNeedsRoute = false;
  /** What has already been answered, so the screen can show progress on a 2-line basket. */
  answered: RechargeResponse[] = [];

  // -- vendor-pending (design-vendor-gateway.md §6) ------------------------
  checkingStatus = false;
  /** Bumped every second while `waiting`, purely to re-run change detection so
   *  `elapsedLabel`/`isStuck` stay current — §6.2's "a running counter, not a spinner." */
  private pendingTick = 0;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  /** The foreground poll (§5.1.1/§6.2) — cleared whenever the current line changes,
   *  resolves, or this screen leaves `waiting`, so it never outlives what it was polling. */
  private pollTimer: ReturnType<typeof setTimeout> | null = null;

  // -- the confirm hold (next-session-vendor-gateway-manual-fallback.md §1) ----------
  /** True while showing the brief, skippable pause after a line resolved with nobody
   *  clicking anything — a synchronous vendor reply, or a poll. Never set for a line
   *  staff answered themselves with F8/F9: they already know the outcome. */
  isHolding = false;
  holdSecondsLeft = 0;
  private holdTimer: ReturnType<typeof setInterval> | null = null;
  private pendingAfterHold: (() => void) | null = null;

  @ViewChild('numberField') numberField?: ElementRef<HTMLInputElement>;
  @ViewChild('amountField') amountField?: ElementRef<HTMLInputElement>;
  @ViewChild('connectionField') connectionField?: ElementRef<HTMLInputElement>;
  @ViewChild('editNameField') editNameField?: ElementRef<HTMLInputElement>;
  @ViewChild('editContactField') editContactField?: ElementRef<HTMLInputElement>;
  @ViewChild('editWhatsappField') editWhatsappField?: ElementRef<HTMLInputElement>;

  /**
   * One key per basket, kept across retries and replaced only when the basket changes.
   * Sending the same key twice returns the original transaction rather than charging
   * twice, which is what makes a retry after a timeout safe.
   */
  private idempotencyKey = newIdempotencyKey();

  private readonly numberProbe = new Subject<string>();
  private readonly connectionProbe = new Subject<string>();
  private readonly subscriptions = new Subscription();

  /**
   * How the customer paid — the three buttons, the split rows, the credit panel and
   * every rule about them (`shared/payment/tender.ts`).
   *
   * ⚠ `totalToMatch` is a function rather than a figure: the basket changes while the
   * panel is on screen, and a copied number would be a second opinion about the total.
   * `onEdit` is what used to be `toggleMethod`'s first line — changing the tender drops
   * a settle error that no longer describes it.
   */
  readonly tender: Tender;

  constructor(private api: RechargeApiService) {
    this.tender = new Tender({
      directory: api,
      totalToMatch: () => this.provisionalTotal,
      changeThreshold: () => this.config?.changeDisplayThreshold ?? 0,
      onEdit: () => (this.settleError = ''),
      errorSentence,
      asExistingCustomer
    });
  }

  ngOnInit(): void {
    this.subscriptions.add(
      this.api.config().subscribe({
        next: (config) => {
          this.config = config;
          this.pickDefaultOperator();
          this.resetSurchargeToDefault();
        },
        error: (error) => (this.configError = errorSentence(error))
      })
    );

    // The hint is worth asking for: 88.5% of mobile numbers and 93.6% of TV go to one
    // seen before, and the operator differs on only 8.8% of mobile repeats (§14.10).
    this.subscriptions.add(
      this.numberProbe
        .pipe(
          debounceTime(250),
          distinctUntilChanged(),
          switchMap((value) =>
            this.api.numberHint('MOBILE', value).pipe(catchError(() => of(null)))
          )
        )
        .subscribe((hint) => {
          this.hintChecked = true;
          this.hintKnown = hint?.known ?? false;
          if (hint?.known) {
            this.applyHint(hint.operatorCode, hint.lastAmount, hint.lastRechargeAt);
          } else {
            this.hintSummary = '';
          }
        })
    );

    this.subscriptions.add(
      this.connectionProbe
        .pipe(
          debounceTime(250),
          distinctUntilChanged(),
          switchMap((value) => {
            this.connectionSearching = true;
            return this.api.tvConnections(value).pipe(catchError(() => of([])));
          })
        )
        .subscribe((rows) => {
          this.connectionSearching = false;
          this.connectionResults = rows;
        })
    );

  }

  ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
    this.tender.destroy();
    this.clearCopyState();
    this.stopTicking();
    this.clearPollTimer();
    this.clearHoldTimer();
  }

  private clearCopyState(): void {
    this.copied = false;
    this.copyFailed = false;
    if (this.copyResetTimer) {
      clearTimeout(this.copyResetTimer);
      this.copyResetTimer = null;
    }
  }

  // =========================================================================
  // The keyboard map
  // =========================================================================

  @HostListener('document:keydown', ['$event'])
  onKeydown(event: KeyboardEvent): void {
    // Alt belongs to the section bar's Alt+1..6, except Alt+E, which this screen claims
    // for the picked connection's own Edit button (artboard 3c-1).
    if (event.altKey) {
      if (event.key.toLowerCase() === 'e' && this.state === 'entry' && this.serviceType === 'TV'
          && this.chosenConnection && !this.editingConnection) {
        event.preventDefault();
        this.openConnectionEditor();
      }
      return;
    }
    // Modified function keys are the browser's.
    if (event.ctrlKey || event.metaKey) {
      return;
    }

    if (this.state === 'entry') {
      switch (event.key) {
        case 'F1':
          event.preventDefault();
          this.chooseService('MOBILE');
          return;
        case 'F2':
          event.preventDefault();
          this.chooseService('TV');
          return;
        case 'F12':
          event.preventDefault();
          this.takePayment();
          return;
        case 'Escape':
          if (this.editingConnection) {
            event.preventDefault();
            this.cancelConnectionEdit();
          }
          return;
        default:
          return;
      }
    }

    if (this.isHolding) {
      if (event.key === 'Enter') {
        event.preventDefault();
        this.skipHold();
      }
      return;
    }

    switch (event.key) {
      case 'F8':
        event.preventDefault();
        this.markDone();
        return;
      case 'F9':
        event.preventDefault();
        this.markFailed();
        return;
      case 'Escape':
        event.preventDefault();
        this.setAside();
        return;
      default:
        return;
    }
  }

  // =========================================================================
  // Entry
  // =========================================================================

  chooseService(serviceType: ServiceType): void {
    if (this.serviceType === serviceType) {
      return;
    }
    this.serviceType = serviceType;
    this.numberText = '';
    this.amountText = '';
    this.entryError = '';
    this.clearHint();
    this.clearConnection();
    this.tvMode = 'search';
    this.pickDefaultOperator();
    this.resetSurchargeToDefault();
    setTimeout(() => this.focusFirstField());
  }

  get operators(): OperatorConfig[] {
    return (this.config?.operators ?? []).filter((o) => o.serviceType === this.serviceType);
  }

  get chosenOperator(): OperatorConfig | null {
    return this.operators.find((o) => o.code === this.operatorCode) ?? null;
  }

  /**
   * ⚠ May legitimately be empty, and empty is an answer rather than a loading state.
   * TV operators have no presets at all and Vi has none either (open item 1), so an
   * empty list renders a bare amount field — never a spinner waiting for rows.
   */
  get presets(): number[] {
    return this.chosenOperator?.presets ?? [];
  }

  /** TV amounts are a multiple of 10 except ₹216 and three ₹1 rows, so ±₹10 is the control. */
  get usesStepper(): boolean {
    return this.serviceType === 'TV';
  }

  onNumberInput(value: string): void {
    this.numberText = value;
    this.entryError = '';
    const digits = value.replace(/\D/g, '');
    this.clearHint();
    if (digits.length === 10) {
      this.numberProbe.next(digits);
    }
  }

  /**
   * No operator is selected until one is picked or the number hint supplies it. Nothing
   * in the data justifies defaulting to one, and silently pre-selecting the busiest would
   * send a recharge to the wrong operator on the staff's first keystroke.
   */
  chooseOperator(code: string): void {
    this.operatorCode = code;
    this.entryError = '';
    // The presets belong to the operator, so the chips change under the amount. An amount
    // already typed is deliberately left alone — the staff may have meant it.
  }

  choosePreset(amount: number): void {
    this.amountText = String(amount);
    this.entryError = '';
  }

  stepAmount(by: number): void {
    const current = Number(this.amountText) || 0;
    this.amountText = String(Math.max(0, current + by));
    this.entryError = '';
  }

  onSurchargeInput(value: string): void {
    this.surchargeText = value;
    this.surchargeTouched = true;
  }

  // -- TV connection search ------------------------------------------------

  onConnectionInput(value: string): void {
    this.connectionQuery = value;
    this.chosenConnection = null;
    this.connectionHint = null;
    this.resetAddForm(value);
    // The server refuses a query under 2 characters, so it is not asked.
    if (value.trim().length >= 2) {
      this.connectionProbe.next(value.trim());
    } else {
      this.connectionResults = [];
    }
  }

  /** Artboard 3b's own form, reset to match whatever is currently typed in the search
   *  box — its own box-number field starts out holding exactly that. */
  private resetAddForm(query: string): void {
    this.addBoxNumber = query.trim();
    this.addOperatorCode = '';
    this.addName = '';
    this.addContact = '';
    this.addWhatsapp = '';
    this.addError = '';
    this.addSaving = false;
    // Same rule as `pickDefaultOperator`: only when there is exactly one choice to make.
    if (this.operators.length === 1) {
      this.addOperatorCode = this.operators[0].code;
    }
  }

  /**
   * A search that came back with nothing.
   *
   * ⚠ `/recharge/tv-connections` reads `rc_dishtv_dtls`, which holds boxes recharged
   * before — 458 of them on the restore and none at all on a fresh database — and there
   * is no count endpoint, so "nothing matches" and "nothing is on file" are
   * indistinguishable from here. Until artboard 3b existed this screen said so rather than
   * asserting the first; 3b's own copy ("No connection matches…") now asserts it anyway,
   * because the answer is the same either way — add the box — so the distinction stopped
   * mattering to the one action on offer. Followed as the spec over the earlier wording;
   * reported rather than silently changed (next-session-tv-connections-screens.md's own
   * rule when a document and an artboard disagree).
   */
  get connectionSearchFoundNothing(): boolean {
    return (
      this.connectionQuery.trim().length >= 2 &&
      !this.connectionSearching &&
      !this.connectionResults.length &&
      !this.chosenConnection
    );
  }

  chooseConnection(connection: TvConnectionResponse): void {
    this.chosenConnection = connection;
    this.connectionResults = [];
    this.connectionQuery = connection.name ?? connection.connectionNumber;
    this.numberText = connection.connectionNumber;
    // The connection knows its own operator, so the chips are not needed here.
    this.operatorCode = connection.operatorCode;
    this.editingConnection = false;
    this.editError = '';
    this.resetSurchargeToDefault();
    this.loadConnectionHint(connection.connectionNumber);
    setTimeout(() => this.amountField?.nativeElement.focus());
  }

  /**
   * ⚠ A box that is not in `rc_dishtv_dtls` has no path through artboard 3, which enters
   * TV by searching that table's 458 rows. Reported rather than invented: this is the
   * fallback, and it asks for the two things the search would have supplied.
   *
   * This is artboard 3b's "Just this once — don't save it" — kept exactly as it already
   * behaved (§20.10): not a regression to remove, and not a case to make saving
   * mandatory for.
   */
  enterConnectionByHand(): void {
    this.tvMode = 'manual';
    this.chosenConnection = null;
    this.connectionResults = [];
    this.numberText = '';
    this.pickDefaultOperator();
    setTimeout(() => this.numberField?.nativeElement.focus());
  }

  backToConnectionSearch(): void {
    this.tvMode = 'search';
    this.clearConnection();
    setTimeout(() => this.connectionField?.nativeElement.focus());
  }

  // -- TV inline add — artboard 3b -----------------------------------------

  chooseAddOperator(code: string): void {
    this.addOperatorCode = code;
    this.addError = '';
  }

  get canSaveConnection(): boolean {
    return !!this.addBoxNumber.trim() && !!this.addOperatorCode && !this.addSaving;
  }

  /**
   * "Save & continue". A 409 here means someone else just added the same box — read
   * with `asExistingTvConnection` and treated exactly like a found match, never an
   * error toast, because the row it carries is as good as the one this screen tried
   * to create.
   */
  saveConnectionAndContinue(): void {
    if (!this.canSaveConnection) {
      return;
    }
    this.addSaving = true;
    this.addError = '';
    const request: AddTvConnectionRequest = {
      dishtvNo: this.addBoxNumber.trim(),
      operatorCode: this.addOperatorCode,
      contactNum: this.addContact.trim() || undefined,
      name: this.addName.trim() || undefined,
      whatsappNum: this.addWhatsapp.trim() || undefined
    };
    this.subscriptions.add(
      this.api.addTvConnection(request).subscribe({
        next: (created) => {
          this.addSaving = false;
          this.chooseConnection(created);
        },
        error: (error) => {
          this.addSaving = false;
          const existing = asExistingTvConnection(error);
          if (existing) {
            this.chooseConnection(existing);
            return;
          }
          this.addError = errorSentence(error);
        }
      })
    );
  }

  // -- TV inline edit — artboards 3c-1/3c-2 --------------------------------

  /** The amber nudge line on a picked connection's card — only when one of the two is
   *  missing, never when both are already on file. */
  get connectionDetailMissing(): boolean {
    const connection = this.chosenConnection;
    return !!connection && (!connection.contactNumber || !connection.whatsappNumber);
  }

  /**
   * Opens the editor inline. Never called by anything but a click on `Edit` or
   * `Add them` — nothing here auto-opens it (§20.11 / "what this session must not do").
   *
   * `focusMissing` is `Add them`'s own behaviour: the cursor lands in the first empty
   * of `contactNumber`/`whatsappNumber`. Plain `Edit` (the button or Alt+E) has no
   * missing field to chase, so it lands on `Name`.
   */
  openConnectionEditor(focusMissing = false): void {
    const connection = this.chosenConnection;
    if (!connection) {
      return;
    }
    this.editingConnection = true;
    this.editName = connection.name ?? '';
    this.editContact = connection.contactNumber ?? '';
    this.editWhatsapp = connection.whatsappNumber ?? '';
    this.editError = '';
    const target: 'name' | 'contact' | 'whatsapp' = focusMissing
      ? (!connection.contactNumber ? 'contact' : 'whatsapp')
      : 'name';
    setTimeout(() => this.focusEditField(target));
  }

  /** Esc, or Cancel. Discards and returns to the card unchanged — the server is never
   *  asked, so there is nothing to undo. */
  cancelConnectionEdit(): void {
    this.editingConnection = false;
    this.editError = '';
  }

  /**
   * `PUT /recharge/tv-connections/{dishtvNo}`. Never sends `operatorCode` or `dishtvNo`
   * — `EditTvConnectionRequest` has no field for either (§20.11), and both are read
   * straight off the card rather than from anything typed here.
   */
  saveConnectionEdit(): void {
    const connection = this.chosenConnection;
    if (!connection || this.editSaving) {
      return;
    }
    this.editSaving = true;
    this.editError = '';
    const request: EditTvConnectionRequest = {
      name: this.editName.trim() || null,
      contactNum: this.editContact.trim() || null,
      whatsappNum: this.editWhatsapp.trim() || null
    };
    this.subscriptions.add(
      this.api.editTvConnection(connection.connectionNumber, request).subscribe({
        next: (updated) => {
          this.editSaving = false;
          this.editingConnection = false;
          this.chosenConnection = updated;
        },
        error: (error) => {
          this.editSaving = false;
          this.editError = errorSentence(error);
        }
      })
    );
  }

  private focusEditField(field: 'name' | 'contact' | 'whatsapp'): void {
    switch (field) {
      case 'name':
        this.editNameField?.nativeElement.focus();
        return;
      case 'contact':
        this.editContactField?.nativeElement.focus();
        return;
      case 'whatsapp':
        this.editWhatsappField?.nativeElement.focus();
    }
  }

  /**
   * The card's "Last recharge" line and the amount's prefill (artboards 3c-1/3c-2).
   *
   * `/number-hints/{serviceType}/{number}` is generic over `ServiceType` — the counter
   * already calls it for MOBILE on every keystroke (§14.10 measured 93.6% of TV
   * recharges going to a number seen before too), so this reuses it rather than adding
   * a second endpoint.
   */
  private loadConnectionHint(connectionNumber: string): void {
    this.connectionHint = null;
    this.connectionHintLoading = true;
    this.subscriptions.add(
      this.api.numberHint('TV', connectionNumber).pipe(catchError(() => of(null))).subscribe((hint) => {
        this.connectionHintLoading = false;
        this.connectionHint = hint;
        if (hint?.known && hint.lastAmount != null && !this.amountText) {
          this.amountText = String(hint.lastAmount);
        }
      })
    );
  }

  // -- adding to the basket ------------------------------------------------

  get canAddToBasket(): boolean {
    return !!this.numberText.replace(/\D/g, '') && !!this.operatorCode && Number(this.amountText) > 0;
  }

  addToBasket(): void {
    this.entryError = '';
    const digits = this.numberText.replace(/\D/g, '');

    // Shape only. The authoritative checks are the server's, because they depend on data
    // the browser does not have — that the operator is live, that a rate exists.
    if (this.serviceType === 'MOBILE' && !/^[0-9]{10}$/.test(digits)) {
      this.entryError = 'A mobile number is 10 digits.';
      this.numberField?.nativeElement.focus();
      return;
    }
    if (this.serviceType === 'TV' && !/^[0-9]{6,12}$/.test(digits)) {
      this.entryError = 'A TV connection number is 6 to 12 digits.';
      this.numberField?.nativeElement.focus();
      return;
    }
    const operator = this.chosenOperator;
    if (!operator) {
      this.entryError = 'Pick an operator.';
      return;
    }
    const amount = Number(this.amountText);
    if (!(amount >= 1)) {
      this.entryError = 'A recharge is at least ₹1.';
      this.amountField?.nativeElement.focus();
      return;
    }
    if (this.basket.length >= 20) {
      this.entryError = 'A basket takes at most 20 recharges.';
      return;
    }

    this.basket.push({
      serviceType: this.serviceType,
      number: digits,
      operatorCode: operator.code,
      operatorName: operator.name,
      amount,
      surcharge: this.surchargeToSend(),
      connectionName: this.chosenConnection?.name ?? undefined,
      defaultRouteName: this.routeNameOf(operator.defaultRouteCode)
    });

    // The basket changed, so the key must change with it.
    this.idempotencyKey = newIdempotencyKey();
    this.badLineIndex = null;
    this.settleError = '';

    this.numberText = '';
    this.amountText = '';
    this.clearHint();
    this.clearConnection();
    this.resetSurchargeToDefault();
    setTimeout(() => this.focusFirstField());
  }

  removeLine(index: number): void {
    this.basket.splice(index, 1);
    this.idempotencyKey = newIdempotencyKey();
    this.badLineIndex = null;
    this.settleError = '';
  }

  /**
   * What the basket comes to, for display before it is settled. After settling, the
   * screen reads `held.totalDue` instead — the server recomputes it so the client cannot
   * disagree, and this figure is gone the moment there is a real one.
   */
  get provisionalTotal(): number {
    return basketTotal(this.basket, (line) => this.defaultSurchargeFor(line.serviceType));
  }

  // =========================================================================
  // Payment — delegated to `tender`
  // =========================================================================

  /**
   * ⚠ Everything down to `canTakePayment` is delegation, and deliberately so.
   *
   * The rules and the state live in `Tender` (`shared/payment/tender.ts`) because the
   * ticket screen settles the same way; what is left here is the counter's own surface,
   * kept because `counter.component.spec.ts` is the guard on this extraction and reaches
   * through it 110 times. A pass-through that keeps 935 lines of assertions honest is
   * worth more than the lines it costs.
   *
   * `takePayment` is NOT delegation: what settling means is the counter's — a basket of
   * recharges, one idempotency key per basket, and a screen that then holds the sale.
   */

  get payment(): PaymentLine[] {
    return this.tender.lines;
  }

  get customerQuery(): string {
    return this.tender.customerQuery;
  }

  set customerQuery(value: string) {
    this.tender.customerQuery = value;
  }

  get customerResults(): CreditCustomerResponse[] {
    return this.tender.customerResults;
  }

  get customerSearching(): boolean {
    return this.tender.customerSearching;
  }

  isMethodOn(method: SettlementMethod): boolean {
    return this.tender.isMethodOn(method);
  }

  toggleMethod(method: SettlementMethod): void {
    this.tender.toggleMethod(method);
  }

  line(method: SettlementMethod): PaymentLine | undefined {
    return this.tender.line(method);
  }

  get isSingleMethod(): boolean {
    return this.tender.isSingleMethod;
  }

  cashLineOf(row: PaymentLine): number {
    return this.tender.cashLineOf(row);
  }

  provisionalChange(row: PaymentLine): number | null {
    return this.tender.provisionalChange(row);
  }

  tenderIsShort(row: PaymentLine): boolean {
    return this.tender.tenderIsShort(row);
  }

  get allocatedTotal(): number {
    return this.tender.allocatedTotal;
  }

  get leftToAllocate(): number {
    return this.tender.leftToAllocate;
  }

  onCustomerQuery(value: string): void {
    this.tender.onCustomerQuery(value);
  }

  chooseCustomer(customer: CreditCustomerResponse): void {
    this.tender.chooseCustomer(customer);
  }

  clearCustomer(): void {
    this.tender.clearCustomer();
  }

  get creditAmount(): number {
    return this.tender.creditAmount;
  }

  get willOweAfterThis(): number | null {
    return this.tender.willOweAfterThis;
  }

  get advanceLeftAfterThis(): number {
    return this.tender.advanceLeftAfterThis;
  }

  // -- adding a customer who is not in the book yet ------------------------

  get addingCustomer(): boolean {
    return this.tender.addingCustomer;
  }

  get newCustomer(): CreateCustomerRequest {
    return this.tender.newCustomer;
  }

  set newCustomer(value: CreateCustomerRequest) {
    this.tender.newCustomer = value;
  }

  get creatingCustomer(): boolean {
    return this.tender.creatingCustomer;
  }

  get createCustomerError(): string {
    return this.tender.createCustomerError;
  }

  get existingCustomer(): CreateCustomerRequestResult | null {
    return this.tender.existingCustomer;
  }

  startAddingCustomer(): void {
    this.tender.startAddingCustomer();
  }

  cancelAddingCustomer(): void {
    this.tender.cancelAddingCustomer();
  }

  get canCreateCustomer(): boolean {
    return this.tender.canCreateCustomer;
  }

  createCustomer(): void {
    this.tender.createCustomer();
  }

  useExistingCustomer(): void {
    this.tender.useExistingCustomer();
  }

  // -- settling, which is the counter's own --------------------------------

  get canTakePayment(): boolean {
    if (!this.basket.length || this.settling) {
      return false;
    }
    return this.tender.isReady;
  }

  takePayment(): void {
    if (!this.canTakePayment) {
      return;
    }
    this.settling = true;
    this.settleError = '';
    this.badLineIndex = null;

    this.api
      .settle(
        {
          recharges: toRechargeLines(this.basket),
          settlementLines: this.tender.settlementLines()
        },
        this.idempotencyKey
      )
      .subscribe({
        next: (transaction) => {
          this.settling = false;
          this.enterWaiting(transaction);
        },
        error: (error) => {
          this.settling = false;
          this.settleError = errorSentence(error);
          // `fieldErrors` carries index paths like `recharges[1].amount`, which is what
          // lets the cursor land on the line the server objected to.
          this.badLineIndex = firstBadRechargeIndex(error);
        }
      });
  }

  // =========================================================================
  // Waiting — artboard 2
  // =========================================================================

  private enterWaiting(transaction: TransactionResponse): void {
    this.held = transaction;
    this.answered = [];
    this.answeringIndex = 0;
    this.vendorRef = '';
    this.routeOverride = '';
    this.answerError = '';
    this.state = 'waiting';
    this.advanceToUnresolved();
  }

  /** The recharge being answered. */
  get current(): RechargeResponse | null {
    return this.held?.recharges[this.answeringIndex] ?? null;
  }

  // =========================================================================
  // Vendor-pending (design-vendor-gateway.md §6) — artboards 2b/2c
  // =========================================================================

  get isPending(): boolean {
    return this.current?.status === 'PENDING';
  }

  private pendingElapsedMs(): number {
    const changedAt = this.current?.statusChangedAt;
    void this.pendingTick;
    return changedAt ? Date.now() - new Date(changedAt).getTime() : 0;
  }

  /** §6.2's 60-minute row — automatic polling has stopped, the row has joined the
   *  worklist, and "Check now" is a real button rather than a quiet link. */
  get isStuck(): boolean {
    return this.isPending && this.pendingElapsedMs() >= 60 * 60_000;
  }

  /** §6.2's third row (beyond ~90s, under 60 minutes) — the foreground poll has
   *  dropped back to the background sweep's cadence, so the copy stops implying "any
   *  second now" even though the row has not joined the worklist yet. */
  get isPastForegroundWindow(): boolean {
    return this.isPending && !this.isStuck && this.pendingElapsedMs() >= 90_000;
  }

  get elapsedLabel(): string {
    return formatElapsed(this.pendingElapsedMs());
  }

  get lastCheckedLabel(): string {
    const checkedAt = this.current?.statusCheckedAt;
    return checkedAt ? formatElapsed(Date.now() - new Date(checkedAt).getTime()) : '';
  }

  /** The quiet link (2b) and the prominent button (2c, stuck) are the same action. */
  checkNow(): void {
    const recharge = this.current;
    if (!recharge || this.checkingStatus) {
      return;
    }
    this.checkingStatus = true;
    this.subscriptions.add(
      this.api.checkStatus(recharge.rechargeId).subscribe({
        next: (updated) => {
          this.checkingStatus = false;
          this.applyPolledStatus(recharge.rechargeId, updated);
        },
        error: (error) => {
          this.checkingStatus = false;
          this.answerError = errorSentence(error);
        }
      })
    );
  }

  /** §5.1.1 — only while THIS screen is open, on the cadence §6.2's table sets: every
   *  3-5s for ~15s, then every 8-10s to ~90s, then nothing (the backend's own background
   *  sweep, §5.1.2, carries on regardless of whether anyone is looking at this screen). */
  private scheduleNextPoll(rechargeId: number): void {
    this.clearPollTimer();
    const recharge = this.current;
    if (!recharge || recharge.rechargeId !== rechargeId || recharge.status !== 'PENDING') {
      return;
    }
    const elapsedMs = this.pendingElapsedMs();
    if (elapsedMs >= 90_000) {
      return;
    }
    const delayMs = elapsedMs < 15_000 ? 4000 : 9000;
    this.pollTimer = setTimeout(() => this.pollOnce(rechargeId), delayMs);
  }

  private pollOnce(rechargeId: number): void {
    this.api.checkStatus(rechargeId).subscribe({
      next: (updated) => this.applyPolledStatus(rechargeId, updated),
      // A failed background poll is not shown as an error — the backend's own sweep
      // will pick it back up, and "Check now" is right there if staff is watching.
      error: () => this.scheduleNextPoll(rechargeId)
    });
  }

  private applyPolledStatus(rechargeId: number, updated: RechargeResponse): void {
    if (!this.held) {
      return;
    }
    const index = this.held.recharges.findIndex((r) => r.rechargeId === rechargeId);
    if (index === -1) {
      return;
    }
    this.held = {
      ...this.held,
      recharges: this.held.recharges.map((r, i) => (i === index ? updated : r))
    };
    if (index === this.answeringIndex) {
      // Resolved by the poll, nobody clicking anything — holds, same as a line that
      // resolved synchronously (below).
      this.advanceToUnresolved();
    } else if (this.current?.rechargeId === rechargeId) {
      this.scheduleNextPoll(rechargeId);
    }
  }

  /**
   * Skip straight past any recharge `submit()`/a poll already resolved — §6.1:
   * "the screen advances exactly the way it does today when staff clicks Yes/No,
   * because mechanically that's what happened. Staff does not have to click anything
   * for an automatically-resolved recharge." Used on entering `waiting` (the common
   * synchronous case, §5.0) and after every answer/poll, in case a later line resolved
   * while an earlier one was being dealt with.
   *
   * `justAnswered` is true only right after a manual F8/F9 — the line at
   * `answeringIndex` is already resolved, but staff just told the app the outcome
   * themselves, so it is consumed with no pause
   * (next-session-vendor-gateway-manual-fallback.md §1). Every OTHER resolved line
   * this finds was resolved by the vendor with nobody watching — a synchronous
   * `submit()` reply, or a poll — and gets `beginHold`'s brief, skippable pause
   * first, which is also what fixes the gap §15 found: a line resolved
   * synchronously, before this screen even showed it, used to be spliced straight
   * into `answered[]` without ever being shown at all.
   */
  private advanceToUnresolved(justAnswered = false): void {
    this.clearPollTimer();
    if (!this.held || this.answeringIndex >= this.held.recharges.length) {
      this.startFresh();
      return;
    }
    const recharge = this.held.recharges[this.answeringIndex];
    if (this.isResolved(recharge)) {
      if (justAnswered) {
        this.answered.push(recharge);
        this.answeringIndex += 1;
        this.advanceToUnresolved();
        return;
      }
      this.beginHold(() => {
        this.answered.push(recharge);
        this.answeringIndex += 1;
        this.advanceToUnresolved();
      });
      return;
    }
    if (recharge.status === 'PENDING') {
      this.scheduleNextPoll(recharge.rechargeId);
      // Only while a PENDING line is actually on screen — not for every `waiting`
      // state, or every one of this file's existing tests would leave a 1-second
      // interval running for the rest of the suite.
      this.startTicking();
    } else {
      this.stopTicking();
    }
  }

  private isResolved(recharge: RechargeResponse): boolean {
    return recharge.status !== 'AWAITING_RECHARGE' && recharge.status !== 'PENDING';
  }

  /** The 3-second pause itself. `after` runs exactly once, either when the countdown
   *  reaches zero or when `skipHold` is clicked — never both. */
  private beginHold(after: () => void): void {
    this.clearHoldTimer();
    this.isHolding = true;
    this.holdSecondsLeft = 3;
    this.pendingAfterHold = after;
    this.holdTimer = setInterval(() => {
      this.holdSecondsLeft -= 1;
      if (this.holdSecondsLeft <= 0) {
        this.resolveHold();
      }
    }, 1000);
  }

  /** "Continue now" / "Next now" — skips whatever is left of the countdown. */
  skipHold(): void {
    this.resolveHold();
  }

  private resolveHold(): void {
    const after = this.pendingAfterHold;
    this.clearHoldTimer();
    after?.();
  }

  private clearHoldTimer(): void {
    if (this.holdTimer) {
      clearInterval(this.holdTimer);
      this.holdTimer = null;
    }
    this.isHolding = false;
    this.pendingAfterHold = null;
  }

  /** Copy for the hold panel — whether finishing this hold ends the sale or just
   *  moves to the next line of the same basket. */
  get isLastRecharge(): boolean {
    return !this.held || this.answeringIndex >= this.held.recharges.length - 1;
  }

  private clearPollTimer(): void {
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private startTicking(): void {
    this.stopTicking();
    this.tickTimer = setInterval(() => (this.pendingTick += 1), 1000);
  }

  private stopTicking(): void {
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  /**
   * The cash line's change, but only when the server says to show it.
   *
   * ⚠ Never re-derived from `changeDue` and the threshold. §14.5 keeps change under ₹5
   * off the screen — a rupee is not handed over, the customer waves it away — and the
   * rule lives server-side so two clients cannot disagree about it.
   */
  get changeToShow(): number | null {
    const cash = this.held?.settlementLines.find((l) => l.method === 'CASH');
    return cash?.changeDisplayed ? cash.changeGiven ?? null : null;
  }

  get cashTaken(): number | null {
    return this.held?.settlementLines.find((l) => l.method === 'CASH')?.amountTendered ?? null;
  }

  /** The route the success button names, and the one the override offers instead. */
  get otherRoutes(): { code: string; name: string }[] {
    const current = this.current;
    if (!current || !this.config) {
      return [];
    }
    return this.config.routes.filter((route) => route.code !== current.routeCode);
  }

  markDone(): void {
    const current = this.current;
    if (!current || this.answering) {
      return;
    }
    this.answering = true;
    this.answerError = '';
    this.answerNeedsRoute = false;
    const request: MarkCompleteRequest = {};
    if (this.vendorRef.trim()) {
      request.vendorRef = this.vendorRef.trim();
    }
    // The route rides on "yes": it is the first moment anyone knows which connection was
    // used, and an override is 2 recharges in six months, so it is one small line.
    if (this.routeOverride) {
      request.routeCode = this.routeOverride;
    }
    this.api
      .complete(current.rechargeId, request)
      .subscribe({
        next: (answered) => this.afterAnswer(answered),
        error: (error) => {
          this.answering = false;
          this.answerError = errorSentence(error);
          this.answerNeedsRoute = isRouteFixable(error);
        }
      });
  }

  markFailed(reason?: string): void {
    const current = this.current;
    if (!current || this.answering) {
      return;
    }
    this.answering = true;
    this.answerError = '';
    // A failed recharge consumes no float (§7.2:370), so no route is attributed here.
    const request: MarkFailedRequest = {};
    if (reason?.trim()) {
      request.reason = reason.trim();
    }
    this.api.fail(current.rechargeId, request).subscribe({
      next: (answered) => this.afterAnswer(answered),
      error: (error) => {
        this.answering = false;
        this.answerError = errorSentence(error);
      }
    });
  }

  private afterAnswer(answered: RechargeResponse): void {
    this.answering = false;
    // The item just answered may be stale (e.g. a poll resolved it moments before the
    // click landed) — splice the server's actual answer into `held` before advancing,
    // the same way `applyPolledStatus` does, rather than trusting the local copy.
    if (this.held) {
      const index = this.held.recharges.findIndex((r) => r.rechargeId === answered.rechargeId);
      if (index !== -1) {
        this.held = {
          ...this.held,
          recharges: this.held.recharges.map((r, i) => (i === index ? answered : r))
        };
      }
    }
    this.vendorRef = '';
    this.routeOverride = '';
    this.answerNeedsRoute = false;
    this.clearCopyState();

    // One at a time: three recharges mean three calls and three outcomes. There is
    // deliberately no complete-all, because recharge 3 failing would roll back 1 and 2.
    // `justAnswered` is true here — staff clicked F8/F9 themselves, so this one line
    // is never held, only whatever auto-resolved line (if any) comes after it.
    this.advanceToUnresolved(true);
  }

  /**
   * Copying the number, because retyping it is where a wrong recharge comes from.
   *
   * ⚠ `navigator.clipboard` is undefined outside a secure context, and this app is quite
   * likely to be opened from another machine on the shop LAN over plain HTTP rather than
   * on localhost. So there is a fallback rather than a button that silently does nothing
   * on the one machine that matters.
   */
  copied = false;
  copyFailed = false;
  private copyResetTimer: ReturnType<typeof setTimeout> | null = null;

  async copyNumber(): Promise<void> {
    const current = this.current;
    if (!current) {
      return;
    }
    // Always the plain digits: never what is on screen, which carries the 4-3-3 gaps.
    const ok = await this.writeToClipboard(current.number);
    this.copied = ok;
    this.copyFailed = !ok;
    if (this.copyResetTimer) {
      clearTimeout(this.copyResetTimer);
    }
    this.copyResetTimer = setTimeout(() => {
      this.copied = false;
      this.copyFailed = false;
      this.copyResetTimer = null;
    }, 2500);
  }

  private async writeToClipboard(text: string): Promise<boolean> {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // Fall through to the older path rather than giving up.
    }
    try {
      const scratch = document.createElement('textarea');
      scratch.value = text;
      scratch.setAttribute('readonly', '');
      scratch.style.position = 'fixed';
      scratch.style.opacity = '0';
      document.body.appendChild(scratch);
      scratch.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(scratch);
      return ok;
    } catch {
      return false;
    }
  }

  /** Esc — someone else is waiting. What is left moves to the worklist untouched. */
  setAside(): void {
    this.startFresh();
  }

  get setAsideCount(): number {
    const total = this.held?.recharges.length ?? 0;
    return total - this.answered.length;
  }

  private startFresh(): void {
    this.stopTicking();
    this.clearPollTimer();
    this.clearHoldTimer();
    this.state = 'entry';
    this.held = null;
    this.answered = [];
    this.answeringIndex = 0;
    this.basket = [];
    this.tender.reset();
    this.idempotencyKey = newIdempotencyKey();
    this.numberText = '';
    this.amountText = '';
    this.entryError = '';
    this.settleError = '';
    this.answerError = '';
    this.clearHint();
    this.clearConnection();
    this.clearCopyState();
    this.tvMode = 'search';
    this.resetSurchargeToDefault();
    setTimeout(() => this.focusFirstField());
  }

  // =========================================================================
  // Helpers
  // =========================================================================

  private focusFirstField(): void {
    if (this.serviceType === 'TV' && this.tvMode === 'search') {
      this.connectionField?.nativeElement.focus();
      return;
    }
    this.numberField?.nativeElement.focus();
  }

  private pickDefaultOperator(): void {
    const operators = this.operators;
    this.operatorCode = operators.length === 1 ? operators[0].code : '';
  }

  /**
   * Whether the counter offers our charge for what is being sold.
   *
   * ⚠ TV only (owner, 2026-10-15: "only applicable for TV, not for Mobile").
   * Driven by the server's configured default rather than by a hardcoded `=== 'TV'`,
   * so the day `surcharge.default.mobile` is set to something non-zero in
   * `rc_setting`, the field appears without a release — which is what
   * requirement 10's config-in-tables is for.
   */
  get chargeApplies(): boolean {
    return this.defaultSurchargeFor(this.serviceType) > 0;
  }

  private defaultSurchargeFor(serviceType: ServiceType): number {
    if (!this.config) {
      return 0;
    }
    // DTH by default, mobile off — §15.11 item 3 narrows §10.2 deliberately. The 198
    // historical mobile cases stay as history and are not a defect.
    return serviceType === 'TV' ? this.config.surchargeDefaultTv : this.config.surchargeDefaultMobile;
  }

  private resetSurchargeToDefault(): void {
    this.surchargeTouched = false;
    const value = this.defaultSurchargeFor(this.serviceType);
    this.surchargeText = value ? String(value) : '';
  }

  /**
   * ⚠ The tri-state, resolved at the one place it matters.
   *
   * Untouched: omitted, so the server applies its own default and stays authoritative.
   * Touched: sent explicitly, including `0`, so a cleared DTH charge survives the round
   * trip. The client never sends `0` to mean "unset" — that is the distinction
   * next-session-s3-screens.md calls out.
   */
  private surchargeToSend(): number | undefined {
    // ⚠ Mobile never sends one from this screen. The server would accept it —
    // §15.11 keeps it representable and V28's CHECK is >= 0 rather than keyed to
    // the service type — but the counter does not offer it, so sending a value
    // the staff member was never shown would be inventing money.
    if (!this.chargeApplies || !this.surchargeTouched) {
      return undefined;
    }
    const text = this.surchargeText.trim();
    if (text === '') {
      return 0;
    }
    const value = Number(text);
    return Number.isFinite(value) && value >= 0 ? value : undefined;
  }

  /** A route's human name. Lookup codes like `SRVTEB` are never shown (§6.1). */
  routeNameOf(code: string): string {
    return this.config?.routes.find((route) => route.code === code)?.name ?? code;
  }

  /** An operator's human name, same rule — a picked connection's card shows "Dish TV",
   *  never the lookup code "DISHTV" (artboard `TvPicked.dc.html`). */
  operatorNameOf(code: string): string {
    return this.config?.operators.find((operator) => operator.code === code)?.name ?? code;
  }


  private applyHint(
    operatorCode: string | null,
    lastAmount: number | null,
    lastRechargeAt: string | null
  ): void {
    if (operatorCode && this.operators.some((o) => o.code === operatorCode)) {
      this.operatorCode = operatorCode;
    }
    if (lastAmount != null && !this.amountText) {
      this.amountText = String(lastAmount);
    }
    const operatorName = this.operators.find((o) => o.code === operatorCode)?.name ?? operatorCode;
    const when = lastRechargeAt ? new Date(lastRechargeAt) : null;
    const whenText = when
      ? when.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
      : '';
    this.hintSummary = `Last recharge ${operatorName} · ₹${lastAmount} ${whenText ? 'on ' + whenText : ''}`.trim();
  }

  private clearHint(): void {
    this.hintChecked = false;
    this.hintKnown = false;
    this.hintSummary = '';
  }

  private clearConnection(): void {
    this.chosenConnection = null;
    this.connectionResults = [];
    this.connectionQuery = '';
    this.connectionSearching = false;
    this.connectionHint = null;
    this.connectionHintLoading = false;
    this.editingConnection = false;
    this.editError = '';
    this.resetAddForm('');
  }

  /** Stable identity for the basket strip, so removing a line does not re-create the rest. */
  lineKey(index: number, line: BasketLine): string {
    return `${index}:${line.number}:${line.operatorCode}:${line.amount}`;
  }
}

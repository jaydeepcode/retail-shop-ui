import { Component, HostListener, OnDestroy, OnInit } from '@angular/core';
import { Subscription, forkJoin } from 'rxjs';
import {
  CounterConfigResponse,
  MarkCompleteRequest,
  RechargeWorkItemResponse,
  RouteConfig
} from '../model/recharge.models';
import { RechargeApiService } from '../services/recharge-api.service';
import { errorSentence, isRouteFixable } from '../services/recharge-error';
import { formatElapsed } from '../../shared/elapsed';

/**
 * The worklist — artboard 4, "the leftover tray, not a queue".
 *
 * ⚠ The empty state is the MAIN state, not an edge case. §14.10 measured 468 of 681
 * active hours holding exactly one recharge, the busiest hour in six months holding 7,
 * and 89% of recharges having more than five minutes before the next. At six or seven a
 * day there is nothing to batch, so this screen is normally empty and says so in words
 * rather than showing a bare table with no rows.
 *
 * Complete is one recharge at a time. There is deliberately NO bulk complete-all: it
 * would let recharge 3 failing roll back recharges 1 and 2 (§4.4). Three at once means
 * three calls and three outcomes.
 *
 * It carries the same two buttons as the counter — F8 went through, F9 failed — so there
 * is one thing to learn and not two.
 */
@Component({
  selector: 'app-worklist',
  templateUrl: './worklist.component.html',
  styleUrl: './worklist.component.scss'
})
export class WorklistComponent implements OnInit, OnDestroy {
  config: CounterConfigResponse | null = null;

  awaiting: RechargeWorkItemResponse[] = [];
  failures: RechargeWorkItemResponse[] = [];

  loading = true;
  loadError = '';

  /** The row being picked up again, in the right-hand panel. */
  selected: RechargeWorkItemResponse | null = null;
  vendorRef = '';
  routeOverride = '';
  answering = false;
  answerError = '';
  /** The failure is one a different route would fix, so the picker is called out. */
  answerNeedsRoute = false;
  /** "Check now" on a stuck `PENDING` row (design-vendor-gateway.md §5.1/§6.2). */
  checkingStatus = false;

  private readonly subscriptions = new Subscription();

  constructor(private api: RechargeApiService) {}

  ngOnInit(): void {
    this.load();
    this.subscriptions.add(
      this.api.config().subscribe({
        next: (config) => (this.config = config),
        // The tray still works without it; only the route override needs the route list.
        error: () => (this.config = null)
      })
    );
  }

  ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
  }

  /** Neither tray is ever filtered by financial year — anything open shows, whenever it started. */
  load(): void {
    this.loading = true;
    this.loadError = '';
    this.subscriptions.add(
      forkJoin({
        awaiting: this.api.awaiting(0, 50),
        failures: this.api.failures(0, 50)
      }).subscribe({
        next: ({ awaiting, failures }) => {
          this.loading = false;
          this.awaiting = awaiting?.content ?? [];
          this.failures = failures?.content ?? [];
          // A row that has been answered elsewhere must not stay selected. Checked
          // across both trays now that a stuck-`PENDING` failures row is selectable
          // too (§5.1/§6.2) — it used to only ever be an `awaiting` row.
          const stillThere = [...this.awaiting, ...this.failures].some(
            (r) => r.rechargeId === this.selected?.rechargeId
          );
          if (this.selected && !stillThere) {
            this.selected = null;
          }
          if (!this.selected && this.awaiting.length) {
            this.select(this.awaiting[0]);
          }
        },
        error: (error) => {
          this.loading = false;
          this.loadError = errorSentence(error);
        }
      })
    );
  }

  get isEmpty(): boolean {
    return !this.loading && !this.loadError && !this.awaiting.length && !this.failures.length;
  }

  /**
   * The money held against things not finished.
   *
   * Summed from the rows for this tray's own line. The authoritative figure is the day
   * summary's `heldPending`, which is the `RCHG_PENDING` account balance and therefore
   * reconciles — this is the same money described per row, not a second opinion on it.
   */
  get heldHere(): number {
    const rows = [...this.awaiting, ...this.failures];
    const paise = rows.reduce(
      (sum, row) => sum + Math.round(row.amount * 100) + Math.round(row.surcharge * 100),
      0
    );
    return paise / 100;
  }

  get failuresHeld(): number {
    const paise = this.failures.reduce(
      (sum, row) => sum + Math.round(row.amount * 100) + Math.round(row.surcharge * 100),
      0
    );
    return paise / 100;
  }

  /**
   * `/recharges/failures` is no longer homogeneously `FAILED` (design-vendor-gateway.md
   * §5.1/§6.2) — a `PENDING` row joins it once it has sat unresolved past the 60-minute
   * cutoff. The two kinds render as two panels: a genuine failure keeps its existing
   * retry/refund flow on its own screen; a stuck `PENDING` row is picked up right here,
   * the same "Check now" + override panel the counter's waiting state uses past the
   * same cutoff.
   */
  get trueFailures(): RechargeWorkItemResponse[] {
    return this.failures.filter((row) => row.status === 'FAILED');
  }

  get stuckPending(): RechargeWorkItemResponse[] {
    return this.failures.filter((row) => row.status === 'PENDING');
  }

  select(row: RechargeWorkItemResponse): void {
    this.selected = row;
    this.vendorRef = '';
    this.routeOverride = '';
    this.answerError = '';
    this.answerNeedsRoute = false;
  }

  routeNameOf(code: string): string {
    return this.config?.routes.find((route) => route.code === code)?.name ?? code;
  }

  get otherRoutes(): RouteConfig[] {
    if (!this.selected || !this.config) {
      return [];
    }
    return this.config.routes.filter((route) => route.code !== this.selected!.routeCode);
  }

  // The same two buttons as the counter, and the same keys.
  @HostListener('document:keydown', ['$event'])
  onKeydown(event: KeyboardEvent): void {
    if (event.altKey || event.ctrlKey || event.metaKey || !this.selected) {
      return;
    }
    if (event.key === 'F8') {
      event.preventDefault();
      this.markDone();
    } else if (event.key === 'F9') {
      event.preventDefault();
      this.markFailed();
    }
  }

  markDone(): void {
    const row = this.selected;
    if (!row || this.answering) {
      return;
    }
    this.answering = true;
    this.answerError = '';
    this.answerNeedsRoute = false;
    // Keys are left out rather than set to undefined, so the body carries only what was
    // actually answered — the route override is the §14.6 moment and nothing else.
    const request: MarkCompleteRequest = {};
    if (this.vendorRef.trim()) {
      request.vendorRef = this.vendorRef.trim();
    }
    if (this.routeOverride) {
      request.routeCode = this.routeOverride;
    }
    this.api
      .complete(row.rechargeId, request)
      .subscribe({
        next: () => this.afterAnswer(),
        error: (error) => {
          this.answering = false;
          this.answerError = errorSentence(error);
          this.answerNeedsRoute = isRouteFixable(error);
        }
      });
  }

  markFailed(): void {
    const row = this.selected;
    if (!row || this.answering) {
      return;
    }
    this.answering = true;
    this.answerError = '';
    this.api.fail(row.rechargeId, {}).subscribe({
      next: () => this.afterAnswer(),
      error: (error) => {
        this.answering = false;
        this.answerError = errorSentence(error);
      }
    });
  }

  private afterAnswer(): void {
    this.answering = false;
    this.selected = null;
    // Re-read rather than splice: a failure answered here moves between the two trays,
    // and the server is the only thing that knows which one it landed in.
    this.load();
  }

  /** Static here, unlike the counter's — by the time a row reaches this tray it is
   *  always past the 60-minute cutoff, so there is no running countdown to show. */
  get lastCheckedLabel(): string {
    const checkedAt = this.selected?.statusCheckedAt;
    return checkedAt ? formatElapsed(Date.now() - new Date(checkedAt).getTime()) : '';
  }

  /** The stuck-`PENDING` row's own ask-again button (design-vendor-gateway.md §5.1). */
  checkNow(): void {
    const row = this.selected;
    if (!row || this.checkingStatus) {
      return;
    }
    this.checkingStatus = true;
    this.answerError = '';
    this.subscriptions.add(
      this.api.checkStatus(row.rechargeId).subscribe({
        next: () => {
          this.checkingStatus = false;
          this.load();
        },
        error: (error) => {
          this.checkingStatus = false;
          this.answerError = errorSentence(error);
        }
      })
    );
  }

  trackById(_index: number, row: RechargeWorkItemResponse): number {
    return row.rechargeId;
  }
}

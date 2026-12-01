import { Component, OnDestroy, OnInit } from '@angular/core';
import { Subject, Subscription, catchError, debounceTime, of, switchMap } from 'rxjs';
import { OperatorConfig, RetireTvConnectionRequest, TvConnectionResponse } from '../model/recharge.models';
import { RechargeApiService } from '../services/recharge-api.service';
import { errorSentence } from '../services/recharge-error';

type StatusFilter = 'ACTIVE' | 'ALL' | 'RETIRED';

/**
 * How many rows to ask for. There is no pagination on `/recharge/tv-connections` and no
 * count endpoint (`TvConnectionResponse.java`'s own class comment) — the server caps
 * `limit` at 100, so a search this narrow should rarely hit it, and the footer says so
 * rather than claiming a total it cannot know.
 */
const SEARCH_LIMIT = 100;

/**
 * Artboard `ConnectionsManage.dc.html` (3d) — search, retire or replace a box. Its own
 * screen, own nav item, never part of a sale (next-session-tv-connections-screens.md §3).
 *
 * ⚠ NO ADD, NO EDIT HERE — both belong to the counter (§20.11): add on a search that
 * finds nothing (3b), edit on a picked connection's card (3c-1/3c-2). The only action
 * this screen offers is retire.
 *
 * ⚠ `includeRetired` ON `/recharge/tv-connections` IS A PLAIN BOOLEAN — active-only, or
 * active-and-retired together — not the three-way filter this screen's own artboard
 * offers. `RETIRED` asks the server for the combined set with `includeRetired=true` and
 * narrows it client-side, because the server has no parameter for "retired only".
 *
 * ⚠ THE SERVER REQUIRES `query` TO BE AT LEAST 2 CHARACTERS (same rule the counter's own
 * search already follows) — there is no "browse all 458" view here, matching the
 * artboard, which shows no empty-query state of its own.
 */
@Component({
  selector: 'app-connections',
  templateUrl: './connections.component.html',
  styleUrl: './connections.component.scss'
})
export class ConnectionsComponent implements OnInit, OnDestroy {
  query = '';
  status: StatusFilter = 'ACTIVE';
  rows: TvConnectionResponse[] = [];
  searching = false;
  searchError = '';
  /** Set once a search has actually returned, so "type to search" is not shown as a
   *  no-results state before anyone has typed anything. */
  searched = false;

  /** The one row mid-retire, expanded in place — never a modal, same reasoning as the
   *  rest of this screen's own artboard. */
  retiringNumber: string | null = null;
  retireReason = '';
  retiring = false;
  retireError = '';

  /** For `operatorNameOf` — the artboard's own rows show "Dish TV", never "DISHTV". */
  private operators: OperatorConfig[] = [];

  private readonly searchProbe = new Subject<{ query: string; includeRetired: boolean }>();
  private readonly subscriptions = new Subscription();

  constructor(private api: RechargeApiService) {}

  ngOnInit(): void {
    this.subscriptions.add(
      this.api.config().subscribe({
        next: (config) => (this.operators = config.operators),
        error: () => undefined
      })
    );

    this.subscriptions.add(
      this.searchProbe
        .pipe(
          debounceTime(250),
          switchMap(({ query, includeRetired }) => {
            if (query.trim().length < 2) {
              this.searching = false;
              this.searched = false;
              return of(null);
            }
            this.searching = true;
            this.searchError = '';
            return this.api.tvConnections(query.trim(), SEARCH_LIMIT, includeRetired).pipe(
              catchError((error) => {
                this.searchError = errorSentence(error);
                return of(null);
              })
            );
          })
        )
        .subscribe((found) => {
          this.searching = false;
          if (found === null) {
            if (!this.searchError) {
              this.rows = [];
              this.searched = false;
            }
            return;
          }
          this.searched = true;
          this.rows = found;
          this.closeRetirePanel();
        })
    );
  }

  ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
  }

  onQuery(value: string): void {
    this.query = value;
    this.pushSearch();
  }

  chooseStatus(status: StatusFilter): void {
    if (this.status === status) {
      return;
    }
    this.status = status;
    if (this.query.trim().length >= 2) {
      this.pushSearch();
    }
  }

  private pushSearch(): void {
    this.searchProbe.next({ query: this.query, includeRetired: this.status !== 'ACTIVE' });
  }

  get queryTooShort(): boolean {
    const length = this.query.trim().length;
    return length > 0 && length < 2;
  }

  /**
   * What the status filter actually shows, client-side — see the class comment on why
   * `RETIRED` narrows the combined set rather than asking the server for it directly.
   *
   * ⚠ `ACTIVE` filters too, not just `RETIRED`. Retiring a row updates `rows` in place
   * rather than re-searching (`confirmRetire`), so without this an `ACTIVE` view would
   * keep showing the row it just promised would stop appearing, struck through, until
   * the next search ran.
   */
  get visibleRows(): TvConnectionResponse[] {
    if (this.status === 'RETIRED') {
      return this.rows.filter((row) => !row.active);
    }
    if (this.status === 'ACTIVE') {
      return this.rows.filter((row) => row.active);
    }
    return this.rows;
  }

  get atSearchLimit(): boolean {
    return this.rows.length >= SEARCH_LIMIT;
  }

  // -- retiring -------------------------------------------------------------

  isRetiring(row: TvConnectionResponse): boolean {
    return this.retiringNumber === row.connectionNumber;
  }

  startRetire(row: TvConnectionResponse): void {
    this.retiringNumber = row.connectionNumber;
    this.retireReason = '';
    this.retireError = '';
  }

  closeRetirePanel(): void {
    this.retiringNumber = null;
    this.retireReason = '';
    this.retireError = '';
    this.retiring = false;
  }

  confirmRetire(row: TvConnectionResponse): void {
    if (this.retiring) {
      return;
    }
    this.retiring = true;
    this.retireError = '';
    const request: RetireTvConnectionRequest = { reason: this.retireReason.trim() || undefined };
    this.subscriptions.add(
      this.api.retireTvConnection(row.connectionNumber, request).subscribe({
        next: (updated) => {
          this.retiring = false;
          this.retiringNumber = null;
          const index = this.rows.findIndex((r) => r.connectionNumber === updated.connectionNumber);
          if (index >= 0) {
            this.rows[index] = updated;
          }
        },
        error: (error) => {
          this.retiring = false;
          this.retireError = errorSentence(error);
        }
      })
    );
  }

  trackByConnection(_index: number, row: TvConnectionResponse): string {
    return row.connectionNumber;
  }

  /** An operator's human name — "Dish TV", never the lookup code "DISHTV" (artboard's own
   *  sample rows), same rule the counter's `operatorNameOf` follows. */
  operatorNameOf(code: string): string {
    return this.operators.find((operator) => operator.code === code)?.name ?? code;
  }
}

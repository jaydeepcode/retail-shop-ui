import { HttpErrorResponse } from '@angular/common/http';
import {
  CreateCustomerRequestResult,
  CreditSettlementResponse,
  ErrorCode,
  ErrorResponse,
  ResidualMode,
  TvConnectionResponse
} from '../model/recharge.models';

/**
 * Reading `/recharge`'s one error shape (`response/ErrorResponse.java`).
 *
 * ⚠ Switch on `code`, never on `message`. `exception/ErrorCode.java` is blunt about
 * why: "a keyboard-driven counter has to decide WHERE TO PUT THE CURSOR when a settle
 * is refused, and it cannot do that from prose." `message` may be reworded freely.
 */

/** The body of a `/recharge` failure, or `null` when the response was not one of ours. */
export function errorBody(error: unknown): ErrorResponse | null {
  if (!(error instanceof HttpErrorResponse)) {
    return null;
  }
  const body = error.error as ErrorResponse | null;
  return body && typeof body === 'object' && typeof body.code === 'string' ? body : null;
}

export function errorCode(error: unknown): ErrorCode | null {
  return errorBody(error)?.code ?? null;
}

/**
 * ⚠ A 403 on `/recharge/**` may mean the session expired, not "permanently forbidden".
 *
 * `design-api.md` §3.2 specifies 401 for a missing or expired token, but `SecurityConfig`
 * registers no `AuthenticationEntryPoint`, so the app returns 403 for both "not logged
 * in" and "wrong role" — recorded in `RechargeSecurityTest.anonymousIsRefused`. Changing
 * the backend was declined on purpose: it would move the response of every endpoint the
 * water mobile app calls. It is open item 4 of next-session-s3-screens.md.
 *
 * `AuthInterceptor.ts:33` already does the right thing with it — a 403 triggers a token
 * refresh and one retry, and only a failed refresh logs out. So a 403 that reaches a
 * screen has already survived that, and the screen says so rather than claiming a
 * permission problem it cannot distinguish.
 */
export function isPossiblyExpiredSession(error: unknown): boolean {
  return error instanceof HttpErrorResponse && error.status === 403 && errorBody(error) === null;
}

/**
 * The existing customer a duplicate-mobile 409 names, or `null` when this is not one.
 *
 * ⚠ `POST /recharge/customers` answers 409 with a `CreateCustomerRequestResult` — the
 * customer who already holds that mobile — rather than with the usual `ErrorResponse`.
 * It is the one response on this surface that breaks the single error shape, and it does
 * so deliberately: the server has already found the person, so the counter can offer them
 * instead of making the staff search again.
 */
export function asExistingCustomer(error: unknown): CreateCustomerRequestResult | null {
  if (!(error instanceof HttpErrorResponse) || error.status !== 409) {
    return null;
  }
  const body = error.error as CreateCustomerRequestResult | null;
  return body && typeof body === 'object' && typeof body.existingCustomerId === 'number'
    ? body
    : null;
}

/**
 * The existing connection a duplicate-box-number 409 names, or `null` when this is not one.
 *
 * ⚠ `POST /recharge/tv-connections` answers 409 with the EXISTING `TvConnectionResponse`
 * rather than the usual `ErrorResponse` — the same pattern `asExistingCustomer` reads for
 * a duplicate mobile — so artboard 3b's "Save & continue" can treat someone else's
 * just-added box as a found match instead of a bare conflict.
 */
export function asExistingTvConnection(error: unknown): TvConnectionResponse | null {
  if (!(error instanceof HttpErrorResponse) || error.status !== 409) {
    return null;
  }
  const body = error.error as TvConnectionResponse | null;
  return body && typeof body === 'object' && typeof body.connectionNumber === 'string'
    ? body
    : null;
}

/**
 * The settlement a 409 names, or `null` when this is not one.
 *
 * ⚠ `RechargeController.settleCreditTab` answers a replay with 409 carrying the same
 * `CreditSettlementResponse` a fresh `201` would — "somebody pressed the button twice
 * and should be told", the same shape `accounts-api.service.ts`'s `asReplayedVoucher`
 * reads for the other write-twice surfaces. Not an error: the confirmation is built
 * from this body exactly as it would be from a 201.
 */
export function asReplayedCreditSettlement(error: unknown): CreditSettlementResponse | null {
  if (!(error instanceof HttpErrorResponse) || error.status !== 409) {
    return null;
  }
  const body = error.error as CreditSettlementResponse | null;
  return body && typeof body === 'object' && typeof body.amountReceived === 'number'
    ? body
    : null;
}

/**
 * The sentence to show the operator.
 *
 * Only the codes a counter has to handle by name get their own wording; everything else
 * falls back to the server's `message`, which is written for humans and is better than
 * anything a client could invent from a code it does not know.
 */
export function errorSentence(error: unknown): string {
  if (isPossiblyExpiredSession(error)) {
    return 'Your session may have expired. Sign in again and retry — nothing was taken.';
  }

  const body = errorBody(error);
  if (!body) {
    return error instanceof HttpErrorResponse && error.status === 0
      ? 'The server could not be reached. Nothing was taken — check the connection and retry.'
      : 'Something went wrong. Nothing was taken.';
  }

  const details = body.details ?? {};
  switch (body.code) {
    case 'LINES_DO_NOT_SUM':
      return `The payment lines add up to ${money(details['providedTotal'])}, but the basket `
        + `comes to ${money(details['expectedTotal'])}.`;

    case 'CREDIT_REQUIRES_CUSTOMER':
      return 'A credit line needs a named customer.';

    case 'TOO_MANY_CREDIT_LINES':
      return 'Only one credit line is allowed on a payment.';

    case 'INVALID_TENDER':
      return `Cash taken (${money(details['amountTendered'])}) is less than the cash line `
        + `(${money(details['cashLineAmount'])}).`;

    case 'ILLEGAL_STATUS_TRANSITION':
      return `This recharge is already ${statusWord(details['fromStatus'])} — `
        + `it cannot be marked ${statusWord(details['toStatus'])}. Refresh and look again.`;

    case 'NO_COMMISSION_RATE':
      // The exact sentence next-session-s3-screens.md asks for.
      return `${details['operatorCode'] ?? 'This operator'} has no commission rate on file`
        + ' — add one to complete.';

    case 'UPI_REQUIRES_REFERENCE':
      // The whole point of a UPI refund is a trace back to the actual transfer, and the
      // gap is found at reconciliation time when it can no longer be reconstructed. So
      // the sentence names the field rather than the rule.
      return 'A UPI refund needs the UPI transaction reference in the note.';

    case 'DUPLICATE_RETRY':
      // ⚠ Not an error to retry. V29's unique key means the request LOST A RACE, so the
      // retry it would repeat has already happened.
      return 'Someone has already retried this recharge. Refresh and look again.';

    case 'CUSTOMER_NOT_FOUND':
      return 'That customer no longer exists. Search for them again.';

    case 'ACCOUNT_NOT_FOUND':
      return 'That account is not on the chart of accounts. Go back to the balance sheet and open it again.';

    case 'FAILURE_ALREADY_RESOLVED':
      return 'Someone has already sorted this failure out. Refresh and look again.';

    case 'CONCURRENT_MODIFICATION':
      return 'Someone else changed this at the same moment. Refresh and retry.';

    // ⚠ `UNSETTLED_DIFFERENCE` and `REFUND_MODE_NOT_AVAILABLE` fall through here ON
    // PURPOSE, having been considered and left alone. Both carry a message the client
    // cannot improve on: the first reaches a screen from either direction and needs
    // opposite instructions for each, and the second already names the sale's own reason
    // ("no cash was collected on payment P-12, so there is none to hand back"). The refund
    // panel narrows its choices from `details.available` instead of restating them.
    default:
      return body.message;
  }
}

/**
 * The field a `fieldErrors` entry points at, as the counter's own path.
 *
 * `fieldErrors` carries index paths like `recharges[1].amount`, which is what lets the
 * screen put the cursor on the right line rather than on the first one.
 */
export function fieldErrorsByPath(error: unknown): Map<string, string> {
  const byPath = new Map<string, string>();
  for (const entry of errorBody(error)?.fieldErrors ?? []) {
    if (!byPath.has(entry.field)) {
      byPath.set(entry.field, entry.message);
    }
  }
  return byPath;
}

/**
 * Whether the failure this screen is showing has already been dealt with by someone else.
 *
 * ⚠ The three codes mean one thing to a staff member: the work is done, so the answer is
 * to re-read rather than to try again. `DUPLICATE_RETRY` is the race that V29's unique key
 * decides in the database, `FAILURE_ALREADY_RESOLVED` is the same answer arriving from the
 * status, and `ILLEGAL_STATUS_TRANSITION` is how a refund of an already-retried recharge
 * comes back.
 */
export function isAlreadyResolved(error: unknown): boolean {
  const code = errorCode(error);
  return code === 'DUPLICATE_RETRY'
    || code === 'FAILURE_ALREADY_RESOLVED'
    || code === 'ILLEGAL_STATUS_TRANSITION';
}

/**
 * The refund modes a 422 says ARE available, or `null` when this is not that refusal.
 *
 * ⚠ The server lists them because "a counter that is told only 'no' has to guess, and the
 * answer is already known here" (`RefundModeNotAvailableException.java:20-21`). The screen
 * narrows its choices to this list; it never invents one.
 */
export function availableRefundModes(error: unknown): ResidualMode[] | null {
  const body = errorBody(error);
  if (body?.code !== 'REFUND_MODE_NOT_AVAILABLE') {
    return null;
  }
  // ⚠ An EMPTY list is treated as no answer, not as "no modes". The caller replaces its
  // derived list with whatever comes back, and `[]` is truthy — so an empty `available`
  // rendered a refund panel with zero buttons under "How is it going back?", permanently
  // unsendable and with nothing on screen saying why.
  const available = body.details?.['available'];
  return Array.isArray(available) && available.length ? (available as ResidualMode[]) : null;
}

/**
 * Whether this failure is one the staff fix by choosing a different route.
 *
 * `FLOAT_ACCOUNT_NOT_DERIVABLE` is the only such code: completing on a route with no
 * wallet behind it. Its own message already names the operator, the route and the route
 * to use instead, so nothing is reworded — the screen just points at the control.
 */
export function isRouteFixable(error: unknown): boolean {
  return errorCode(error) === 'FLOAT_ACCOUNT_NOT_DERIVABLE';
}

/** The basket index a `fieldErrors` path names, or `null` when it names no line. */
export function firstBadRechargeIndex(error: unknown): number | null {
  for (const field of fieldErrorsByPath(error).keys()) {
    const match = /^recharges\[(\d+)\]/.exec(field);
    if (match) {
      return Number(match[1]);
    }
  }
  return null;
}

function money(value: unknown): string {
  return typeof value === 'number' ? `₹${value.toFixed(2)}` : '—';
}

function statusWord(value: unknown): string {
  switch (value) {
    case 'AWAITING_RECHARGE':
      return 'waiting';
    case 'COMPLETED':
      return 'done';
    case 'FAILED':
      return 'failed';
    case 'VOIDED':
      return 'voided';
    case 'RETRIED':
      return 'retried';
    case 'REFUNDED':
      return 'refunded';
    default:
      return String(value ?? 'in another state');
  }
}

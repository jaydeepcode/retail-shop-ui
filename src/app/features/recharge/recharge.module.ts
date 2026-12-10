import { NgModule } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterModule, Routes } from '@angular/router';
import { PaymentModule } from '../shared/payment/payment.module';
import { SectionChromeModule } from '../shared/section-chrome.module';
import { ConnectionsComponent } from './connections/connections.component';
import { CounterComponent } from './counter/counter.component';
import { FailureComponent } from './failure/failure.component';
import { FloatComponent } from './float/float.component';
import { HistoryComponent } from './history/history.component';
import { NumberGroupsPipe } from './number-groups.pipe';
import { RatesComponent } from './rates/rates.component';
import { RechargeShellComponent } from './recharge-shell/recharge-shell.component';
import { WorklistComponent } from './worklist/worklist.component';

/**
 * Artboards 1-8, 12 and 15. The counter is the section's entry, not a search screen: FRD
 * §8.7:316 keeps cash and UPI sales anonymous, so recharge does not copy water's
 * find-the-person-first.
 *
 * `float` is built (2026-12-07), consolidated out of `/accounts/transfers`' former top-up
 * panel — see `float.component.ts`. `rates` (§15.7's commission rate table) replaces its
 * placeholder as of this session — see `rates.component.ts`.
 */
const routes: Routes = [
  {
    path: '',
    component: RechargeShellComponent,
    children: [
      { path: '', redirectTo: 'counter', pathMatch: 'full' },
      { path: 'counter', component: CounterComponent },
      { path: 'worklist', component: WorklistComponent },
      {
        path: 'worklist/:failedId',
        component: FailureComponent,
        // Artboard 5 drops the float strip: a failed recharge consumes no float (§7.2:370).
        data: { floatStrip: false }
      },
      { path: 'history', component: HistoryComponent },
      {
        path: 'connections',
        component: ConnectionsComponent,
        // Artboard 3d carries no float strip — it is never part of a sale.
        data: { floatStrip: false }
      },
      {
        path: 'float',
        component: FloatComponent,
        // Never part of a sale, same reasoning as connections.
        data: { floatStrip: false }
      },
      {
        path: 'rates',
        component: RatesComponent,
        // Never part of a sale, same reasoning as connections and float.
        data: { floatStrip: false }
      }
    ]
  }
];

@NgModule({
  imports: [SectionChromeModule, PaymentModule, FormsModule, RouterModule.forChild(routes)],
  declarations: [
    RechargeShellComponent,
    CounterComponent,
    WorklistComponent,
    FailureComponent,
    FloatComponent,
    HistoryComponent,
    ConnectionsComponent,
    RatesComponent,
    NumberGroupsPipe
  ]
})
export class RechargeModule {}

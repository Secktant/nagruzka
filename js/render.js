// Диспетчер перерисовки. Живёт отдельным модулем, чтобы вьюхи могли звать render()
// после мутаций без цикла с точкой входа (цикл render.js↔views безопасен: все
// перекрёстные обращения — вызовы функций в рантайме, не при eval модуля).

import { S, recalc } from './store.js';
import { $, $$ } from './dom.js';
import { renderDebts } from './views/debts.js';
import { renderPeriods } from './views/periods.js';
import { renderMoney } from './views/money.js';
import { renderHistory } from './views/history.js';
import { renderSettings } from './views/settings.js';
import { renderTracker } from './views/tracker.js';
import { renderChart } from './views/chart.js';

export function render() {
  recalc();
  $('#month-nav').style.visibility = S.view.tab === 'periods' ? 'visible' : 'hidden';
  const switcher = $('.period-view-switch');
  if (switcher) {
    switcher.hidden = !['periods', 'chart'].includes(S.view.tab);
    switcher.querySelectorAll('button').forEach(button => {
      button.setAttribute('aria-pressed', String(button.dataset.tab === S.view.tab));
    });
  }
  $$('.tab').forEach(t => {
    const active = t.dataset.tab === S.view.tab;
    t.classList.toggle('active', active);
    t.toggleAttribute('data-chart-parent', t.dataset.tab === 'periods' && S.view.tab === 'chart');
  });
  $$('.view').forEach(v => v.hidden = v.id !== `view-${S.view.tab}`);
  if (S.view.tab === 'periods') renderPeriods();
  if (S.view.tab === 'chart') renderChart();
  if (S.view.tab === 'debts') renderDebts();
  if (S.view.tab === 'tracker') renderTracker();
  if (S.view.tab === 'money') renderMoney();
  if (S.view.tab === 'history') renderHistory();
  if (S.view.tab === 'settings') renderSettings();
}

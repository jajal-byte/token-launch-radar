/* Static radar UI: state is derived from controls and the URL; all facts arrive in RADAR. */
(function () {
  'use strict';
  const data = window.RADAR;
  if (!data) return;
  const state = { query: '', category: 'all', chain: 'all', watchOnly: false, sort: 'implied', detail: null };
  const categoryNames = [...new Set(data.rows.map((row) => row.category || 'Uncategorised'))].sort();
  const chainNames = [...new Set(data.rows.flatMap((row) => row.chains || []))].sort();

  function escapeHTML(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (character) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[character]);
  }
  function money(value) {
    if (value == null || !Number.isFinite(value)) return '—';
    const sign = value < 0 ? '−' : '';
    const amount = Math.abs(value);
    if (amount >= 1e9) return `${sign}$${(amount / 1e9).toFixed(2)}B`;
    if (amount >= 1e8) return `${sign}$${Math.round(amount / 1e6)}M`;
    if (amount >= 1e6) return `${sign}$${(amount / 1e6).toFixed(1)}M`;
    if (amount >= 1e3) return `${sign}$${Math.round(amount / 1e3)}K`;
    return `${sign}$${Math.round(amount)}`;
  }
  function hourlyRate(value) {
    return `${value < 0 ? '−' : ''}$${Math.abs(value).toFixed(2)}`;
  }
  function percent(value) {
    return value == null ? '—' : `${value > 0 ? '+' : ''}${value.toFixed(1)}%`;
  }
  function oddsPercent(value) { return `${(value * 100).toFixed(1)}%`; }
  function ageLabel(days) {
    return days == null ? 'Unknown' : days >= 365 ? `${(days / 365).toFixed(1)}y` : `${days}d`;
  }
  function chainLabel(chains) {
    const list = chains || [];
    if (!list.length) return 'Chain not listed';
    return list.length > 3 ? `${list.slice(0, 3).join(', ')} +${list.length - 3} more` : list.join(', ');
  }
  function categoryFor(row) {
    return data.categories.find((category) => category.name === (row.category || 'Uncategorised'));
  }
  function typicalMiss() {
    return `×${(10 ** data.validation.median_abs_log10_error).toFixed(1)}`;
  }

  /** Compose explanatory text from the same constants the model serialized into data.js. */
  function methodologyMarkup() {
    const odds = data.model.odds;
    const validation = data.validation;
    return `<details class="method"><summary>Value blend × launch odds · farm EV per hour is a separate costed estimate</summary>
      <div class="method-copy">
        <p><b>Value model:</b> the ${data.stats.peers} peers have positive TVL and market cap. Category log multiples shrink toward global values with w=n/(n+4); an OLS log market-cap/TVL size curve supplies the second estimate. Their geometric blend is adjusted for 7-day growth and age. The range spans the category interquartile multiple width in log space around the implied value.</p>
        <p><b>Launch odds:</b> logit = intercept ${odds.intercept.toFixed(3)} + ${odds.age_coefficient}×log1p(age years) + ${odds.size_coefficient}×(log10(TVL)−8) + ${odds.growth_coefficient}×tanh(clamp(7d,−40,40)/15) + ${odds.category_coefficient}×(category rate−global rate). Category token rates shrink with w=n/(n+8). Coefficients are stated judgement; a ${odds.target_mean * 100}% mean 12-month board rate is calibrated with ${odds.calibration_iterations} bisection steps. Odds are a ranking aid, not a forecast.</p>
        <p><b>Validation:</b> leave-one-out peer check: n=${validation.loo_n}, typical miss ×${typicalMiss()}, within 2× ${(validation.within_2x_share * 100).toFixed(1)}%, and range coverage ${(validation.range_coverage * 100).toFixed(1)}%. Odds proxy AUC ${(validation.odds_proxy_auc).toFixed(3)} compares already-tokened with pre-token protocols; it is a proxy sanity check, not forecast accuracy.</p>
        <p><b>Farm economics:</b> assumed share ${data.model.farm_share} of launch value, weighted by launch odds; hours use 1.7 setup hours plus 20 minutes per plan week. Capital at risk is excluded, gas is approximate, and negative estimated returns are retained.</p>
        <p><b>Token status:</b> a record shows no token only when both gecko_id and symbol are null. The snapshot does not establish future launch timing.</p>
      </div></details>`;
  }

  function detailMarkup(row) {
    const category = categoryFor(row);
    return `<aside class="detail" aria-label="Protocol details">
      <button id="close-detail" type="button">Close</button>
      <div class="eyebrow">PROTOCOL DETAIL · RANK ${row.rank}</div><h2>${escapeHTML(row.name)}</h2>
      <div class="hero-value">${money(row.implied_value_usd)}</div>
      <div class="hero-subtitle">Implied value · range ${money(row.value_low_usd)}–${money(row.value_high_usd)}</div>
      <section><h3>Value decomposition</h3>
        <p><span>Category-multiple estimate</span><b>${money(row.e1_usd)}</b></p>
        <p><span>Size-curve estimate</span><b>${money(row.e2_usd)}</b></p>
        <p><span>Geometric base blend</span><b>${money(row.base_value_usd)}</b></p>
        <p><span>Growth factor</span><b>${row.growth_factor}</b></p><p><span>Age factor</span><b>${row.age_factor}</b></p>
      </section>
      <section><h3>Launch odds</h3>
        <p class="odds-large">${oddsPercent(row.launch_odds)} <span>12-month calibrated board odds</span></p>
        <p><span>Expected value (implied × odds)</span><b>${money(row.expected_value_usd)}</b></p>
        <div class="contributions">${[['Age', row.odds_parts.age], ['Size', row.odds_parts.size], ['7d growth', row.odds_parts.growth], ['Category', row.odds_parts.category]].map(([label, value]) => {
          const width = Math.min(100, Math.abs(value) / 1.6 * 100);
          return `<div class="contribution ${value < 0 ? 'negative' : 'positive'}"><span>${label}</span><b>${value.toFixed(3)}</b><i style="width:${width}%"></i></div>`;
        }).join('')}</div>
      </section>
      <section><h3>Farm economics</h3>
        <p class="farm-headline ${row.farm_usd_per_hour < 0 ? 'neg' : 'pos'}">${hourlyRate(row.farm_usd_per_hour)} / hour</p>
        <p><span>Estimated farm EV</span><b class="${row.farm_ev_usd < 0 ? 'neg' : ''}">${money(row.farm_ev_usd)}</b></p>
        <p><span>Plan time</span><b>${row.farm_hours.toFixed(2)} hours</b></p><p><span>Approximate gas</span><b>${money(row.farm_gas_usd)}</b></p>
        <p class="assumption">Assumes a ${data.model.farm_share} share of launch value, weighted by launch odds. Capital at risk is excluded; gas and hours are estimates.</p>
      </section>
      <section><h3>Costed farm plan</h3><ol>${row.farm_steps.map((step) => `<li>${escapeHTML(step)}</li>`).join('')}</ol></section>
      <section><h3>Protocol facts</h3>
        <p><span>TVL</span><b>${money(row.tvl_usd)}</b></p><p><span>7d change</span><b class="${row.change_7d < 0 ? 'neg' : 'pos'}">${percent(row.change_7d)}</b></p>
        <p><span>Age</span><b>${ageLabel(row.age_days)}</b></p><p><span>Multiple</span><b>${row.multiple_used}×</b></p>
        <p><span>Chains</span><b>${escapeHTML(chainLabel(row.chains))}</b></p>
        <p><span>Category peers</span><b>${category ? category.peers : 0} · ${category ? category.median_multiple : '—'}× median</b></p>
      </section></aside>`;
  }

  function filteredRows() {
    const values = data.rows.filter((row) => {
      const haystack = `${row.name} ${row.slug} ${row.category || ''}`.toLowerCase();
      return (!state.query || haystack.includes(state.query.toLowerCase()))
        && (state.category === 'all' || (row.category || 'Uncategorised') === state.category)
        && (state.chain === 'all' || row.chains.includes(state.chain))
        && (!state.watchOnly || row.watchlist);
    });
    const sortField = {
      implied: 'implied_value_usd', tvl: 'tvl_usd', growth: 'change_7d', age: 'age_days',
      multiple: 'multiple_used', expected: 'expected_value_usd', odds: 'launch_odds', farm: 'farm_usd_per_hour',
    }[state.sort];
    return values.sort((a, b) => (b[sortField] ?? -Infinity) - (a[sortField] ?? -Infinity) || a.rank - b.rank);
  }

  function options(items, selected, allLabel) {
    return `<option value="all">${allLabel}</option>${items.map((item) =>
      `<option value="${escapeHTML(item)}" ${selected === item ? 'selected' : ''}>${escapeHTML(item)}</option>`).join('')}`;
  }
  function tableRow(row, maximum) {
    const bar = Math.max(4, 100 * Math.log1p(row.implied_value_usd) / Math.log1p(maximum));
    return `<tr data-slug="${escapeHTML(row.slug)}">
      <td class="num rank">${row.rank}</td>
      <td><div class="name">${escapeHTML(row.name)}${row.watchlist ? '<span class="watch">WATCH</span>' : ''}</div>
        <small>${escapeHTML(row.category || 'Uncategorised')} · ${escapeHTML(chainLabel(row.chains))}</small></td>
      <td class="num implied">${money(row.implied_value_usd)}<div class="range-caption">${money(row.value_low_usd)}–${money(row.value_high_usd)}</div><div class="range"><i style="width:${bar}%"></i></div></td>
      <td class="num odds-cell">${oddsPercent(row.launch_odds)}<div class="odds-meter"><i style="width:${row.launch_odds * 100}%"></i></div></td>
      <td class="num">${money(row.expected_value_usd)}</td><td class="num">${money(row.tvl_usd)}</td>
      <td class="num ${row.change_7d < 0 ? 'neg' : 'pos'}">${percent(row.change_7d)}</td>
      <td class="num ${row.farm_usd_per_hour < 0 ? 'neg' : 'pos'}">${hourlyRate(row.farm_usd_per_hour)}</td>
    </tr>`;
  }
  function liveRowsMarkup() {
    return data.live.map((peer) => `<div class="liveitem"><div class="live-name">${escapeHTML(peer.name)}</div>
      <small>${escapeHTML(peer.category || 'Uncategorised')}</small>
      <div class="live-metrics"><span>MCAP ${money(peer.mcap)}</span><b>${peer.multiple}×</b></div></div>`).join('');
  }

  /** Render from state, then rebind the small set of controls and restore search caret. */
  function render() {
    const hadSearchFocus = document.activeElement && document.activeElement.id === 'search';
    const caret = hadSearchFocus ? document.activeElement.selectionStart : null;
    const rows = filteredRows();
    const maxValue = Math.max(1, ...data.rows.map((row) => row.implied_value_usd));
    document.body.innerHTML = `<main>
      <header class="top"><div><div class="eyebrow">SEALED DEFILLAMA SNAPSHOT</div><h1>Token Launch Radar</h1>
        <div class="muted">Sealed DefiLlama snapshot · as of ${escapeHTML(data.as_of)} · floor ${money(data.floor_usd)}</div></div>
        <div class="eyebrow">OFFLINE MODEL · PRE-TOKEN SCAN</div></header>
      <div class="chips">
        <span class="chip">Protocols scanned <b>${data.stats.protocols}</b></span><span class="chip">Pre-token <b>${data.stats.pre_token}</b></span>
        <span class="chip">Watchlist covered <b>${data.stats.watchlist}/${data.stats.watchlist}</b></span><span class="chip">Board rows <b>${data.stats.board_rows}</b></span>
        <span class="chip">Peers <b>${data.stats.peers}</b></span><span class="chip">Global median <b>${data.stats.global_median_multiple}×</b></span>
        <span class="chip">LOO typical miss <b>${typicalMiss()}</b></span>
      </div>
      ${methodologyMarkup()}
      <div class="controls">
        <input id="search" type="search" aria-label="Search" placeholder="Search protocol or category" value="${escapeHTML(state.query)}">
        <select id="category" aria-label="Category">${options(categoryNames, state.category, 'All categories')}</select>
        <select id="chain" aria-label="Chain">${options(chainNames, state.chain, 'All chains')}</select>
        <label class="watch-control"><input id="watch" type="checkbox" ${state.watchOnly ? 'checked' : ''}><span>Watchlist only</span></label>
        <select id="sort" aria-label="Sort">
          <option value="implied" ${state.sort === 'implied' ? 'selected' : ''}>Sort: implied value</option>
          <option value="expected" ${state.sort === 'expected' ? 'selected' : ''}>Sort: expected value</option>
          <option value="odds" ${state.sort === 'odds' ? 'selected' : ''}>Sort: launch odds</option>
          <option value="farm" ${state.sort === 'farm' ? 'selected' : ''}>Sort: farm $/hour</option>
          <option value="tvl" ${state.sort === 'tvl' ? 'selected' : ''}>Sort: TVL</option>
          <option value="growth" ${state.sort === 'growth' ? 'selected' : ''}>Sort: 7d growth</option>
          <option value="age" ${state.sort === 'age' ? 'selected' : ''}>Sort: age</option>
          <option value="multiple" ${state.sort === 'multiple' ? 'selected' : ''}>Sort: multiple</option>
        </select><span class="muted row-count">${rows.length} rows</span>
      </div>
      <div class="tablebox"><table><colgroup><col class="c-rank"><col class="c-name"><col class="c-implied"><col class="c-odds"><col class="c-expected"><col class="c-tvl"><col class="c-growth"><col class="c-farm"></colgroup>
        <thead><tr><th>Rank</th><th>Protocol</th><th>Implied value</th><th>Launch odds</th><th>Expected value</th><th>TVL</th><th>7d</th><th>Farm $/h</th></tr></thead>
        <tbody>${rows.map((row) => tableRow(row, maxValue)).join('')}</tbody></table></div>
      <section class="live"><h2>Already tokened <span class="muted">(peer set)</span></h2><div class="livegrid">${liveRowsMarkup()}</div></section>
      <footer>As of ${escapeHTML(data.as_of)}. Odds are calibrated ranking aids, not launch forecasts; farm economics use explicit assumptions and exclude capital at risk.</footer>
    </main>${state.detail ? detailMarkup(state.detail) : ''}`;
    bindEvents();
    if (hadSearchFocus) {
      const search = document.getElementById('search');
      search.focus();
      if (caret !== null) search.setSelectionRange(caret, caret);
    }
  }

  function bindEvents() {
    document.getElementById('search').addEventListener('input', (event) => { state.query = event.currentTarget.value; render(); });
    document.getElementById('category').addEventListener('change', (event) => { state.category = event.currentTarget.value; render(); });
    document.getElementById('chain').addEventListener('change', (event) => { state.chain = event.currentTarget.value; render(); });
    document.getElementById('watch').addEventListener('change', (event) => { state.watchOnly = event.currentTarget.checked; render(); });
    document.getElementById('sort').addEventListener('change', (event) => { state.sort = event.currentTarget.value; render(); });
    document.querySelectorAll('tbody tr').forEach((row) => row.addEventListener('click', () => {
      window.location.hash = `detail=${encodeURIComponent(row.dataset.slug)}`;
    }));
    const close = document.getElementById('close-detail');
    if (close) close.addEventListener('click', () => { window.location.hash = ''; state.detail = null; render(); });
  }

  /** Review links can open a row, category, watchlist, or sort order directly. */
  function applyHash() {
    const fragment = decodeURIComponent(window.location.hash.slice(1));
    state.detail = fragment.startsWith('detail=') ? data.rows.find((row) => row.slug === fragment.slice(7)) || null : null;
    if (fragment.startsWith('cat=')) state.category = fragment.slice(4);
    else if (fragment === 'watch=1') state.watchOnly = true;
    else if (fragment.startsWith('sort=')) {
      const key = fragment.slice(5);
      if (['implied', 'expected', 'odds', 'farm', 'tvl', 'growth', 'age', 'multiple'].includes(key)) state.sort = key;
    }
    render();
  }
  window.addEventListener('hashchange', applyHash);
  applyHash();
})();

/* Offline Token Launch Radar: all values and diagnostics are embedded in data.js. */
(function () {
  'use strict';
  const data = window.RADAR;
  if (!data) return;
  const state = { query: '', category: 'all', chain: 'all', watchOnly: false, sort: 'implied', capital: 5000, detail: null };
  const categories = [...new Set(data.rows.map((row) => row.category || 'Uncategorised'))].sort();
  const chains = [...new Set(data.rows.flatMap((row) => row.chains || []))].sort();
  const validation = data.validation;
  const model = data.model;

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (char) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[char]);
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
  function dollars2(value) { return `${value < 0 ? '−' : ''}$${Math.abs(value).toFixed(2)}`; }
  function pct(value, digits = 1) { return `${(value * 100).toFixed(digits)}%`; }
  function signedPct(value) { return value == null ? '—' : `${value > 0 ? '+' : ''}${value.toFixed(1)}%`; }
  function ageText(days) { return days == null ? 'Unknown age' : days >= 365 ? `${(days / 365).toFixed(1)} years` : `${days} days`; }
  function chainText(list) {
    if (!list || !list.length) return 'Chain not listed';
    return list.length > 3 ? `${list.slice(0, 3).join(', ')} +${list.length - 3} more` : list.join(', ');
  }
  function categoryRecord(row) { return data.categories.find((item) => item.name === (row.category || 'Uncategorised')); }
  function selectedEconomics(row) {
    const farm = model.farm;
    const poolShare = Math.min(farm.pool_share_cap, state.capital / Math.max(row.tvl_usd, farm.tvl_floor_usd));
    const gross = row.implied_value_usd * row.launch_odds * farm.airdrop_pool_fraction * poolShare;
    const net = gross - row.farm_gas_usd;
    return { poolShare, gross, net, perHour: net / row.farm_hours };
  }
  function sortField() {
    return { implied: 'implied_value_usd', expected: 'expected_value_usd', odds: 'launch_odds', tvl: 'tvl_usd', growth: 'change_7d', age: 'age_days', multiple: 'multiple_used' }[state.sort];
  }
  function visibleRows() {
    const result = data.rows.filter((row) => {
      const query = `${row.name} ${row.slug} ${row.category || ''}`.toLowerCase();
      return (!state.query || query.includes(state.query.toLowerCase()))
        && (state.category === 'all' || (row.category || 'Uncategorised') === state.category)
        && (state.chain === 'all' || row.chains.includes(state.chain))
        && (!state.watchOnly || row.watchlist);
    });
    if (state.sort === 'farm') return result.sort((a, b) => selectedEconomics(b).perHour - selectedEconomics(a).perHour || a.rank - b.rank);
    const key = sortField();
    return result.sort((a, b) => (b[key] ?? -Infinity) - (a[key] ?? -Infinity) || a.rank - b.rank);
  }
  function selectOptions(list, selected, allLabel) {
    return `<option value="all">${allLabel}</option>${list.map((value) => `<option value="${esc(value)}" ${selected === value ? 'selected' : ''}>${esc(value)}</option>`).join('')}`;
  }
  function leakageLine() {
    const leak = validation.leakage;
    return `Pre-token only ${leak.pre_token_auc.toFixed(3)} AUC / ${leak.pre_token_brier.toFixed(3)} Brier · with mcap>0 ${leak.with_mcap_positive_auc.toFixed(3)} · gecko ${leak.with_gecko_auc.toFixed(3)} · symbol ${leak.with_symbol_auc.toFixed(3)} AUC. Symbol is part of the label, so 1.000 is tautological; post-token fields are excluded.`;
  }
  function validationStrip() {
    const lift = validation.error_lift_share * 100;
    return `<section class="validation-strip" aria-label="Model checks">
      <article class="validation-card"><div class="card-kicker">RANGE CHECK</div><strong>80% ranges held ${pct(validation.range_coverage)}</strong><p>Leave-one-out on ${validation.loo_n} already-tokened peers.</p></article>
      <article class="validation-card"><div class="card-kicker">VS FLAT MULTIPLE</div><strong>${lift.toFixed(1)}% lower error</strong><p>Typical miss ×${validation.typical_miss_x.toFixed(1)} · within 2× ${pct(validation.within_2x_share)}.</p></article>
      <article class="validation-card"><div class="card-kicker">PLACEBO</div><strong>p = ${validation.placebo_p_value.toFixed(3)}</strong><p>Shuffled outcomes do worse (${validation.placebo_runs} deterministic shuffles).</p></article>
      <article class="validation-card odds-card"><div class="card-kicker">OUT-OF-FOLD ODDS</div><strong>AUC ${validation.odds_oof_auc.toFixed(3)} · Brier ${validation.odds_oof_brier.toFixed(3)}</strong><p>Pre-token features only · mean ${pct(validation.odds_oof_mean_prediction)} vs observed ${pct(validation.odds_oof_observed_rate)}.</p><div class="leakage-audit"><b>Leakage audit</b><br>${leakageLine()}</div></article>
    </section>`;
  }
  function ablationTable() {
    return `<table class="audit-table"><thead><tr><th>Value adjustment</th><th>Median miss (log10)</th><th>Within 2×</th></tr></thead><tbody>${['base_only', 'growth_only', 'age_only', 'both'].map((key) => {
      const item = validation.ablation[key];
      return `<tr><td>${key.replace('_', ' ')}</td><td>${item.median_abs_log10_error.toFixed(3)}</td><td>${pct(item.within_2x_share)}</td></tr>`;
    }).join('')}</tbody></table>`;
  }
  function methodDetails() {
    const adj = model.value_adjustment, conf = model.conformal, odds = model.odds, hazard = odds.hazard_anchor, farm = model.farm;
    const leak = validation.leakage;
    return `<details class="method"><summary>Validation &amp; Methodology</summary><div class="method-body">
      <section><h3>Implied value and adjustment</h3><p>Base value is the geometric mean of the shrunk category-multiple estimate and the log-space size-curve estimate. Adjustment uses log10(base) priors with intercept ${adj.intercept.toFixed(4)}, growth slope ${adj.growth_slope.toFixed(4)} (prior ${adj.growth_prior.toFixed(4)}), and age slope ${adj.age_slope.toFixed(4)} (prior ${adj.age_prior.toFixed(4)}); ridge λ=${adj.ridge_lambda}. Features: growth ${esc(adj.feature_definitions.growth)}; age ${esc(adj.feature_definitions.age)}. The adjustment factor is bounded ${adj.factor_bounds[0]}–${adj.factor_bounds[1]}.</p>
      <p>The base model is fitted on positive-market-cap peers and blends category multiples with an OLS size curve. The growth/age adjustment is fitted to peer log10(actual/base) with the stated prior-centered ridge penalty.</p></section>
      <section><h3>Ranges and peer validation</h3><p>${esc(conf.method)}. Target ${(conf.target_coverage * 100).toFixed(0)}%; normalized residual quantiles ${conf.q_low.toFixed(4)} / ${conf.q_high.toFixed(4)}; scale clamp ${conf.scale_clamp[0]}–${conf.scale_clamp[1]}; median width ×${conf.median_width_factor_board.toFixed(2)} across board rows. Observed leave-one-out range coverage ${pct(validation.range_coverage)}.</p>
      <p>Typical miss ×${validation.typical_miss_x.toFixed(2)} (median absolute log10 error ${validation.median_abs_log10_error.toFixed(3)}); median predicted/actual ${validation.median_ratio.toFixed(3)}; within 2× ${pct(validation.within_2x_share)}. A flat baseline predicts TVL × the training-peer global median market-cap/TVL multiple: median miss ${validation.naive_median_abs_log10_error.toFixed(3)}, within 2× ${pct(validation.naive_within_2x_share)}, median ratio ${validation.naive_median_ratio.toFixed(3)}. Error lift ${(validation.error_lift_share * 100).toFixed(1)}%; within-2× lift ${validation.within_2x_lift_pp.toFixed(1)} percentage points.</p>
      <p>Placebo: ${model.placebo.runs} deterministic shuffles of fixed LOO predictions against actual market caps (seed ${model.placebo.seed}); median shuffled error ${validation.placebo_median_abs_log10_error.toFixed(3)}, add-one lower-tail p=${validation.placebo_p_value.toFixed(3)}. Adjustment ablations use independently refitted coefficients per fold:</p>${ablationTable()}</section>
      <section><h3>Launch-odds model</h3><p>Penalized logistic model with λ=${odds.ridge_lambda}, standardized train-fold features, and ${esc(odds.fold_method)}. Features: ${odds.feature_names.map(esc).join(', ')}. Category and chain token rates shrink toward the global rate with k=${odds.category_rate_shrink_k} and k=${odds.chain_rate_shrink_k}. Production coefficients, means, and standard deviations are embedded in data.js for audit.</p>
      <p>Hazard anchor: ${esc(hazard.method)}. Snapshot age-cohort prevalence is smoothed with weighted PAVA, linearly interpolated as cumulative prevalence, then converted to a one-year hazard capped at 2%–45%. Board hazard mean ${pct(hazard.board_hazard_mean)} and median ${pct(hazard.board_hazard_median)}. Missing listed_at uses the board’s known-age median (${hazard.board_known_age_median_years.toFixed(2)} years). This is a cross-sectional cohort approximation, not observed launch timing.</p>
      <p>OOF AUC ${validation.odds_oof_auc.toFixed(3)}, Brier ${validation.odds_oof_brier.toFixed(3)}, calibration error ${pct(validation.odds_oof_calibration_error)}. Odds are a ranking aid and recorded-token proxy, not a launch forecast.</p>
      <p>Leakage audit: pre-token AUC/Brier ${leak.pre_token_auc.toFixed(3)}/${leak.pre_token_brier.toFixed(3)}; adding mcap-positive ${leak.with_mcap_positive_auc.toFixed(3)}/${leak.with_mcap_positive_brier.toFixed(3)}, gecko ${leak.with_gecko_auc.toFixed(3)}/${leak.with_gecko_brier.toFixed(3)}, symbol ${leak.with_symbol_auc.toFixed(3)}/${leak.with_symbol_brier.toFixed(3)}. Symbol defines part of the label, making its score tautological. Excluded production fields: ${odds.excluded_leaky_fields.join(', ')}.</p></section>
      <section><h3>Rank stability</h3><p>${model.bootstrap.runs} deterministic peer bootstrap resamples with replacement (seed ${model.bootstrap.seed}); rank intervals show the ${(model.bootstrap.rank_percentiles[0] * 100).toFixed(0)}th–${(model.bootstrap.rank_percentiles[1] * 100).toFixed(0)}th percentile and median. These intervals describe peer-resampling sensitivity.</p></section>
      <section><h3>Farm economics and assumptions</h3><p>Gross EV = implied value × launch odds × ${(farm.airdrop_pool_fraction * 100).toFixed(0)}% assumed airdrop pool × min(${farm.pool_share_cap} pool share cap, capital / max(TVL, ${money(farm.tvl_floor_usd)})). Selected wallet capital defaults to ${money(farm.reference_capital_usd)}. Hours: ${farm.hours_formula}; gas transactions: ${farm.gas_transactions_formula} at approximate chain-tier midpoint gas. Net EV subtracts gas; hourly value divides net by hours. Capital at risk is excluded, no token reward is assured, and farm EV is not investment advice.</p></section>
      <section><h3>Snapshot scope and limits</h3><p>A protocol records no token only when both gecko_id and symbol are null. Values and category histories come from this sealed snapshot. Market-cap dispersion is high, so conformal ranges can be wide; odds describe a cross-sectional proxy, not launch timing or an individualized probability.</p></section>
    </div></details>`;
  }
  function contributionList(row) {
    const terms = [
      ['Age profile', row.odds_parts.age_profile], ['TVL scale', row.odds_parts.tvl_scale],
      ['Recent growth', row.odds_parts.recent_growth], ['Category history', row.odds_parts.category_history],
      ['Chain ecosystem', row.odds_parts.chain_ecosystem], ['Chain reach', row.odds_parts.chain_reach],
      ['Size vs category peers', row.odds_parts.relative_size],
    ];
    const max = Math.max(0.1, ...terms.map((item) => Math.abs(item[1])));
    return terms.map(([label, value]) => `<div class="factor ${value >= 0 ? 'up' : 'down'}"><div><span>${label}</span><b>${value >= 0 ? 'Raises' : 'Lowers'} odds</b></div><i><em style="width:${Math.abs(value) / max * 100}%"></em></i></div>`).join('');
  }
  function detailMarkup(row) {
    const econ = selectedEconomics(row), category = categoryRecord(row);
    const rankPct = model.bootstrap.rank_percentiles.map((x) => `${Math.round(x * 100)}th`).join('–');
    return `<aside class="detail" aria-label="Protocol details"><button id="close-detail" type="button">Close</button>
      <div class="eyebrow">RANK ${row.rank} · BOOTSTRAP ${rankPct}: ${row.rank_low}–${row.rank_high}, MEDIAN ${row.rank_median}</div><h2>${esc(row.name)}</h2>
      <div class="hero-value">${money(row.implied_value_usd)}</div><div class="hero-subtitle">Implied value · 80% conformal range ${money(row.value_low_usd)}–${money(row.value_high_usd)}</div>
      <section><h3>Value build</h3><p><span>Category-multiple estimate</span><b>${money(row.e1_usd)}</b></p><p><span>Size-curve estimate</span><b>${money(row.e2_usd)}</b></p><p><span>Geometric base blend</span><b>${money(row.base_value_usd)}</b></p><p><span>Fitted adjustment</span><b>×${row.adjustment_factor.toFixed(4)}</b></p><p><span>Growth signal</span><b>${row.growth_factor.toFixed(4)}</b></p><p><span>Age signal</span><b>${row.age_factor.toFixed(4)}</b></p><small>Base × fitted adjustment rounds to the implied value; growth and age are regression signals, not standalone multipliers.</small></section>
      <section><h3>Launch odds · ${pct(row.launch_odds)}</h3><p><span>Expected value</span><b>${money(row.expected_value_usd)}</b></p><div class="factor-list">${contributionList(row)}</div><small>Factor bars show relative contribution direction. Odds are a ranking aid, not a launch forecast.</small></section>
      <section><h3>Farm economics at ${money(state.capital)}</h3><p class="farm-highlight ${econ.perHour < 0 ? 'negative-text' : ''}">${dollars2(econ.perHour)} / hour</p><p><span>Gross expected value</span><b>${money(econ.gross)}</b></p><p><span>Pool share</span><b>${pct(econ.poolShare, 3)}</b></p><p><span>Gas</span><b>${money(row.farm_gas_usd)}</b></p><p><span>Active hours</span><b>${row.farm_hours.toFixed(2)}</b></p><p><span>Net expected value</span><b>${money(econ.net)}</b></p><p class="assumption">Assumes a ${money(state.capital)} wallet, 5% airdrop pool, share capped at 0.05% of that pool and diluted by TVL. Capital at risk is excluded. Plan steps use the $5,000 reference budget.</p></section>
      <section><h3>Costed farm plan</h3><ol>${row.farm_steps.map((step) => `<li>${esc(step)}</li>`).join('')}</ol></section>
      <section><h3>Protocol facts</h3><p><span>TVL</span><b>${money(row.tvl_usd)}</b></p><p><span>7d change</span><b>${signedPct(row.change_7d)}</b></p><p><span>Age</span><b>${ageText(row.age_days)}</b></p><p><span>Multiple used</span><b>${row.multiple_used}×</b></p><p><span>Chains</span><b>${esc(chainText(row.chains))}</b></p><p><span>Category peers</span><b>${category ? category.peers : 0} · ${category ? category.median_multiple : '—'}× median</b></p></section>
    </aside>`;
  }
  function renderRow(row) {
    const econ = selectedEconomics(row);
    return `<tr data-slug="${esc(row.slug)}"><td class="num rank">${row.rank}<small>#${row.rank} · ${row.rank_low}–${row.rank_high}</small></td>
      <td><div class="name">${esc(row.name)}${row.watchlist ? '<span class="watch">WATCH</span>' : ''}</div><small>${esc(row.category || 'Uncategorised')} · ${esc(chainText(row.chains))}</small></td>
      <td class="num">${money(row.implied_value_usd)}<small class="range-label">80% range ${money(row.value_low_usd)}–${money(row.value_high_usd)}</small></td>
      <td class="num odds">${pct(row.launch_odds)}<div class="meter"><i style="width:${row.launch_odds * 100}%"></i></div></td>
      <td class="num">${money(row.expected_value_usd)}</td><td class="num">${money(row.tvl_usd)}</td>
      <td class="num ${row.change_7d < 0 ? 'negative-text' : 'positive-text'}">${signedPct(row.change_7d)}</td>
      <td class="num ${econ.perHour < 0 ? 'negative-text' : 'positive-text'}">${dollars2(econ.perHour)}</td></tr>`;
  }
  function liveMarkup() {
    return data.live.map((peer) => `<article class="live-item"><b>${esc(peer.name)}</b><span>${esc(peer.category || 'Uncategorised')}</span><small>MCAP ${money(peer.mcap)} · ${peer.multiple}× TVL</small></article>`).join('');
  }
  function bind() {
    document.getElementById('search').addEventListener('input', (event) => { state.query = event.currentTarget.value; render(); });
    document.getElementById('category').addEventListener('change', (event) => { state.category = event.currentTarget.value; render(); });
    document.getElementById('chain').addEventListener('change', (event) => { state.chain = event.currentTarget.value; render(); });
    document.getElementById('watch-only').addEventListener('change', (event) => { state.watchOnly = event.currentTarget.checked; render(); });
    document.getElementById('sort').addEventListener('change', (event) => { state.sort = event.currentTarget.value; render(); });
    document.getElementById('capital').addEventListener('change', (event) => { state.capital = Number(event.currentTarget.value); render(); });
    document.querySelectorAll('tbody tr').forEach((row) => row.addEventListener('click', () => { window.location.hash = `detail=${encodeURIComponent(row.dataset.slug)}`; }));
    const close = document.getElementById('close-detail');
    if (close) close.addEventListener('click', () => { window.location.hash = ''; state.detail = null; render(); });
  }
  function render() {
    const searchWasFocused = document.activeElement && document.activeElement.id === 'search';
    const caret = searchWasFocused ? document.activeElement.selectionStart : null;
    const rows = visibleRows();
    const medianValue = Math.max(1, ...data.rows.map((row) => row.implied_value_usd));
    document.body.innerHTML = `<main>
      <header class="header"><div><div class="eyebrow">SEALED DEFILLAMA SNAPSHOT · ${esc(data.as_of)}</div><h1>Token Launch Radar</h1><div class="muted">Snapshot floor ${money(data.floor_usd)} · offline peer model</div></div><div class="header-mark">PRE-TOKEN RESEARCH</div></header>
      ${validationStrip()}
      <div class="chips"><span class="chip">Protocols scanned <b>${data.stats.protocols}</b></span><span class="chip">Pre-token <b>${data.stats.pre_token}</b></span><span class="chip">Watchlist <b>${data.stats.watchlist}/${data.stats.watchlist}</b></span><span class="chip">Board rows <b>${data.stats.board_rows}</b></span><span class="chip">Peers <b>${data.stats.peers}</b></span><span class="chip">Global median <b>${data.stats.global_median_multiple}×</b></span></div>
      ${methodDetails()}
      <div class="controls"><input id="search" type="search" placeholder="Search protocols" aria-label="Search protocols" value="${esc(state.query)}"><select id="category" aria-label="Category">${selectOptions(categories, state.category, 'All categories')}</select><select id="chain" aria-label="Chain">${selectOptions(chains, state.chain, 'All chains')}</select><label class="watch-toggle"><input id="watch-only" type="checkbox" ${state.watchOnly ? 'checked' : ''}><span>Watchlist only</span></label>
        <select id="sort" aria-label="Sort order"><option value="implied" ${state.sort === 'implied' ? 'selected' : ''}>Sort: implied</option><option value="expected" ${state.sort === 'expected' ? 'selected' : ''}>Sort: expected</option><option value="odds" ${state.sort === 'odds' ? 'selected' : ''}>Sort: odds</option><option value="farm" ${state.sort === 'farm' ? 'selected' : ''}>Sort: farm $/h</option><option value="tvl" ${state.sort === 'tvl' ? 'selected' : ''}>Sort: TVL</option><option value="growth" ${state.sort === 'growth' ? 'selected' : ''}>Sort: 7d growth</option><option value="age" ${state.sort === 'age' ? 'selected' : ''}>Sort: age</option><option value="multiple" ${state.sort === 'multiple' ? 'selected' : ''}>Sort: multiple</option></select>
        <label class="capital-select"><span>Farm capital</span><select id="capital"><option value="1000" ${state.capital === 1000 ? 'selected' : ''}>$1k</option><option value="5000" ${state.capital === 5000 ? 'selected' : ''}>$5k</option><option value="25000" ${state.capital === 25000 ? 'selected' : ''}>$25k</option></select></label><span class="muted count">${rows.length} rows</span></div>
      <div class="board"><table><colgroup><col class="rank-col"><col class="protocol-col"><col class="value-col"><col class="odds-col"><col class="expected-col"><col class="tvl-col"><col class="change-col"><col class="farm-col"></colgroup><thead><tr><th>Rank</th><th>Protocol</th><th>Implied value</th><th>Launch odds</th><th>Expected value</th><th>TVL</th><th>7d</th><th>Farm $/h · ${money(state.capital)}</th></tr></thead><tbody>${rows.map(renderRow).join('')}</tbody></table></div>
      <section class="live-section"><div class="section-heading"><h2>Already tokened</h2><span>Peer set · market observations</span></div><div class="live-grid">${liveMarkup()}</div></section>
      <footer>Snapshot-derived estimates only. Launch odds are recorded-token ranking aids, not forecasts; ranges reflect peer uncertainty. Farm EV excludes capital at risk, and no reward is assured.</footer>
    </main>${state.detail ? detailMarkup(state.detail) : ''}`;
    bind();
    if (searchWasFocused) { const input = document.getElementById('search'); input.focus(); if (caret != null) input.setSelectionRange(caret, caret); }
  }
  function route() {
    const hash = decodeURIComponent(window.location.hash.slice(1));
    state.detail = hash.startsWith('detail=') ? data.rows.find((row) => row.slug === hash.slice(7)) || null : null;
    if (hash.startsWith('cat=')) state.category = hash.slice(4);
    else if (hash === 'watch=1') state.watchOnly = true;
    else if (hash.startsWith('sort=')) {
      const key = hash.slice(5);
      if (['implied', 'expected', 'odds', 'farm', 'tvl', 'growth', 'age', 'multiple'].includes(key)) state.sort = key;
    }
    render();
  }
  window.addEventListener('hashchange', route);
  route();
})();

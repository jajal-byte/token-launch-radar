/* Offline dashboard renderer. All displayed values come from the generated RADAR payload. */
(function () {
  'use strict';

  const radar = window.RADAR;
  if (!radar) return;

  const categories = [...new Set(radar.rows.map((row) => row.category || 'Uncategorised'))].sort();
  const chains = [...new Set(radar.rows.flatMap((row) => row.chains || []))].sort();
  const state = { query: '', category: 'all', chain: 'all', watchOnly: false, sort: 'implied', detail: null };

  function escapeHTML(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (character) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[character]);
  }

  /** Compact currency labels stay legible in narrow numeric columns. */
  function money(value) {
    if (value == null || !Number.isFinite(value)) return '—';
    if (value >= 1e9) return `$${(value / 1e9).toFixed(2)}B`;
    if (value >= 1e8) return `$${Math.round(value / 1e6)}M`;
    if (value >= 1e6) return `$${(value / 1e6).toFixed(1)}M`;
    if (value >= 1e3) return `$${Math.round(value / 1e3)}K`;
    return `$${Math.round(value)}`;
  }

  function percent(value) {
    if (value == null) return '—';
    return `${value > 0 ? '+' : ''}${value.toFixed(1)}%`;
  }

  function ageLabel(days) {
    if (days == null) return 'Unknown';
    return days >= 365 ? `${(days / 365).toFixed(1)}y` : `${days}d`;
  }

  /** Long chain lists get a short visible label while retaining the first three names. */
  function chainLabel(protocolChains) {
    const list = protocolChains || [];
    if (!list.length) return 'Chain not listed';
    return list.length > 3 ? `${list.slice(0, 3).join(', ')} +${list.length - 3} more` : list.join(', ');
  }

  function categoryRecord(row) {
    return radar.categories.find((item) => item.name === (row.category || 'Uncategorised'));
  }

  /** Detail drawer separates the two base estimates from the later growth and age adjustments. */
  function detailMarkup(row) {
    const category = categoryRecord(row);
    return `<aside class="detail" aria-label="Protocol details">
      <button id="close-detail" type="button">Close</button>
      <div class="eyebrow">PROTOCOL DETAIL · RANK ${row.rank}</div>
      <h2>${escapeHTML(row.name)}</h2>
      <div class="hero-value">${money(row.implied_value_usd)}</div>
      <div class="hero-range">Estimated range ${money(row.value_low_usd)} – ${money(row.value_high_usd)}</div>
      <section><h3>Value decomposition</h3>
        <p><span>Category-multiple estimate</span><b>${money(row.e1_usd)}</b></p>
        <p><span>Size-curve estimate</span><b>${money(row.e2_usd)}</b></p>
        <p><span>Geometric base blend</span><b>${money(row.base_value_usd)}</b></p>
        <p><span>Growth factor</span><b>${row.growth_factor}</b></p>
        <p><span>Age factor</span><b>${row.age_factor}</b></p>
      </section>
      <section><h3>Costed farm plan</h3><ol>${row.farm_steps.map((step) => `<li>${escapeHTML(step)}</li>`).join('')}</ol></section>
      <section><h3>Protocol facts</h3>
        <p><span>TVL</span><b>${money(row.tvl_usd)}</b></p>
        <p><span>7d change</span><b class="${row.change_7d < 0 ? 'neg' : 'pos'}">${percent(row.change_7d)}</b></p>
        <p><span>Age</span><b>${ageLabel(row.age_days)}</b></p>
        <p><span>Chains</span><b>${escapeHTML(chainLabel(row.chains))}</b></p>
        <p><span>Category peers</span><b>${category ? category.peers : 0} · ${category ? category.median_multiple : '—'}× median</b></p>
      </section>
    </aside>`;
  }

  function visibleRows() {
    const matching = radar.rows.filter((row) => {
      const text = `${row.name} ${row.slug} ${row.category || ''}`.toLowerCase();
      return (!state.query || text.includes(state.query.toLowerCase()))
        && (state.category === 'all' || (row.category || 'Uncategorised') === state.category)
        && (state.chain === 'all' || row.chains.includes(state.chain))
        && (!state.watchOnly || row.watchlist);
    });
    const fields = {
      implied: 'implied_value_usd', tvl: 'tvl_usd', growth: 'change_7d', age: 'age_days', multiple: 'multiple_used',
    };
    const field = fields[state.sort];
    return matching.sort((left, right) => (right[field] ?? -Infinity) - (left[field] ?? -Infinity)
      || left.rank - right.rank);
  }

  function selectOptions(values, selected, label) {
    return `<option value="all">All ${label}</option>${values.map((value) =>
      `<option value="${escapeHTML(value)}" ${selected === value ? 'selected' : ''}>${escapeHTML(value)}</option>`).join('')}`;
  }

  function rowMarkup(row, largest) {
    const barWidth = Math.max(4, 100 * Math.log1p(row.implied_value_usd) / Math.log1p(largest));
    return `<tr data-slug="${escapeHTML(row.slug)}">
      <td class="num rank">${row.rank}</td>
      <td><div class="name">${escapeHTML(row.name)}${row.watchlist ? '<span class="watch">WATCH</span>' : ''}</div>
        <small>${escapeHTML(row.category || 'Uncategorised')} · ${escapeHTML(chainLabel(row.chains))}</small></td>
      <td class="num implied">${money(row.implied_value_usd)}<div class="range-caption">${money(row.value_low_usd)}–${money(row.value_high_usd)}</div>
        <div class="range"><i style="width:${barWidth}%"></i></div></td>
      <td class="num">${money(row.tvl_usd)}</td><td class="num">${row.multiple_used}×</td>
      <td class="num ${row.change_7d < 0 ? 'neg' : 'pos'}">${percent(row.change_7d)}</td>
      <td class="num">${ageLabel(row.age_days)}</td>
    </tr>`;
  }

  function liveMarkup() {
    return radar.live.map((peer) => `<div class="liveitem">
      <div class="live-name">${escapeHTML(peer.name)}</div><small>${escapeHTML(peer.category || 'Uncategorised')}</small>
      <div class="live-metrics"><span>MCAP ${money(peer.mcap)}</span><b>${peer.multiple}×</b></div>
    </div>`).join('');
  }

  /** One render pass rebuilds the view from state, then restores search focus if it caused the render. */
  function render() {
    const oldSearch = document.activeElement && document.activeElement.id === 'search' ? document.activeElement : null;
    const caret = oldSearch ? oldSearch.selectionStart : null;
    const rows = visibleRows();
    const largest = Math.max(1, ...radar.rows.map((row) => row.implied_value_usd));
    const sourceNote = `Sealed DefiLlama snapshot · as of ${radar.as_of} · floor ${money(radar.floor_usd)}`;

    document.body.innerHTML = `<main>
      <header class="top"><div><div class="eyebrow">SEALED DEFILLAMA SNAPSHOT</div><h1>Token Launch Radar</h1>
        <div class="muted">${escapeHTML(sourceNote)}</div></div><div class="eyebrow">OFFLINE MODEL · PRE-TOKEN SCAN</div></header>
      <div class="chips">
        <span class="chip">Protocols scanned <b>${radar.stats.protocols}</b></span>
        <span class="chip">Pre-token <b>${radar.stats.pre_token}</b></span>
        <span class="chip">Watchlist covered <b>${radar.stats.watchlist}/${radar.stats.watchlist}</b></span>
        <span class="chip">Board rows <b>${radar.stats.board_rows}</b></span>
        <span class="chip">Peer count <b>${radar.stats.peers}</b></span>
        <span class="chip">Global median <b>${radar.stats.global_median_multiple}×</b></span>
      </div>
      <details class="method"><summary>Implied value = geometric peer blend × growth × age</summary>
        <div class="method-copy">
          <p><b>Peer set:</b> ${radar.stats.peers} tokened protocols with positive market cap and TVL. Category log-multiples shrink toward the global distribution with <code>w = n/(n+4)</code>; categories without peers use global values.</p>
          <p><b>Blend:</b> E1 is TVL times the shrunk category multiple. E2 is the OLS log(mcap) size curve (a = ${radar.model.size_curve.a.toFixed(3)}, b = ${radar.model.size_curve.b.toFixed(3)}) plus a shrunk category residual. Their geometric mean is the base estimate.</p>
          <p><b>Adjustments and range:</b> Growth is <code>1 + 0.30 × tanh(clamp(change_7d, −40, 40)/15)</code>. Age is <code>0.85 + 0.30 × (1 − exp(−ageDays/540))</code>; unknown age uses 1. Low/high substitute shrunk category Q1/Q3 multiples and keep E2 fixed.</p>
          <p><b>Token status:</b> “Records no token” means both <code>gecko_id</code> and <code>symbol</code> are null. These snapshot estimates are not forecasts and farm plans do not promise a token or reward.</p>
        </div>
      </details>
      <div class="controls">
        <input id="search" type="search" aria-label="Search" placeholder="Search protocol or category" value="${escapeHTML(state.query)}">
        <select id="category" aria-label="Category">${selectOptions(categories, state.category, 'categories')}</select>
        <select id="chain" aria-label="Chain">${selectOptions(chains, state.chain, 'chains')}</select>
        <label class="watch-control"><input id="watch" type="checkbox" ${state.watchOnly ? 'checked' : ''}><span>Watchlist only</span></label>
        <select id="sort" aria-label="Sort">
          <option value="implied" ${state.sort === 'implied' ? 'selected' : ''}>Sort: implied value</option>
          <option value="tvl" ${state.sort === 'tvl' ? 'selected' : ''}>Sort: TVL</option>
          <option value="growth" ${state.sort === 'growth' ? 'selected' : ''}>Sort: 7d growth</option>
          <option value="age" ${state.sort === 'age' ? 'selected' : ''}>Sort: age</option>
          <option value="multiple" ${state.sort === 'multiple' ? 'selected' : ''}>Sort: multiple</option>
        </select><span class="muted row-count">${rows.length} rows</span>
      </div>
      <div class="tablebox"><table><colgroup><col class="c-rank"><col class="c-name"><col class="c-implied"><col class="c-tvl"><col class="c-multiple"><col class="c-growth"><col class="c-age"></colgroup>
        <thead><tr><th>Rank</th><th>Protocol</th><th>Implied value</th><th>TVL</th><th>Multiple</th><th>7d</th><th>Age</th></tr></thead>
        <tbody>${rows.map((row) => rowMarkup(row, largest)).join('')}</tbody></table></div>
      <section class="live"><h2>Already tokened <span class="muted">(peer set)</span></h2><div class="livegrid">${liveMarkup()}</div></section>
      <footer>As of ${escapeHTML(radar.as_of)}. Ranks cover qualifying pre-token protocols and all watchlist slugs. Values depend on this snapshot and peer selection.</footer>
    </main>${state.detail ? detailMarkup(state.detail) : ''}`;

    bindControls();
    if (oldSearch) {
      const search = document.getElementById('search');
      search.focus();
      if (caret != null) search.setSelectionRange(caret, caret);
    }
  }

  function bindControls() {
    document.getElementById('search').addEventListener('input', (event) => {
      state.query = event.currentTarget.value;
      render();
    });
    document.getElementById('category').addEventListener('change', (event) => {
      state.category = event.currentTarget.value;
      render();
    });
    document.getElementById('chain').addEventListener('change', (event) => {
      state.chain = event.currentTarget.value;
      render();
    });
    document.getElementById('watch').addEventListener('change', (event) => {
      state.watchOnly = event.currentTarget.checked;
      render();
    });
    document.getElementById('sort').addEventListener('change', (event) => {
      state.sort = event.currentTarget.value;
      render();
    });
    document.querySelectorAll('tbody tr').forEach((row) => row.addEventListener('click', () => {
      window.location.hash = `detail=${encodeURIComponent(row.dataset.slug)}`;
    }));
    const close = document.getElementById('close-detail');
    if (close) close.addEventListener('click', () => { window.location.hash = ''; state.detail = null; render(); });
  }

  /** Hashes make review screenshots and shared links open a predictable filtered or detail view. */
  function applyHash() {
    const fragment = decodeURIComponent(window.location.hash.slice(1));
    if (fragment.startsWith('detail=')) {
      state.detail = radar.rows.find((row) => row.slug === fragment.slice(7)) || null;
    } else {
      state.detail = null;
      if (fragment.startsWith('cat=')) state.category = fragment.slice(4);
      if (fragment === 'watch=1') state.watchOnly = true;
    }
    render();
  }

  window.addEventListener('hashchange', applyHash);
  applyHash();
})();

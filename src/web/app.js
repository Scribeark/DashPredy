let appState = {
  paused: false,
  liveRunnerActive: false,
  webhookSecret: "dashpredy-dev-webhook-secret",
};

function showToast(msg) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.style.display = "block";
  clearTimeout(window._toastTimer);
  window._toastTimer = setTimeout(() => {
    el.style.display = "none";
  }, 2800);
}

function fmtUsd(val) {
  const n = Number(val || 0);
  return (n < 0 ? "-$" : "$") + Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function switchTab(tabId, btnEl) {
  document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
  document.getElementById(`tab-${tabId}`).classList.add("active");
  document.querySelectorAll(".nav-btn").forEach((b) => b.classList.remove("active"));
  if (btnEl) btnEl.classList.add("active");

  if (tabId === "markets") loadMarkets();
  if (tabId === "feed") loadFeed();
  if (tabId === "connect") updateWebhookPreview();
}

async function fetchStatus() {
  try {
    const res = await fetch("/status");
    const s = await res.json();
    appState.paused = s.paused;
    appState.liveRunnerActive = s.live_runner_active;
    appState.webhookSecret = s.webhook_secret_preview || appState.webhookSecret;

    document.getElementById("profileLabel").textContent = `${s.profile} · ${s.live_runner_active ? "24/7 Live Demo" : "Paper Ready"}`;
    document.getElementById("equityVal").textContent = fmtUsd(s.equity);
    const pnlSign = s.unrealized_pnl >= 0 ? "+" : "";
    document.getElementById("balanceSub").textContent = `Balance: ${fmtUsd(s.balance)} · Open P&L: ${pnlSign}${fmtUsd(s.unrealized_pnl)}`;

    document.getElementById("riskPerTradeVal").textContent = `${s.base_risk_pct.toFixed(2)}%`;
    document.getElementById("tradesTodayVal").textContent = s.trades_today;
    document.getElementById("lossStreakVal").textContent = s.consecutive_losses;

    // Tier badge
    const badge = document.getElementById("tierBadge");
    const tierTxt = document.getElementById("tierText");
    tierTxt.textContent = s.paused ? "PAUSED" : s.circuit_breaker_tier;
    badge.className = "pill " + (
      s.paused || s.circuit_breaker_tier === "CAUTION" ? "pill-amber" :
      s.circuit_breaker_tier === "GREEN" ? "pill-green" : "pill-rose"
    );

    // Runner badge & button
    const rBadge = document.getElementById("runnerBadge");
    const rBtn = document.getElementById("btnToggleRunner");
    if (s.live_runner_active) {
      rBadge.textContent = `24/7 Active (${s.cycles_completed})`;
      rBadge.className = "pill pill-green";
      rBtn.textContent = "⏹ Stop 24/7 Runner";
    } else {
      rBadge.textContent = `Cycles: ${s.cycles_completed}`;
      rBadge.className = "pill pill-sky";
      rBtn.textContent = "▶ Start 24/7 Runner";
    }

    document.getElementById("btnPauseResume").textContent = s.paused ? "▶ Resume Bot" : "⏸ Pause Bot";

    // Drawdown gauges
    const maxDaily = s.max_daily_loss_pct || 5.0;
    const maxTotal = s.max_total_loss_pct || 10.0;
    const dPct = Math.min(100, (s.daily_dd_pct / maxDaily) * 100);
    const tPct = Math.min(100, (s.total_dd_pct / maxTotal) * 100);

    document.getElementById("dailyDdText").textContent = `${s.daily_dd_pct.toFixed(2)}% / ${maxDaily.toFixed(2)}%`;
    document.getElementById("totalDdText").textContent = `${s.total_dd_pct.toFixed(2)}% / ${maxTotal.toFixed(2)}%`;

    const dBar = document.getElementById("dailyDdBar");
    dBar.style.width = `${dPct}%`;
    dBar.style.background = dPct > 70 ? "var(--rose)" : dPct > 45 ? "var(--amber)" : "var(--emerald)";

    const tBar = document.getElementById("totalDdBar");
    tBar.style.width = `${tPct}%`;
    tBar.style.background = tPct > 75 ? "var(--rose)" : tPct > 50 ? "var(--amber)" : "var(--sky)";

    // Telegram status
    const tgBadge = document.getElementById("tgStatusBadge");
    if (tgBadge) {
      tgBadge.textContent = s.telegram_configured ? "Connected" : "In-App Only";
      tgBadge.className = "pill " + (s.telegram_configured ? "pill-green" : "pill-amber");
    }

    // Open positions
    document.getElementById("openCountLabel").textContent = `${s.open_positions.length} active`;
    const posBox = document.getElementById("openPositionsList");
    if (!s.open_positions.length) {
      posBox.innerHTML = `<div class="muted">No open positions — scanning for A+ setups.</div>`;
    } else {
      posBox.innerHTML = s.open_positions.map((p) => `
        <div class="list-item">
          <div class="list-top">
            <span>${p.direction === "BUY" ? "🟢" : "🔴"} ${p.symbol} · ${p.volume}</span>
            <span class="${p.unrealized_pnl >= 0 ? "pos" : "neg"}">${fmtUsd(p.unrealized_pnl)}</span>
          </div>
          <div class="muted">
            Entry ${p.entry_price.toFixed(4)} · SL ${p.sl_price.toFixed(4)} · TP ${p.tp_price.toFixed(4)}
            ${p.be_activated ? ' · <strong style="color:#34d399;">+1.5R BE Locked</strong>' : ""}
          </div>
        </div>
      `).join("");
    }
  } catch (err) {
    console.error("Status fetch error:", err);
  }
}

async function toggleLiveRunner() {
  const endpoint = appState.liveRunnerActive ? "/api/runner/stop" : "/api/runner/start";
  await fetch(endpoint, { method: "POST" });
  await fetchStatus();
  showToast(appState.liveRunnerActive ? "24/7 Live Paper Runner Started" : "Live Runner Stopped");
}

async function runScanCycleNow() {
  showToast("Scanning all 6 Crypto, Gold & Forex markets...");
  const res = await fetch("/api/runner/cycle", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fetch_remote: false, force_rescan_latest: true }),
  });
  const data = await res.json();
  await fetchStatus();
  showToast(`Scanned ${data.symbols_checked} markets · ${data.setups_evaluated} setup(s) evaluated`);
}

async function togglePause() {
  const endpoint = appState.paused ? "/bot/resume" : "/bot/pause";
  await fetch(endpoint, { method: "POST" });
  await fetchStatus();
  showToast(appState.paused ? "Bot Paused" : "Bot Resumed");
}

async function triggerKillSwitch() {
  const res = await fetch("/bot/kill-switch", { method: "POST" });
  const d = await res.json();
  await fetchStatus();
  showToast(`Kill-Switch Active: Liquidated ${d.positions_liquidated} position(s)`);
}

async function applyProfile() {
  const preset = document.getElementById("presetSelect").value;
  const initial_balance = parseFloat(document.getElementById("capitalSelect").value);
  await fetch("/bot/profile", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ preset, initial_balance }),
  });
  await fetchStatus();
  showToast(`Switched to ${preset} (${fmtUsd(initial_balance)})`);
}

function regimePillClass(regime) {
  if (regime === "TRENDING_UP") return "pill-green";
  if (regime === "TRENDING_DOWN") return "pill-rose";
  if (regime === "QUIET") return "pill-sky";
  if (regime === "VOLATILE") return "pill-amber";
  return "pill-amber";
}

async function loadMarkets() {
  const box = document.getElementById("marketsList");
  const res = await fetch("/api/markets");
  const data = await res.json();
  if (!data.markets.length) {
    box.innerHTML = `<div class="muted">No processed market snapshots found.</div>`;
    return;
  }
  box.innerHTML = data.markets.map((m) => `
    <div class="market-card">
      <div>
        <div class="sym-name">${m.symbol} <span class="muted">(${m.asset_class})</span></div>
        <div class="sym-meta">
          Price: <strong>${m.close}</strong> · 24h: <span class="${m.ret_24h_pct >= 0 ? "pos" : "neg"}">${m.ret_24h_pct >= 0 ? "+" : ""}${m.ret_24h_pct}%</span>
          · Squeeze: ${m.vol_compression} · RSI: ${m.rsi_14}
        </div>
      </div>
      <div style="text-align: right; display: flex; flex-direction: column; gap: 6px; align-items: flex-end;">
        <span class="pill ${regimePillClass(m.market_regime)}">${m.market_regime.replace("_", " ")}</span>
        <button class="btn" style="padding: 5px 10px; font-size: 0.72rem;" onclick="scanSingleSymbol('${m.symbol}')">Scan Bar</button>
      </div>
    </div>
  `).join("");
}

async function scanSingleSymbol(symbol) {
  const res = await fetch(`/scan/${encodeURIComponent(symbol)}?auto_execute=true`, { method: "POST" });
  const d = await res.json();
  if (!d.setup_detected) {
    showToast(`${symbol}: ${d.market_regime} — no setup on latest candle`);
  } else {
    const st = d.execution ? d.execution.status : (d.ai_gatekeeper.approved ? "APPROVED" : "BLOCKED_AI");
    showToast(`${symbol} ${d.setup.strategy}: ${st}`);
    await fetchStatus();
  }
}

function renderEquitySvg(points, initialBalance) {
  if (!points || points.length < 2) return `<div class="muted">No trades matched filter criteria.</div>`;
  const w = 580, h = 148, pad = 10;
  const vals = points.map((p) => p.equity);
  const minV = Math.min(...vals, initialBalance * 0.98);
  const maxV = Math.max(...vals, initialBalance * 1.02);
  const span = Math.max(maxV - minV, 1);

  const coords = points.map((p, i) => {
    const x = pad + (i / (points.length - 1)) * (w - 2 * pad);
    const y = h - pad - ((p.equity - minV) / span) * (h - 2 * pad);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const baseY = h - pad - ((initialBalance - minV) / span) * (h - 2 * pad);
  const profitable = vals[vals.length - 1] >= initialBalance;
  const stroke = profitable ? "#10b981" : "#f43f5e";

  return `
    <svg viewBox="0 0 ${w} ${h}" width="100%" height="100%" preserveAspectRatio="none">
      <line x1="${pad}" y1="${baseY.toFixed(1)}" x2="${w - pad}" y2="${baseY.toFixed(1)}" stroke="rgba(148,163,184,0.28)" stroke-dasharray="4 4" stroke-width="1.2" />
      <polyline fill="none" stroke="${stroke}" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" points="${coords.join(" ")}" />
    </svg>
  `;
}

async function runBacktest() {
  showToast("Running intra-bar simulation...");
  const payload = {
    symbol: document.getElementById("btSymbol").value,
    strategy: document.getElementById("btStrategy").value,
    ai_mode: document.getElementById("btAiMode").value,
    lookback_days: parseInt(document.getElementById("btDays").value, 10),
    rr_ratio: parseFloat(document.getElementById("btRr").value),
    risk_per_trade_pct: parseFloat(document.getElementById("btRisk").value),
    initial_balance: 100000.0,
  };
  const res = await fetch("/api/backtest", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const d = await res.json();

  document.getElementById("btResultsCard").style.display = "block";
  document.getElementById("btFinalEquity").textContent = `${fmtUsd(d.final_equity)} (${d.return_pct >= 0 ? "+" : ""}${d.return_pct}%)`;
  document.getElementById("btSummarySub").textContent =
    `${d.trades_taken} trades taken (out of ${d.raw_setups_found} raw setups) · Profit Factor ${d.profit_factor}`;

  const pBadge = document.getElementById("btPropBadge");
  pBadge.textContent = d.prop_status;
  pBadge.className = "pill " + (d.max_dd_pct >= 10 ? "pill-rose" : d.return_pct > 0 ? "pill-green" : "pill-sky");

  document.getElementById("btWinRate").textContent = `${d.win_rate_pct}%`;
  document.getElementById("btAvgR").textContent = `${d.avg_r >= 0 ? "+" : ""}${d.avg_r}R (${d.total_r >= 0 ? "+" : ""}${d.total_r}R)`;
  document.getElementById("btMaxDd").textContent = `${d.max_dd_pct}%`;
  document.getElementById("btChartContainer").innerHTML = renderEquitySvg(d.equity_curve, d.initial_balance);

  const tList = document.getElementById("btTradesList");
  tList.innerHTML = d.recent_trades.slice(0, 10).map((t) => `
    <div class="list-item">
      <div class="list-top">
        <span>${t.direction === "BUY" ? "🟢" : "🔴"} ${t.strategy} · ${t.outcome}</span>
        <span class="${t.net_r >= 0 ? "pos" : "neg"}">${t.net_r >= 0 ? "+" : ""}${t.net_r}R (${fmtUsd(t.pnl_usd)})</span>
      </div>
      <div class="muted">${t.timestamp} · Regime: ${t.regime} · Entry ${t.entry_price} → Exit ${t.exit_price}</div>
    </div>
  `).join("") || `<div class="muted">No trades executed.</div>`;
}

function updateWebhookPreview() {
  const sym = document.getElementById("tvSymbol").value;
  const disc = document.getElementById("tvDiscipline").value;
  const url = `${window.location.origin}/webhook/tradingview`;
  document.getElementById("tvUrl").value = url;

  const sample = {
    secret: appState.webhookSecret,
    symbol: sym,
    action: "{{strategy.order.action}}",
    price: "{{close}}",
    sl_discipline: disc,
    rr_ratio: 2.5,
    strategy: "tradingview_webhook",
    bypass_ai_filter: false,
  };
  document.getElementById("tvJson").value = JSON.stringify(sample, null, 2);
}

function copyWebhookJson() {
  const txt = document.getElementById("tvJson").value;
  navigator.clipboard.writeText(txt);
  showToast("Copied TradingView Alert JSON!");
}

async function sendTestWebhook() {
  const sym = document.getElementById("tvSymbol").value;
  const disc = document.getElementById("tvDiscipline").value;
  const res = await fetch("/webhook/tradingview", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      secret: appState.webhookSecret,
      symbol: sym,
      action: "BUY",
      sl_discipline: disc,
      rr_ratio: 2.5,
      strategy: "tradingview_webhook",
      bypass_ai_filter: false,
    }),
  });
  const d = await res.json();
  await fetchStatus();
  showToast(`Webhook ${sym}: ${d.status} (${d.win_probability ? Math.round(d.win_probability * 100) + "% AI WinProb" : d.reason.slice(0, 32)})`);
}

async function saveTelegram() {
  const bot_token = document.getElementById("tgToken").value;
  const chat_id = document.getElementById("tgChatId").value;
  await fetch("/api/telegram/config", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ bot_token, chat_id, notify_ai_blocks: false }),
  });
  await fetchStatus();
  showToast("Telegram settings saved!");
}

async function testTelegram() {
  const res = await fetch("/api/telegram/test", { method: "POST" });
  const d = await res.json();
  showToast(d.delivered_telegram ? "Telegram test delivered to phone!" : "Logged in-app (enter valid Bot Token & Chat ID for Telegram push)");
}

async function loadFeed() {
  const [audRes, closedRes] = await Promise.all([fetch("/audit-log"), fetch("/closed-trades")]);
  const aud = await audRes.json();
  const closed = await closedRes.json();

  const aBox = document.getElementById("auditFeedList");
  if (!aud.records.length) {
    aBox.innerHTML = `<div class="muted">No setups evaluated yet. Tap "Scan All Markets" or "Simulate BUY Alert".</div>`;
  } else {
    aBox.innerHTML = aud.records.map((r) => `
      <div class="list-item">
        <div class="list-top">
          <span>${r.symbol} · ${r.direction} (${r.strategy})</span>
          <span class="pill ${r.status === "EXECUTED" ? "pill-green" : r.status === "BLOCKED_AI" ? "pill-sky" : "pill-rose"}">${r.status}</span>
        </div>
        <div class="muted">${r.reason}</div>
        <div class="muted" style="margin-top:3px;">
          Entry ${Number(r.entry_price).toFixed(4)} · SL ${Number(r.sl_price).toFixed(4)} · TP ${Number(r.tp_price).toFixed(4)}
          ${r.volume > 0 ? ` · Vol ${r.volume}` : ""}
        </div>
      </div>
    `).join("");
  }

  const cBox = document.getElementById("closedTradesList");
  if (!closed.trades.length) {
    cBox.innerHTML = `<div class="muted">No closed paper trades yet.</div>`;
  } else {
    cBox.innerHTML = closed.trades.map((t) => `
      <div class="list-item">
        <div class="list-top">
          <span>${t.symbol} · ${t.exit_reason}</span>
          <span class="${t.net_pnl >= 0 ? "pos" : "neg"}">${fmtUsd(t.net_pnl)} (${t.r_multiple >= 0 ? "+" : ""}${t.r_multiple}R)</span>
        </div>
        <div class="muted">${t.direction} ${t.volume} · Entry ${t.entry_price.toFixed(4)} → Exit ${t.exit_price.toFixed(4)}</div>
      </div>
    `).join("");
  }
}

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}

fetchStatus();
updateWebhookPreview();
setInterval(fetchStatus, 8000);

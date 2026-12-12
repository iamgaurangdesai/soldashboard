"use strict";

/* Public desk dashboard. No keys, no signing, no authenticated RPC URLs. */

const PUBLIC_WALLET = "3BtuzxG9dAc4p45zUE9Zhh4nNu6JdcFGzno3kfRSp1r5";
const SOL_MINT = "So11111111111111111111111111111111111111112";
const TICKET_USD = 25;
const FEE_RESERVE_DEFAULT = 0.03;
const POLL_MS = 60000;
const REQUEST_MS = 8000;

// Foundation mainnet rejects browser Origin requests (403 / invalid CORS).
// The keyless public endpoint is tried first so a normal load stays quiet
// and the balance still updates. The foundation URL is the next attempt.
const BALANCE_RPCS = [
  "https://solana-rpc.publicnode.com",
  "https://api.mainnet-beta.solana.com",
];

const RULES = {
  entry: [
    {
      group: "Holder and pool",
      items: [
        { label: "Max rugcheck score", value: "40", note: "score_normalised. Higher is worse." },
        { label: "Min LP locked", value: "90%", note: "Deepest pool, locked or burned." },
        { label: "Max top 10 holders", value: "30%", note: "Pool vaults and lockers removed." },
        { label: "Max dev wallet", value: "5%", note: "Creator share of supply." },
        { label: "Max insiders", value: "2", note: "Top holders flagged as insiders." },
        { label: "Max graph insiders", value: "1,500", note: "Rugcheck graphInsidersDetected. A zero cap rejects almost every fresh token." },
      ],
    },
    {
      group: "Market",
      items: [
        { label: "Min liquidity", value: "$30,000", note: "Deepest pool." },
        { label: "Min 1h volume", value: "$5,000", note: "Last hour." },
        { label: "Max ticket share", value: "1%", note: "Ticket never more than 1% of the pool." },
        { label: "Min age", value: "30 min", note: "Skip brand-new pools." },
        { label: "Max age", value: "48 h", note: "Skip stale pools." },
        { label: "Buy/sell ratio, 1h", value: "0.5 – 8.0", note: "Under 0.5 looks like distribution. Over 8.0 with at least 20 buys looks like one-way flow." },
      ],
    },
    {
      group: "Trade quality",
      items: [
        { label: "Max transfer fee", value: "0%", note: "Token-2022 transfer fee." },
        { label: "Max round-trip loss", value: "12%", note: "Jupiter buy quote, then a sell quote of the same size." },
        { label: "Max price impact", value: "3%", note: "On the entry quote." },
        { label: "Min Grok confidence", value: "0.70", note: "A Grok buy under this is a skip." },
        { label: "Grok required", value: "Off", note: "A missing model read does not block the entry. The read is used only when the desk has one configured." },
      ],
    },
  ],
  exit: [
    {
      group: "Holder and pool",
      items: [
        { label: "Dev sell", value: "−20%", note: "Arms only if the dev held at least 0.5% of supply at entry. A 20% drop from that snapshot exits the whole position." },
        { label: "Top 10 sell", value: "−25%", note: "Entry top-10 combined balance down 25% from the snapshot." },
        { label: "Top 10 emptied", value: "3 wallets", note: "Three of the entry top 10 fully emptied." },
        { label: "Liquidity drop", value: "−30%", note: "Pool liquidity down 30% from entry. LP pull or rug." },
      ],
    },
    {
      group: "Attention",
      items: [
        { label: "Fading read", value: "Sell half", note: "The first fading attention read sells half. A dead read sells the rest." },
      ],
    },
    {
      group: "Price exits",
      items: [
        { label: "Stop loss", value: "−30%", note: "Price exits fire after the holder and pool tripwires." },
        { label: "Take profit", value: "+80% · half", note: "At +80% gain, sell half of the original size. One tier." },
        { label: "Trailing stop", value: "25%", note: "After the first take, exit if price falls 25% below the peak." },
        { label: "Time stop", value: "6 h", note: "After 6 hours, exit if gain is still under +15%." },
        { label: "Max hold", value: "24 h", note: "Hard exit regardless of profit or loss." },
      ],
    },
  ],
  risk: [
    {
      group: "Arming",
      items: [
        { label: "Live mode", value: "On", note: "Real money only when live mode is on and the live loop is running." },
        { label: "Auto-buy", value: "On", note: "A token that passes the door is bought immediately." },
        { label: "Auto-sell", value: "On", note: "Tripwires sell immediately in live mode." },
        { label: "Kill switch", value: "Stops entries", note: "When set, no new entries and the loops stop. The header pill shows the live state." },
      ],
    },
    {
      group: "Sizing and caps",
      items: [
        { label: "Ticket", value: "$25", note: "Flat ticket. Never sized off the last win." },
        { label: "Fee reserve", value: "0.03 SOL", note: "Left in the wallet for fees and token-account rent. Sells need it." },
        { label: "Max open positions", value: "4", note: "Hard cap on concurrent positions." },
        { label: "Max entries per day", value: "6", note: "Local day." },
        { label: "Daily loss cap", value: "$50", note: "Realized loss today at or beyond this stops new entries until tomorrow." },
        { label: "Re-entry cooldown", value: "24 h", note: "Never re-enter a token just exited." },
      ],
    },
    {
      group: "Execution",
      items: [
        { label: "Slippage cap", value: "3% · 300 bps", note: "Buy and sell slippage cap." },
        { label: "Panic slippage", value: "15% · 1,500 bps", note: "Panic and rug exits accept up to 15% so they can fill." },
        { label: "Priority fee cap", value: "0.0002 SOL", note: "200,000 lamports max. The swap uses this or less." },
        { label: "Confirm timeout", value: "60 s", note: "Wait for confirmation, then move on." },
        { label: "Jupiter", value: "lite-api.jup.ag", note: "Public quote and swap path /swap/v1. This page only reads the public price endpoint and stores no key." },
      ],
    },
    {
      group: "Timing",
      items: [
        { label: "Watcher poll", value: "20 s", note: "Wallets, then pool, then attention, then price." },
        { label: "Scan cadence", value: "30 min", note: "Discovery inside the paper and live loops." },
        { label: "Attention pulse", value: "60 min", note: "Attention read per held token, when configured." },
      ],
    },
    {
      group: "Network",
      items: [
        { label: "RPC timeout", value: "8 s", note: "A slow endpoint fails over." },
        { label: "RPC cooldown", value: "30 s – 5 min", note: "A throttled or 5xx endpoint is skipped, backing off up to 300 seconds." },
        { label: "Method block", value: "10 min", note: "An endpoint that refuses a method is skipped for that method for 600 seconds." },
        { label: "Browser balance", value: "solana-rpc.publicnode.com", note: "Keyless public mainnet getBalance. api.mainnet-beta.solana.com refuses browser Origin requests, so it is the fallback attempt." },
        { label: "Desk public fallbacks", value: "2 hosts", note: "api.mainnet-beta.solana.com and api.mainnet.solana.com. The snapshot lists the live pool with masked hostnames." },
      ],
    },
  ],
};

const GATES = {
  minLp: 90,
  maxTop10: 30,
  maxInsiders: 2,
  maxGraph: 1500,
  minLiq: 30000,
  minAge: 30,
  maxAge: 48 * 60,
};

const state = {
  snap: null,
  snapAt: 0,
  snapError: "",
  busy: false,
  filter: "all",
  tab: "entry",
  chain: {
    sol: null,
    price: null,
    balanceOk: false,
    priceOk: false,
    host: "",
    at: 0,
  },
};

let gen = 0;
let pollTimer = 0;

const $ = (id) => document.getElementById(id);

function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function isRow(value) {
  return !!value && typeof value === "object";
}

function isMint(value) {
  return typeof value === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value);
}

function pick(obj, keys) {
  if (!obj || typeof obj !== "object") return undefined;
  for (const key of keys) {
    const value = obj[key];
    if (value !== undefined && value !== null && value !== "") return value;
  }
  return undefined;
}

function toNum(value) {
  if (typeof value === "string") {
    value = value.replace(/[%,$\s,]/g, "").replace(/−/g, "-");
  }
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function walletAddress(snap) {
  const addr = snap && snap.wallet && snap.wallet.address;
  return isMint(addr) ? addr : PUBLIC_WALLET;
}

function formatSol(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 });
}

function formatUsd(value, signed) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  const abs = Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const sign = n < 0 ? "−" : signed && n > 0 ? "+" : "";
  return sign + "$" + abs;
}

function formatCap(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "$50";
  if (Math.abs(n - Math.round(n)) < 1e-9) return "$" + Math.round(n).toLocaleString("en-US");
  return formatUsd(n);
}

function formatPct(value, signed) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  const digits = Math.abs(n) >= 100 ? 1 : 2;
  const body = Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const sign = n < 0 ? "−" : signed && n > 0 ? "+" : "";
  return sign + body + "%";
}

function formatPctPlain(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  const body = n.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  return body + "%";
}

function formatCompactUsd(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  const sign = n < 0 ? "−" : "";
  const abs = Math.abs(n);
  if (abs >= 1e9) return sign + "$" + (abs / 1e9).toFixed(2) + "B";
  if (abs >= 1e6) return sign + "$" + (abs / 1e6).toFixed(2) + "M";
  if (abs >= 1e4) return sign + "$" + (abs / 1e3).toFixed(1) + "k";
  if (abs >= 1e3) return sign + "$" + (abs / 1e3).toFixed(2) + "k";
  return sign + "$" + abs.toLocaleString("en-US", { maximumFractionDigits: 0 });
}

function formatFullUsd(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "";
  return "$" + n.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

function formatInt(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  return Math.round(n).toLocaleString("en-US");
}

function formatAge(min) {
  const v = Number(min);
  if (!Number.isFinite(v) || v < 0) return "—";
  if (v < 90) return Math.round(v) + "m";
  const hours = v / 60;
  if (hours < 48) {
    const h = Math.floor(hours);
    const m = Math.round(v - h * 60);
    return m ? h + "h " + m + "m" : h + "h";
  }
  const days = Math.floor(hours / 24);
  const rh = Math.round(hours - days * 24);
  return rh ? days + "d " + rh + "h" : days + "d";
}

function formatHeld(value) {
  if (value === undefined || value === null || value === "") return "—";
  if (typeof value === "number") return formatAge(value);
  if (typeof value === "string" && /^\d+(\.\d+)?$/.test(value.trim())) return formatAge(Number(value));
  return String(value);
}

function formatPx(value) {
  if (value === undefined || value === null || value === "") return "—";
  if (typeof value === "string" && /[A-Za-z]/.test(value) && !/e/i.test(value)) return String(value);
  const n = toNum(value);
  if (n === null) return String(value);
  const abs = Math.abs(n);
  let digits = 2;
  if (abs !== 0 && abs < 0.000001) digits = 10;
  else if (abs < 0.0001) digits = 8;
  else if (abs < 0.01) digits = 6;
  else if (abs < 1) digits = 4;
  const body = abs.toLocaleString("en-US", { minimumFractionDigits: Math.min(2, digits), maximumFractionDigits: digits });
  return (n < 0 ? "−$" : "$") + body;
}

function formatLatency(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n < 0) return "—";
  if (n >= 1000) return (n / 1000).toFixed(2) + "s";
  return Math.round(n) + " ms";
}

function pnlClass(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n === 0) return "flat";
  return n > 0 ? "good" : "bad";
}

function humanize(reason) {
  if (!reason) return "—";
  const known = {
    passed: "Passed",
    graph_insiders: "Graph insiders",
    insiders: "Insiders",
    lp_unlocked: "LP unlocked",
  };
  const raw = String(reason);
  if (known[raw]) return known[raw];
  return raw.replace(/_/g, " ");
}

function shortAddr(addr) {
  if (!addr || addr.length < 12) return addr || "";
  return addr.slice(0, 6) + "…" + addr.slice(-5);
}

function toneName(tone) {
  const t = String(tone || "").toLowerCase();
  if (t === "warn" || t === "warning") return "warn";
  if (t === "bad" || t === "error" || t === "danger") return "bad";
  if (t === "ok" || t === "good" || t === "success") return "ok";
  return "info";
}

function relTime(ts) {
  if (!ts) return "";
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 5) return "Synced just now";
  if (s < 60) return "Synced " + s + "s ago";
  const m = Math.floor(s / 60);
  if (m < 60) return "Synced " + m + "m ago";
  return "Synced " + Math.floor(m / 60) + "h ago";
}

function normalize(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("Snapshot was not an object");
  }
  return {
    updatedIst: data.updatedIst || "—",
    loop: data.loop && typeof data.loop === "object" ? data.loop : {},
    wallet: data.wallet && typeof data.wallet === "object" ? data.wallet : {},
    pnl: data.pnl && typeof data.pnl === "object" ? data.pnl : {},
    openPositions: Array.isArray(data.openPositions) ? data.openPositions.filter(isRow) : [],
    closedTrades: Array.isArray(data.closedTrades) ? data.closedTrades.filter(isRow) : [],
    limits: data.limits && typeof data.limits === "object" ? data.limits : {},
    rpc: {
      primary: data.rpc && data.rpc.primary ? data.rpc.primary : "",
      slot: data.rpc && data.rpc.slot,
      endpoints: data.rpc && Array.isArray(data.rpc.endpoints) ? data.rpc.endpoints.filter(isRow) : [],
    },
    checks: Array.isArray(data.checks) ? data.checks.filter(isRow) : [],
    events: Array.isArray(data.events) ? data.events.filter(isRow) : [],
    notice: data.notice && typeof data.notice === "object" ? data.notice : {},
    scannerNote: typeof data.scannerNote === "string" ? data.scannerNote : "",
  };
}

function displayedSol(snap) {
  if (state.chain.balanceOk && Number.isFinite(state.chain.sol)) return state.chain.sol;
  return toNum(snap.wallet.sol);
}

function displayedPrice(snap) {
  if (state.chain.priceOk && Number.isFinite(state.chain.price)) return state.chain.price;
  return toNum(snap.wallet.solPriceUsd);
}

function displayedUsd(snap, sol, price) {
  if (Number.isFinite(sol) && Number.isFinite(price)) return sol * price;
  return toNum(snap.wallet.usd);
}

function ticketCount(snap, sol, price) {
  const fee = toNum(snap.wallet.feeReserveSol);
  const reserve = fee === null ? FEE_RESERVE_DEFAULT : fee;
  const ticketSol = price && price > 0 ? TICKET_USD / price : toNum(snap.wallet.ticketSol);
  if (Number.isFinite(sol) && ticketSol && ticketSol > 0) {
    return Math.max(0, Math.floor((sol - reserve) / ticketSol + 1e-9));
  }
  const fallback = toNum(snap.wallet.ticketsAffordable);
  return fallback === null ? 0 : Math.max(0, Math.floor(fallback));
}

function loopStatus(loop) {
  if (loop.killSwitch) return { key: "kill", label: "Kill Switch" };
  if (loop.running) return { key: "run", label: "Running" };
  return { key: "stop", label: "Stopped" };
}

function loopLine(loop) {
  const mode = loop.liveMode === false ? "Paper loop" : loop.liveMode ? "Live loop" : "Loop";
  const since = loop.startedIst ? "since " + loop.startedIst : "";
  const until = loop.endsIst ? "until " + loop.endsIst : "";
  if (loop.killSwitch) return ["Kill switch is on", since, until].filter(Boolean).join(" · ");
  if (!loop.running) return ["Loop stopped", since].filter(Boolean).join(" · ");
  return [mode, since, until].filter(Boolean).join(" · ");
}

function verdictBadge(verdict) {
  const raw = String(verdict || "—").toUpperCase();
  const cls = raw === "BUY" || raw === "PASS" ? "buy" : raw === "SKIP" || raw === "SELL" || raw === "REJECT" ? "fail" : "neutral";
  return '<span class="badge ' + cls + '">' + esc(raw) + "</span>";
}

function modeBadge(mode) {
  const raw = String(mode || "—").toLowerCase();
  const label = raw === "live" ? "Live" : raw === "paper" ? "Paper" : raw === "check" ? "Check" : raw;
  const cls = raw === "live" || raw === "paper" || raw === "check" ? "mode-" + raw : "neutral";
  return '<span class="badge ' + cls + '">' + esc(label) + "</span>";
}

function symbolCell(row) {
  const sym = pick(row, ["symbol", "ticker", "name"]) || "—";
  const mint = pick(row, ["mint", "token", "address"]);
  if (isMint(mint)) {
    return '<a class="sym" href="https://solscan.io/token/' + mint + '" target="_blank" rel="noopener noreferrer">' + esc(sym) + "</a>";
  }
  return '<span class="sym">' + esc(sym) + "</span>";
}

function breach(value, bad) {
  return bad ? "breach" : "";
}

async function fetchWithTimeout(url, options) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_MS);
  try {
    return await fetch(url, Object.assign({}, options, { signal: ctrl.signal, cache: "no-store" }));
  } finally {
    clearTimeout(timer);
  }
}

async function loadSnapshot() {
  const res = await fetchWithTimeout("data/snapshot.json?t=" + Date.now());
  if (!res.ok) throw new Error("snapshot " + res.status);
  return normalize(await res.json());
}

async function fetchBalance(address) {
  const body = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "getBalance",
    params: [address, { commitment: "confirmed" }],
  });
  let last;
  for (const url of BALANCE_RPCS) {
    try {
      const res = await fetchWithTimeout(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      });
      if (!res.ok) throw new Error("rpc " + res.status);
      const json = await res.json();
      if (json.error) throw new Error(json.error.message || "rpc error");
      const lamports = json.result && json.result.value;
      if (typeof lamports !== "number") throw new Error("no balance");
      return { sol: lamports / 1e9, host: new URL(url).host };
    } catch (err) {
      last = err;
    }
  }
  throw last || new Error("balance unavailable");
}

async function fetchPrice() {
  const attempts = [
    async function jupiter() {
      const res = await fetchWithTimeout(
        "https://lite-api.jup.ag/price/v3?ids=" + SOL_MINT
      );
      if (!res.ok) throw new Error("jup " + res.status);
      const json = await res.json();
      const row = json[SOL_MINT] || (json.data && json.data[SOL_MINT]);
      const n = Number(row && (row.usdPrice != null ? row.usdPrice : row.price));
      if (!(n > 0)) throw new Error("jup shape");
      return n;
    },
    async function coingecko() {
      const res = await fetchWithTimeout(
        "https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd"
      );
      if (!res.ok) throw new Error("cg " + res.status);
      const json = await res.json();
      const n = Number(json && json.solana && json.solana.usd);
      if (!(n > 0)) throw new Error("cg shape");
      return n;
    },
  ];
  let last;
  for (const attempt of attempts) {
    try {
      return await attempt();
    } catch (err) {
      last = err;
    }
  }
  throw last || new Error("price unavailable");
}

async function refreshChain(address) {
  const [bal, price] = await Promise.allSettled([fetchBalance(address), fetchPrice()]);
  if (bal.status === "fulfilled") {
    state.chain.sol = bal.value.sol;
    state.chain.balanceOk = true;
    state.chain.host = bal.value.host;
  } else {
    state.chain.sol = null;
    state.chain.balanceOk = false;
    state.chain.host = "";
  }
  if (price.status === "fulfilled") {
    state.chain.price = price.value;
    state.chain.priceOk = true;
  } else {
    state.chain.price = null;
    state.chain.priceOk = false;
  }
  state.chain.at = Date.now();
}

function setBusy(busy) {
  state.busy = busy;
  const btn = $("refresh");
  const top = document.querySelector(".top");
  if (btn) btn.classList.toggle("is-busy", busy);
  if (btn) btn.setAttribute("aria-busy", busy ? "true" : "false");
  if (top) top.classList.toggle("is-busy", busy);
}

function updateSyncNote() {
  const note = $("sync-note");
  if (!note) return;
  if (state.snapError) {
    note.textContent = state.snapError;
    note.classList.add("warn");
    return;
  }
  note.classList.remove("warn");
  note.textContent = state.snapAt ? relTime(state.snapAt) : "";
}

function renderHeader(snap) {
  const loop = (snap && snap.loop) || {};
  const line = $("loop-line");
  if (line) line.textContent = snap ? loopLine(loop) : (state.snapError || "Loading desk…");

  const time = $("snap-time");
  if (time) {
    time.textContent = snap && snap.updatedIst ? snap.updatedIst : "—";
    time.dateTime = "";
  }

  const addr = walletAddress(snap);
  const link = $("solscan");
  if (link) link.href = "https://solscan.io/account/" + addr;

  const status = $("status-row");
  if (!status) return;
  if (!snap) {
    status.innerHTML = "";
    return;
  }
  const pill = loopStatus(loop);
  const buyOn = !!loop.autoBuy;
  const sellOn = !!loop.autoSell;
  status.innerHTML =
    '<span class="pill ' + esc(pill.key) + '" title="' + esc(loop.liveMode === false ? "Paper mode" : "Live mode") + '"><span class="dot"></span>' + esc(pill.label) + "</span>" +
    '<span class="pill ' + (buyOn ? "on" : "off") + '">Auto-Buy ' + (buyOn ? "On" : "Off") + "</span>" +
    '<span class="pill ' + (sellOn ? "on" : "off") + '">Auto-Sell ' + (sellOn ? "On" : "Off") + "</span>";
}

function renderNotice(snap) {
  const text = String((snap.notice && snap.notice.text) || "").trim();
  if (!text) return "";
  const tone = toneName(snap.notice.tone);
  const lead = String(snap.notice.lead || "").trim();
  return (
    '<div class="banner ' + tone + '" role="status">' +
      '<span class="mark-dot" aria-hidden="true"></span>' +
      "<div>" +
        (lead ? '<strong class="lead">' + esc(lead) + "</strong>" : "") +
        "<p>" + esc(text) + "</p>" +
      "</div>" +
    "</div>"
  );
}

function renderKpis(snap) {
  const sol = displayedSol(snap);
  const price = displayedPrice(snap);
  const usd = displayedUsd(snap, sol, price);
  const live = state.chain.balanceOk;
  const liveTitle = live
    ? "Balance from " + (state.chain.host || "public RPC") + (state.chain.priceOk ? "" : ". USD uses the snapshot SOL price.")
    : "Public balance call unavailable. Showing the snapshot.";
  const addr = walletAddress(snap);
  const open = snap.openPositions.length;
  const maxOpen = toNum(snap.limits.maxOpen);
  const entries = toNum(snap.limits.entriesToday);
  const maxEntries = toNum(snap.limits.maxEntriesPerDay);
  const realized = toNum(snap.pnl.realizedTodayUsd) || 0;
  const used = toNum(snap.pnl.dailyLossUsedUsd) || 0;
  const cap = toNum(snap.pnl.dailyLossCapUsd);
  const capN = cap === null ? 50 : cap;
  const usedPct = capN > 0 ? Math.max(0, Math.min(100, (used / capN) * 100)) : 0;
  const meterClass = usedPct >= 80 ? "hot" : "";
  const unreal = toNum(snap.pnl.unrealizedUsd);
  const fee = toNum(snap.wallet.feeReserveSol);
  const reserve = fee === null ? FEE_RESERVE_DEFAULT : fee;
  const tickets = ticketCount(snap, sol, price);
  const ticketSol = price && price > 0 ? TICKET_USD / price : toNum(snap.wallet.ticketSol);
  const endpoints = Array.isArray(snap.rpc.endpoints) ? snap.rpc.endpoints : [];
  const healthy = endpoints.filter((ep) => ep && !ep.cooling).length;
  const primary = snap.rpc.primary || "—";
  const slot = snap.rpc.slot;

  const entryLine = entries !== null && maxEntries !== null
    ? esc(formatInt(entries)) + " of " + esc(formatInt(maxEntries)) + " entries today"
    : "Entries today unavailable";

  return (
    '<section class="kpis" aria-label="Headline figures">' +
      '<article class="kpi" id="kpi-wallet">' +
        '<div class="kpi-top"><span class="kpi-label">Wallet Balance</span>' +
          '<span id="live-tag" class="live' + (live ? "" : " is-stale") + '" title="' + esc(liveTitle) + '">' +
            '<span class="dot"></span>' + (live ? "Live on-chain" : "Snapshot") +
          "</span></div>" +
        '<div class="kpi-value">' + esc(formatSol(sol)) + " <span class=\"den\">SOL</span></div>" +
        '<div class="kpi-sub">' + esc(formatUsd(usd)) + (Number.isFinite(price) ? " · SOL " + esc(formatUsd(price)) : "") + "</div>" +
        '<a class="addr" href="https://solscan.io/account/' + addr + '" target="_blank" rel="noopener noreferrer" title="' + esc(addr) + '">' + esc(shortAddr(addr)) + "</a>" +
      "</article>" +
      '<article class="kpi" id="kpi-positions">' +
        '<div class="kpi-label">Open Positions</div>' +
        '<div class="kpi-value"><span>' + esc(formatInt(open)) + '</span><span class="den"> / ' + esc(maxOpen === null ? "—" : formatInt(maxOpen)) + "</span></div>" +
        '<div class="kpi-sub">' + entryLine + "</div>" +
      "</article>" +
      '<article class="kpi" id="kpi-pnl">' +
        '<div class="kpi-label">Today\'s Realized P&amp;L</div>' +
        '<div class="kpi-value ' + pnlClass(realized) + '">' + esc(formatUsd(realized, true)) + "</div>" +
        '<div class="meter ' + meterClass + '" role="meter" aria-label="Daily loss cap" aria-valuemin="0" aria-valuemax="' + esc(String(capN)) + '" aria-valuenow="' + esc(String(used)) + '"><span style="width:' + usedPct.toFixed(1) + '%"></span></div>' +
        '<div class="kpi-sub">' + esc(formatUsd(used)) + " / " + esc(formatCap(capN)) + " daily loss</div>" +
        (unreal ? '<div class="kpi-sub">Unrealized ' + esc(formatUsd(unreal, true)) + "</div>" : "") +
      "</article>" +
      '<article class="kpi" id="kpi-tickets">' +
        '<div class="kpi-label">Tickets Affordable</div>' +
        '<div class="kpi-value">' + esc(formatInt(tickets)) + "</div>" +
        '<div class="kpi-sub">$' + TICKET_USD + " ticket" + (ticketSol ? " · " + esc(ticketSol.toLocaleString("en-US", { maximumFractionDigits: 3 })) + " SOL" : "") + "</div>" +
        '<div class="kpi-sub">' + esc(reserve.toLocaleString("en-US", { maximumFractionDigits: 3 })) + " SOL fee reserve</div>" +
      "</article>" +
      '<article class="kpi" id="kpi-rpc">' +
        '<div class="kpi-label">RPC Pool</div>' +
        '<div class="kpi-value">' + (endpoints.length ? esc(healthy + "/" + endpoints.length) : "—") + "</div>" +
        '<div class="kpi-sub host">' + esc(primary) + "</div>" +
        '<div class="kpi-sub">' + (endpoints.length ? esc(String(healthy)) + " healthy · " : "") + "slot " + esc(formatInt(slot)) + "</div>" +
      "</article>" +
    "</section>"
  );
}

function renderPositions(snap) {
  const rows = snap.openPositions;
  let body;
  if (!rows.length) {
    body = '<div class="empty" id="positions-empty"><span class="dot" aria-hidden="true"></span><p>Scanning for setups — no open positions</p></div>';
  } else {
    const trs = rows.map((row) => {
      const entry = pick(row, ["entry", "entryUsd", "entryPrice", "entrySol"]);
      const current = pick(row, ["current", "currentUsd", "mark", "price"]);
      const pnlPct = toNum(pick(row, ["pnlPct", "pnlPercent", "unrealizedPct"]));
      const pnlUsd = toNum(pick(row, ["pnlUsd", "unrealizedUsd", "pnl"]));
      const held = formatHeld(pick(row, ["held", "heldFor", "hold", "age"]));
      const next = pick(row, ["nextExit", "next", "exitPlan"]) || "—";
      return (
        "<tr>" +
          "<td>" + symbolCell(row) + "</td>" +
          '<td class="num">' + esc(formatPx(entry)) + "</td>" +
          '<td class="num">' + esc(formatPx(current)) + "</td>" +
          '<td class="num ' + pnlClass(pnlPct) + '">' + esc(formatPct(pnlPct, true)) + "</td>" +
          '<td class="num ' + pnlClass(pnlUsd) + '">' + esc(formatUsd(pnlUsd, true)) + "</td>" +
          "<td>" + esc(held) + "</td>" +
          "<td>" + esc(next) + "</td>" +
        "</tr>"
      );
    }).join("");
    body =
      '<div class="table-scroll"><table class="grid">' +
        "<thead><tr>" +
          "<th>Symbol</th><th class=\"num\">Entry</th><th class=\"num\">Current</th>" +
          "<th class=\"num\">P&amp;L %</th><th class=\"num\">P&amp;L $</th><th>Held</th><th>Next Exit</th>" +
        "</tr></thead><tbody>" + trs + "</tbody></table></div>";
  }
  return (
    '<section class="card" id="positions">' +
      '<div class="card-h"><h2>Open Positions</h2><span class="meta">' + esc(String(rows.length)) + " open</span></div>" +
      body +
    "</section>"
  );
}

function renderClosed(snap) {
  const rows = snap.closedTrades;
  if (!rows.length) return "";
  const trs = rows.map((row) => {
    const when = pick(row, ["closedIst", "timeIst", "closed", "exitTime"]) || "—";
    const entry = pick(row, ["entry", "entryUsd", "entryPrice"]);
    const exit = pick(row, ["exit", "exitUsd", "exitPrice"]);
    const pnlPct = toNum(pick(row, ["pnlPct", "pnlPercent"]));
    const pnlUsd = toNum(pick(row, ["pnlUsd", "pnl"]));
    const held = formatHeld(pick(row, ["held", "heldFor", "hold"]));
    const reason = humanize(pick(row, ["reason", "exitReason"]) || "—");
    return (
      "<tr>" +
        "<td>" + symbolCell(row) + "</td>" +
        "<td>" + esc(when) + "</td>" +
        '<td class="num">' + esc(formatPx(entry)) + "</td>" +
        '<td class="num">' + esc(formatPx(exit)) + "</td>" +
        '<td class="num ' + pnlClass(pnlPct) + '">' + esc(formatPct(pnlPct, true)) + "</td>" +
        '<td class="num ' + pnlClass(pnlUsd) + '">' + esc(formatUsd(pnlUsd, true)) + "</td>" +
        "<td>" + esc(held) + "</td>" +
        "<td>" + esc(reason) + "</td>" +
      "</tr>"
    );
  }).join("");
  return (
    '<section class="card" id="closed">' +
      '<div class="card-h"><h2>Closed Trades</h2><span class="meta">' + esc(String(rows.length)) + "</span></div>" +
      '<div class="table-scroll"><table class="grid">' +
        "<thead><tr>" +
          "<th>Symbol</th><th>Closed</th><th class=\"num\">Entry</th><th class=\"num\">Exit</th>" +
          "<th class=\"num\">P&amp;L %</th><th class=\"num\">P&amp;L $</th><th>Held</th><th>Reason</th>" +
        "</tr></thead><tbody>" + trs + "</tbody></table></div>" +
    "</section>"
  );
}

function checkMatches(check, filter) {
  if (filter === "all") return true;
  return String(check.mode || "").toLowerCase() === filter;
}

function renderChecks(snap) {
  const checks = snap.checks;
  const counts = { all: checks.length, live: 0, paper: 0 };
  checks.forEach((c) => {
    const mode = String(c.mode || "").toLowerCase();
    if (mode === "live" || mode === "paper") counts[mode] += 1;
  });
  const passed = checks.filter((c) => {
    const v = String(c.verdict || "").toUpperCase();
    return v === "BUY" || v === "PASS";
  }).length;
  const visible = checks.filter((c) => checkMatches(c, state.filter));
  const pills = [
    ["all", "All", counts.all],
    ["live", "Live", counts.live],
    ["paper", "Paper", counts.paper],
  ].map(([id, label, count]) => {
    const pressed = state.filter === id ? "true" : "false";
    return '<button class="chip" type="button" data-filter="' + id + '" aria-pressed="' + pressed + '">' + label + " " + count + "</button>";
  }).join("");

  let table;
  if (!checks.length) {
    table = '<p class="filter-empty">No scanner checks in this snapshot.</p>';
  } else if (!visible.length) {
    table = '<p class="filter-empty">No ' + esc(state.filter) + " checks in this snapshot.</p>";
  } else {
    const trs = visible.map((c) => {
      const liq = toNum(c.liqUsd);
      const age = toNum(c.ageMin);
      const lp = toNum(c.lpLockedPct);
      const top = toNum(c.top10Pct);
      const ins = toNum(c.insiders);
      const graph = toNum(c.graphInsiders);
      const insMain = ins === null || ins < 0 ? "—" : formatInt(ins);
      const graphHtml = graph !== null && graph >= 0 ? '<span class="subnum">graph ' + esc(formatInt(graph)) + "</span>" : "";
      const reasonRaw = c.reason || "";
      const reasonCls = String(reasonRaw).toLowerCase() === "passed" ? "reason good" : "reason";
      return (
        "<tr>" +
          "<td>" + esc(c.timeIst || "—") + "</td>" +
          "<td>" + modeBadge(c.mode) + "</td>" +
          "<td>" + symbolCell(c) + "</td>" +
          "<td>" + verdictBadge(c.verdict) + "</td>" +
          '<td class="' + reasonCls + '" title="' + esc(reasonRaw) + '">' + esc(humanize(reasonRaw)) + "</td>" +
          '<td class="num ' + breach(liq, liq !== null && liq < GATES.minLiq) + '" title="' + esc(formatFullUsd(liq)) + '">' + esc(formatCompactUsd(liq)) + "</td>" +
          '<td class="num ' + breach(age, age !== null && (age < GATES.minAge || age > GATES.maxAge)) + '" title="' + esc(age === null ? "" : age + " min") + '">' + esc(formatAge(age)) + "</td>" +
          '<td class="num ' + breach(lp, lp !== null && lp < GATES.minLp) + '">' + esc(formatPctPlain(lp)) + "</td>" +
          '<td class="num ' + breach(top, top !== null && top > GATES.maxTop10) + '">' + esc(formatPctPlain(top)) + "</td>" +
          '<td class="num ' + breach(ins, (ins !== null && ins > GATES.maxInsiders) || (graph !== null && graph >= 0 && graph > GATES.maxGraph)) + '"><div class="stacknum"><span>' + esc(insMain) + "</span>" + graphHtml + "</div></td>" +
        "</tr>"
      );
    }).join("");
    table =
      '<div class="table-scroll"><table class="grid scanner">' +
        "<thead><tr>" +
          "<th>Time (IST)</th><th>Mode</th><th>Symbol</th><th>Verdict</th><th>Reason</th>" +
          '<th class="num">Liquidity</th><th class="num">Age</th><th class="num">LP lock %</th>' +
          '<th class="num">Top-10 %</th><th class="num">Insiders</th>' +
        "</tr></thead><tbody>" + trs + "</tbody></table></div>";
  }

  const note = snap.scannerNote
    ? '<p class="note">' + esc(snap.scannerNote) + "</p>"
    : "";

  return (
    '<section class="card" id="scanner">' +
      '<div class="card-h"><h2>Scanner Door Checks</h2><span class="meta">' + esc(String(passed)) + " of " + esc(String(checks.length)) + " passed</span></div>" +
      note +
      '<div class="filters" role="toolbar" aria-label="Filter checks">' + pills + "</div>" +
      table +
    "</section>"
  );
}

function renderRules() {
  const tabs = [
    ["entry", "Entry Gates"],
    ["exit", "Exit Tripwires"],
    ["risk", "Risk & Execution"],
  ].map(([id, label]) => {
    const selected = state.tab === id ? "true" : "false";
    return '<button class="tab" type="button" role="tab" data-tab="' + id + '" id="tab-' + id + '" aria-selected="' + selected + '" aria-controls="rule-panel">' + label + "</button>";
  }).join("");
  const groups = (RULES[state.tab] || []).map((group) => {
    const items = group.items.map((item) =>
      '<div class="rule"><div class="rule-top"><span class="rule-label">' + esc(item.label) + '</span><span class="rule-value">' + esc(item.value) + "</span></div>" +
      (item.note ? '<p class="rule-note">' + esc(item.note) + "</p>" : "") +
      "</div>"
    ).join("");
    return '<div><h3 class="group-label">' + esc(group.group) + "</h3>" + items + "</div>";
  }).join("");
  return (
    '<section class="card" id="rules">' +
      '<div class="card-h"><h2>Active Rules</h2><span class="meta">Desk config</span></div>' +
      '<div class="tabs" role="tablist">' + tabs + "</div>" +
      '<div class="rules" id="rule-panel" role="tabpanel" aria-labelledby="tab-' + esc(state.tab) + '">' + groups + "</div>" +
    "</section>"
  );
}

function renderRpc(snap) {
  const endpoints = Array.isArray(snap.rpc.endpoints) ? snap.rpc.endpoints : [];
  const healthy = endpoints.filter((ep) => ep && !ep.cooling).length;
  const slot = snap.rpc.slot;
  let body;
  if (!endpoints.length) {
    body = '<p class="filter-empty">No RPC endpoints in this snapshot.</p>';
  } else {
    const trs = endpoints.map((ep) => {
      const host = ep.host || "—";
      const primary = host && snap.rpc.primary && host === snap.rpc.primary;
      const latency = toNum(ep.latencyMs);
      let status = "Ready";
      let statusCls = "status-wait";
      if (ep.cooling) {
        status = "Cooling";
        statusCls = "status-cool";
      } else if (latency !== null && latency >= 0) {
        status = "Healthy";
        statusCls = "status-ok";
      }
      const slow = latency !== null && latency >= 1000 ? " warn" : "";
      return (
        "<tr>" +
          '<td class="host' + (primary ? " primary" : "") + '">' + esc(host) + "</td>" +
          "<td>" + esc(ep.role || "—") + "</td>" +
          '<td class="' + statusCls + '">' + status + "</td>" +
          '<td class="num' + (slow ? " breach" : "") + '">' + esc(formatLatency(latency)) + "</td>" +
        "</tr>"
      );
    }).join("");
    body =
      '<div class="table-scroll"><table class="grid rpc">' +
        "<thead><tr><th>Host</th><th>Role</th><th>Status</th><th class=\"num\">Latency</th></tr></thead>" +
        "<tbody>" + trs + "</tbody></table></div>";
  }
  return (
    '<section class="card" id="rpc">' +
      '<div class="card-h"><h2>RPC Pool</h2><span class="meta">' + esc(healthy + "/" + endpoints.length) + " ready · slot " + esc(formatInt(slot)) + "</span></div>" +
      body +
    "</section>"
  );
}

function renderEvents(snap) {
  const events = snap.events;
  let body;
  if (!events.length) {
    body = '<p class="filter-empty">No desk events in this snapshot.</p>';
  } else {
    body = '<ol class="log">' + events.map((ev) => {
      const tone = toneName(ev.tone);
      return (
        "<li>" +
          "<time>" + esc(ev.timeIst || "—") + "</time>" +
          '<span class="tone ' + tone + '" aria-hidden="true"></span>' +
          "<p>" + esc(ev.message || "") + "</p>" +
        "</li>"
      );
    }).join("") + "</ol>";
  }
  return (
    '<section class="card" id="events">' +
      '<div class="card-h"><h2>Desk Event Log</h2><span class="meta">Newest first</span></div>' +
      body +
    "</section>"
  );
}

function renderMain(snap) {
  return (
    renderNotice(snap) +
    renderKpis(snap) +
    renderPositions(snap) +
    renderClosed(snap) +
    renderChecks(snap) +
    '<div class="split"><div class="col">' + renderRules() + "</div><div class=\"col\">" +
      renderRpc(snap) + renderEvents(snap) +
    "</div></div>"
  );
}

function render() {
  const main = $("main");
  const scrolls = main
    ? Array.from(main.querySelectorAll(".table-scroll, .log")).map((el) => ({ x: el.scrollLeft, y: el.scrollTop }))
    : [];
  const active = document.activeElement;
  const focusKey = active && active.dataset ? (active.dataset.filter || active.dataset.tab || "") : "";

  renderHeader(state.snap);
  updateSyncNote();
  if (!main) return;

  if (!state.snap) {
    main.innerHTML = state.snapError
      ? '<div class="banner bad" role="alert"><span class="mark-dot"></span><div><strong class="lead">Snapshot unavailable</strong><p>' + esc(state.snapError) + "</p></div></div>"
      : '<p class="loading">Loading desk…</p>';
    return;
  }

  main.innerHTML = renderMain(state.snap);
  const nextScrolls = main.querySelectorAll(".table-scroll, .log");
  nextScrolls.forEach((el, i) => {
    if (!scrolls[i]) return;
    el.scrollLeft = scrolls[i].x;
    el.scrollTop = scrolls[i].y;
  });
  if (focusKey && document.activeElement === document.body) {
    const again = main.querySelector('[data-filter="' + focusKey + '"], [data-tab="' + focusKey + '"]');
    if (again) again.focus();
  }
}

async function refresh() {
  const id = ++gen;
  setBusy(true);
  try {
    const addr = walletAddress(state.snap);
    const chainP = refreshChain(addr);
    let snapResult;
    try {
      snapResult = { ok: true, snap: await loadSnapshot() };
    } catch (err) {
      snapResult = { ok: false };
    }
    await chainP;
    if (id !== gen) return;
    if (snapResult.ok) {
      state.snap = snapResult.snap;
      state.snapAt = Date.now();
      state.snapError = "";
      const next = walletAddress(state.snap);
      if (next !== addr) await refreshChain(next);
    } else if (state.snap) {
      state.snapError = "Snapshot refresh failed. Showing the last copy.";
    } else {
      state.snapError = "The desk snapshot didn’t load. Use Refresh to try again.";
    }
    if (id !== gen) return;
    render();
  } catch (err) {
    if (id !== gen) return;
    if (!state.snap) state.snapError = "The desk snapshot didn’t load. Use Refresh to try again.";
    else if (!state.snapError) state.snapError = "Snapshot refresh failed. Showing the last copy.";
    render();
  } finally {
    if (id === gen) {
      setBusy(false);
      startPoll();
    }
  }
}

function startPoll() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(() => {
    if (!document.hidden) refresh();
  }, POLL_MS);
}

function setTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", theme === "light" ? "#eef1f4" : "#07090d");
  try { localStorage.setItem("soldesk-theme", theme); } catch (err) { /* private mode */ }
}

function init() {
  document.addEventListener("click", (event) => {
    const filter = event.target.closest("[data-filter]");
    if (filter && state.snap) {
      state.filter = filter.dataset.filter;
      render();
      return;
    }
    const tab = event.target.closest("[data-tab]");
    if (tab && state.snap) {
      state.tab = tab.dataset.tab;
      render();
    }
  });

  const refreshBtn = $("refresh");
  if (refreshBtn) refreshBtn.addEventListener("click", () => refresh());

  const themeBtn = $("theme");
  if (themeBtn) {
    themeBtn.addEventListener("click", () => {
      const current = document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
      setTheme(current === "light" ? "dark" : "light");
    });
  }

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return;
    if (!state.snapAt || Date.now() - state.snapAt >= POLL_MS) refresh();
  });

  setInterval(updateSyncNote, 5000);
  refresh();
}

init();

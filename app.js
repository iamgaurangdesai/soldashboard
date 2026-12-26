"use strict";

/* Public read-only desk. No keys, no signing, no authenticated RPC URLs.
   Candles and the wallet balance come from public endpoints.
   A feed that does not answer stays empty — nothing here synthesizes prices, trades, or P&L. */

const PUBLIC_WALLET = "3BtuzxG9dAc4p45zUE9Zhh4nNu6JdcFGzno3kfRSp1r5";
const SOL_MINT = "So11111111111111111111111111111111111111112";
const TICKET_USD = 25;
const FEE_RESERVE_DEFAULT = 0.03;
const POLL_MS = 60000;
const REQUEST_MS = 8000;
// Start the next 1m candle feed if the current one has not succeeded yet.
// If a later feed answers first, wait briefly so an earlier host can still win.
// CoinGecko stays a last fallback so a slow higher-priority host cannot paint 30m bars.
const CANDLE_HEDGE_MS = 400;
const CANDLE_GRACE_MS = 200;

const BALANCE_RPCS = [
  "https://solana-rpc.publicnode.com",
  "https://api.mainnet-beta.solana.com",
];

const CANDLE_FEEDS = [
  // Binance's public market-data host. api.binance.com is often geo-blocked (HTTP 451)
  // and then the browser logs a CORS error, so the open data mirror is first.
  // The spot host is still attempted when the mirror does not answer.
  { id: "binance", url: "https://data-api.binance.vision/api/v3/klines?symbol=SOLUSDT&interval=1m&limit=60" },
  { id: "binance", url: "https://api.binance.com/api/v3/klines?symbol=SOLUSDT&interval=1m&limit=60" },
  { id: "kraken", url: "https://api.kraken.com/0/public/OHLC?pair=SOLUSD&interval=1" },
  { id: "coingecko", url: "https://api.coingecko.com/api/v3/coins/solana/ohlc?vs_currency=usd&days=1" },
];

const MODULES = [
  { id: "SCANNER", code: "SC", icon: "radar", color: "#00E5FF", ink: "#041014", blurb: "Pair discovery" },
  { id: "RUGCHECK", code: "RG", icon: "shield", color: "#FF2BD6", ink: "#ffffff", blurb: "Score gate" },
  { id: "LP LOCK", code: "LK", icon: "lock", color: "#FFB020", ink: "#1a1000", blurb: "Lock check" },
  { id: "TOP-10", code: "10", icon: "bars", color: "#7C5CFF", ink: "#ffffff", blurb: "Holder cap" },
  { id: "DEV", code: "DV", icon: "user", color: "#FFE14A", ink: "#1a1400", blurb: "Creator wallet" },
  { id: "INSIDERS", code: "IN", icon: "eye", color: "#FF4D6D", ink: "#ffffff", blurb: "Insider graph" },
  { id: "HONEYPOT", code: "HP", icon: "hex", color: "#39FF14", ink: "#041404", blurb: "Round-trip quote" },
  { id: "LIQUIDITY", code: "LQ", icon: "waves", color: "#19F0FF", ink: "#041014", blurb: "Pool depth" },
  { id: "EXIT", code: "EX", icon: "exit", color: "#FF6A00", ink: "#1a0c00", blurb: "Tripwires" },
  { id: "EXEC", code: "XC", icon: "bolt", color: "#2962FF", ink: "#ffffff", blurb: "Live routing" },
];

const TX_CYCLE = [
  { name: "SCANNER", module: 0 },
  { name: "RUGCHECK", module: 1 },
  { name: "LP LOCK", module: 2 },
  { name: "HONEYPOT", module: 6 },
  { name: "EXIT WATCH", module: 8 },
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

const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const state = {
  snap: null,
  snapAt: 0,
  snapError: "",
  busy: false,
  filter: "all",
  tab: "entry",
  chain: { sol: null, price: null, balanceOk: false, priceOk: false, host: "", at: 0 },
  candles: [],
  candleMeta: null,
  candleError: "",
  candleStale: false,
  focus: null,
  tape: "desk",
  pointer: null,
  tipKey: "",
  chartHover: null,
};

let gen = 0;
let pollTimer = 0;
let wheelRAF = 0;
let txStep = 0;
let lastBeamSlot = -1;
let wheelHits = [];
let sparks = [];

const $ = (id) => document.getElementById(id);

function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function setText(id, text) {
  const el = $(id);
  if (el) el.textContent = text;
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

function formatSolFixed(value, digits) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  return n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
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
  return n.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 }) + "%";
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

function formatAxis(n) {
  if (!Number.isFinite(n)) return "—";
  const abs = Math.abs(n);
  if (abs >= 1000) return n.toLocaleString("en-US", { maximumFractionDigits: 1 });
  if (abs >= 1) return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (abs >= 0.01) return n.toLocaleString("en-US", { minimumFractionDigits: 4, maximumFractionDigits: 4 });
  return n.toPrecision(4);
}

function formatCompact(n) {
  const abs = Math.abs(n);
  if (abs >= 1e6) return (n / 1e6).toFixed(2) + "M";
  if (abs >= 1e3) return (n / 1e3).toFixed(1) + "k";
  return n.toFixed(abs >= 100 ? 0 : 2);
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

function parseClock(label) {
  const m = String(label || "").trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?/i);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2]);
  const sec = m[3] ? Number(m[3]) : 0;
  const ap = (m[4] || "").toUpperCase();
  if (ap === "PM" && h < 12) h += 12;
  if (ap === "AM" && h === 12) h = 0;
  if (h > 23 || min > 59) return null;
  return h * 3600 + min * 60 + sec;
}

function clockLabel(label) {
  const t = parseClock(label);
  if (t == null) return String(label || "—");
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  return String(h).padStart(2, "0") + ":" + String(m).padStart(2, "0");
}

function formatIstClock(ts) {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Kolkata",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(ts));
  } catch (err) {
    return "";
  }
}

function checkKey(c) {
  if (!c) return "";
  return [c.timeIst, c.mode, c.symbol, c.verdict, c.reason].join("|");
}

function latestCheck(snap) {
  let best = null;
  let bestT = -1;
  snap.checks.forEach((c) => {
    const t = parseClock(c.timeIst);
    const score = t == null ? -1 : t;
    if (!best || score > bestT) {
      best = c;
      bestT = score;
    }
  });
  return best;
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
  return snap ? toNum(snap.wallet.sol) : null;
}

function displayedPrice(snap) {
  if (state.chain.priceOk && Number.isFinite(state.chain.price)) return state.chain.price;
  return snap ? toNum(snap.wallet.solPriceUsd) : null;
}

function displayedUsd(snap, sol, price) {
  if (Number.isFinite(sol) && Number.isFinite(price)) return sol * price;
  return snap ? toNum(snap.wallet.usd) : null;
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

async function fetchWithTimeout(url, options, abortSignal) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_MS);
  const onAbort = () => ctrl.abort();
  if (abortSignal) {
    if (abortSignal.aborted) ctrl.abort();
    else abortSignal.addEventListener("abort", onAbort);
  }
  try {
    return await fetch(url, Object.assign({}, options, { signal: ctrl.signal, cache: "no-store" }));
  } finally {
    clearTimeout(timer);
    if (abortSignal) abortSignal.removeEventListener("abort", onAbort);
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
      const res = await fetchWithTimeout("https://lite-api.jup.ag/price/v3?ids=" + SOL_MINT);
      if (!res.ok) throw new Error("jup " + res.status);
      const json = await res.json();
      const row = json[SOL_MINT] || (json.data && json.data[SOL_MINT]);
      const n = Number(row && (row.usdPrice != null ? row.usdPrice : row.price));
      if (!(n > 0)) throw new Error("jup shape");
      return n;
    },
    async function coingecko() {
      const res = await fetchWithTimeout("https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd");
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

function validCandle(c) {
  return c && [c.t, c.o, c.h, c.l, c.c].every(Number.isFinite)
    && c.o > 0 && c.h > 0 && c.l > 0 && c.c > 0
    && c.h + 1e-9 >= c.l && c.h + 1e-9 >= c.o && c.h + 1e-9 >= c.c
    && c.l <= c.o + 1e-9 && c.l <= c.c + 1e-9;
}

function mapCandleRows(rows, volIndex) {
  if (!Array.isArray(rows)) throw new Error("shape");
  const candles = [];
  rows.forEach((row) => {
    if (!Array.isArray(row)) return;
    const rawT = Number(row[0]);
    const c = {
      t: rawT > 1e12 ? rawT : rawT * 1000,
      o: Number(row[1]),
      h: Number(row[2]),
      l: Number(row[3]),
      c: Number(row[4]),
      v: volIndex == null ? 0 : Number(row[volIndex]) || 0,
    };
    if (validCandle(c)) candles.push(c);
  });
  candles.sort((a, b) => a.t - b.t);
  return candles.slice(-60);
}

function seriesInterval(candles) {
  if (candles.length < 2) return "SPOT";
  const deltas = [];
  for (let i = 1; i < candles.length; i++) deltas.push(candles[i].t - candles[i - 1].t);
  deltas.sort((a, b) => a - b);
  const mid = deltas[Math.floor(deltas.length / 2)];
  const min = mid / 60000;
  if (!Number.isFinite(min) || min <= 0) return "SPOT";
  if (min < 1.5) return "1m";
  if (min < 90) return Math.round(min) + "m";
  return Math.round(min / 60) + "h";
}

async function fetchOneCandleFeed(feed, abortSignal) {
  const res = await fetchWithTimeout(feed.url, undefined, abortSignal);
  if (!res.ok) throw new Error(feed.id + " " + res.status);
  const json = await res.json();
  let candles = [];
  let symbol = "SOLUSD";
  if (feed.id === "binance") {
    candles = mapCandleRows(json, 5);
    symbol = "SOLUSDT";
  } else if (feed.id === "kraken") {
    if (json.error && json.error.length) throw new Error("kraken");
    const key = Object.keys(json.result || {}).find((k) => k !== "last");
    if (!key) throw new Error("kraken shape");
    candles = mapCandleRows(json.result[key], 6);
    symbol = "SOLUSD";
  } else {
    candles = mapCandleRows(json, null);
    symbol = "SOLUSD";
  }
  if (candles.length < 2) throw new Error(feed.id + " short");
  const host = new URL(feed.url).host;
  return {
    candles,
    meta: {
      source: feed.id === "binance" ? "BINANCE" : feed.id === "kraken" ? "KRAKEN" : "COINGECKO",
      symbol,
      interval: seriesInterval(candles),
      host,
    },
  };
}

async function fetchCandles() {
  const fallbackIndex = CANDLE_FEEDS.findIndex((feed) => feed.id === "coingecko");
  const lastPrimary = fallbackIndex === -1 ? CANDLE_FEEDS.length - 1 : fallbackIndex - 1;
  const round = new AbortController();
  return await new Promise((resolve, reject) => {
    let settled = false;
    let failed = 0;
    let lastErr;
    let graceTimer = 0;
    const started = [];
    const packs = [];
    const failedAt = [];

    const bestPack = () => {
      for (let i = 0; i < CANDLE_FEEDS.length; i++) {
        if (packs[i]) return { index: i, pack: packs[i] };
      }
      return null;
    };

    const earlierOpen = (index) => {
      for (let i = 0; i < index; i++) {
        if (!failedAt[i] && !packs[i]) return true;
      }
      return false;
    };

    const stopRound = () => {
      if (graceTimer) clearTimeout(graceTimer);
      graceTimer = 0;
      round.abort();
    };

    const finish = (pack) => {
      if (settled) return;
      settled = true;
      stopRound();
      resolve(pack);
    };

    const failAll = () => {
      if (settled) return;
      settled = true;
      stopRound();
      reject(lastErr || new Error("candles unavailable"));
    };

    const consider = () => {
      if (settled) return;
      const best = bestPack();
      if (!best) {
        if (failed === CANDLE_FEEDS.length) failAll();
        return;
      }
      if (!earlierOpen(best.index)) {
        finish(best.pack);
        return;
      }
      if (!graceTimer) {
        graceTimer = setTimeout(() => {
          const held = bestPack();
          if (held) finish(held.pack);
        }, CANDLE_GRACE_MS);
      }
    };

    const startFeed = (index) => {
      if (settled || index < 0 || index >= CANDLE_FEEDS.length || started[index]) return;
      started[index] = true;
      fetchOneCandleFeed(CANDLE_FEEDS[index], round.signal).then((pack) => {
        if (settled) return;
        packs[index] = pack;
        consider();
      }).catch((err) => {
        if (settled) return;
        lastErr = err;
        failed += 1;
        failedAt[index] = true;
        if (failed === CANDLE_FEEDS.length) {
          failAll();
          return;
        }
        if (index < lastPrimary) startFeed(index + 1);
        else if (index === lastPrimary && fallbackIndex !== -1) startFeed(fallbackIndex);
        consider();
      });
      if (index === 0 && lastPrimary > 0) {
        setTimeout(() => {
          if (settled) return;
          // A hung first host should not wait on the next hop before Kraken can start.
          for (let next = 1; next <= lastPrimary; next++) startFeed(next);
        }, CANDLE_HEDGE_MS);
      }
    };

    startFeed(0);
  });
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

async function refreshCandles(genId) {
  try {
    const pack = await fetchCandles();
    if (genId !== gen) return;
    state.candles = pack.candles;
    state.candleMeta = pack.meta;
    state.candleStale = false;
    state.candleError = "";
  } catch (err) {
    if (genId !== gen) return;
    if (!state.candles.length) {
      state.candleError = "Candle feed unavailable. Public market APIs did not respond. No synthetic prices are shown.";
    } else {
      state.candleStale = true;
    }
  }
}

function setBusy(busy) {
  state.busy = busy;
  const btn = $("refresh");
  if (btn) {
    btn.classList.toggle("is-busy", busy);
    btn.setAttribute("aria-busy", busy ? "true" : "false");
  }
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
  const fresh = state.snapAt ? relTime(state.snapAt) : "";
  const snapWhen = state.snap && state.snap.updatedIst ? "snap " + state.snap.updatedIst : "";
  note.textContent = [fresh, snapWhen].filter(Boolean).join(" · ");
}

function tickClock() {
  const now = new Date();
  const opt = { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false };
  let ist = "—";
  let utc = "—";
  try {
    ist = new Intl.DateTimeFormat("en-GB", Object.assign({ timeZone: "Asia/Kolkata" }, opt)).format(now);
    utc = new Intl.DateTimeFormat("en-GB", Object.assign({ timeZone: "UTC" }, opt)).format(now);
  } catch (err) {
    ist = now.toISOString().slice(11, 19);
    utc = ist;
  }
  setText("clock", ist + " IST  ·  " + utc + " UTC");
}

function paintBalance(snap) {
  const tag = $("live-tag");
  const usdEl = $("bal-usd");
  const sub = $("bal-sub");
  const sol = displayedSol(snap);
  const price = displayedPrice(snap);
  const usd = displayedUsd(snap, sol, price);
  const live = state.chain.balanceOk;
  if (tag) {
    tag.textContent = live ? "LIVE ON-CHAIN" : snap ? "SNAPSHOT" : "—";
    tag.className = "live-tag" + (live ? "" : " is-stale");
    const priceSrc = state.chain.priceOk ? "Jupiter or CoinGecko" : "the snapshot";
    const balSrc = live ? (state.chain.host || "public RPC") : "the snapshot";
    tag.title = "SOL balance from " + balSrc + ". USD price from " + priceSrc + ".";
  }
  if (usdEl) {
    usdEl.textContent = formatUsd(usd);
    usdEl.title = tag ? tag.title : "";
  }
  setText("sol-px", Number.isFinite(price) ? formatUsd(price) : "$—");
  if (!sub) return;
  if (!snap) {
    sub.textContent = "—";
    return;
  }
  const open = snap.openPositions.length;
  const realized = toNum(snap.pnl.realizedTodayUsd) || 0;
  const solTxt = Number.isFinite(sol) ? formatSolFixed(sol, 4) : "—";
  let line = solTxt + " SOL · $" + TICKET_USD + "/ticket · " + open + " open · " + formatUsd(realized) + " today";
  const unreal = toNum(snap.pnl.unrealizedUsd);
  if (unreal) line += " · unrealized " + formatUsd(unreal, true);
  sub.textContent = line;
  sub.title = Number.isFinite(sol) ? sol.toFixed(6) + " SOL" : "";
}

function paintChrome(snap) {
  const loop = (snap && snap.loop) || {};
  const pill = loopStatus(loop);
  const loopPill = $("loop-pill");
  if (loopPill) loopPill.className = "pill " + (snap ? pill.key : "stop");
  setText("loop-label", snap ? pill.label : "Loop");
  const spin = $("verdict-spin");
  if (spin) spin.className = "spin " + (!snap ? "idle" : pill.key === "run" ? "live" : pill.key === "kill" ? "kill" : "idle");
  const spinLabel = loop.liveMode === false ? "Paper" : !snap ? "Live" : pill.key === "run" ? "Live" : pill.label;
  setText("spin-label", spinLabel);
  const addr = walletAddress(snap);
  const href = "https://solscan.io/account/" + addr;
  const link = $("solscan");
  if (link) link.href = href;
  const foot = $("foot-wallet");
  if (foot) {
    foot.href = href;
    foot.textContent = shortAddr(addr) + " on Solscan";
  }
  paintBalance(snap);
  updateSyncNote();
}

function paintStats(snap) {
  const checks = snap.checks;
  const passed = checks.filter((c) => {
    const v = String(c.verdict || "").toUpperCase();
    return v === "BUY" || v === "PASS";
  }).length;
  const blocked = checks.length - passed;
  const open = snap.openPositions.length;
  const endpoints = snap.rpc.endpoints || [];
  const healthy = endpoints.filter((ep) => ep && !ep.cooling).length;
  setText("st-scanned", formatInt(checks.length));
  setText("st-passed", formatInt(passed));
  const passedEl = $("st-passed");
  if (passedEl) passedEl.className = "stat-v" + (passed > 0 ? " ok" : "");
  setText("st-blocked", formatInt(blocked));
  const blockedEl = $("st-blocked");
  if (blockedEl) blockedEl.className = "stat-v" + (blocked > 0 ? " bad" : "");
  setText("st-open", formatInt(open));
  const openEl = $("st-open");
  if (openEl) openEl.className = "stat-v" + (open > 0 ? " hot" : "");
  const rpc = $("st-rpc");
  if (rpc) {
    rpc.textContent = endpoints.length ? healthy + "/" + endpoints.length : "—";
    rpc.className = "stat-v " + (!endpoints.length ? "" : healthy === endpoints.length ? "ok" : healthy === 0 ? "bad" : "");
  }
  const primary = endpoints.find((ep) => ep.host && ep.host === snap.rpc.primary);
  const lat = primary ? toNum(primary.latencyMs) : null;
  setText("st-rpc-sub", lat != null && lat >= 0 ? formatLatency(lat) : "");
  const alt = $("wheel-alt");
  if (alt) {
    const tokens = checks.slice(0, 12).map((c) => "$" + (c.symbol || "?") + " " + (c.verdict || "")).join(", ");
    alt.textContent = "Grok Wheel. Modules: " + MODULES.map((m) => m.id).join(", ") + ". Scanned tokens: " + (tokens || "none") + ".";
  }
}

function renderOnePosition(row) {
  const entry = pick(row, ["entry", "entryUsd", "entryPrice", "entrySol"]);
  const current = pick(row, ["current", "currentUsd", "mark", "price"]);
  const pnlPct = toNum(pick(row, ["pnlPct", "pnlPercent", "unrealizedPct"]));
  const pnlUsd = toNum(pick(row, ["pnlUsd", "unrealizedUsd", "pnl"]));
  const held = formatHeld(pick(row, ["held", "heldFor", "hold", "age"]));
  const next = pick(row, ["nextExit", "next", "exitPlan"]) || "—";
  let bar = "";
  if (pnlPct != null) {
    const clamped = Math.max(-30, Math.min(80, pnlPct));
    const width = ((clamped + 30) / 110) * 100;
    bar = '<div class="bar" role="meter" aria-label="Unrealized result between the −30% stop and the +80% take-profit" aria-valuemin="-30" aria-valuemax="80" aria-valuenow="' + esc(String(pnlPct)) + '"><span style="width:' + width.toFixed(1) + '%"></span></div>' +
      '<div class="bar-scale"><span>−30% stop</span><span>+80% take</span></div>';
  }
  const pnlTxt = esc(formatPct(pnlPct, true)) + (pnlUsd == null ? "" : " · " + esc(formatUsd(pnlUsd, true)));
  return '<div class="pos-one"><div class="pos-sym">' + symbolCell(row) + "</div>" +
    '<div class="pos-grid">' +
      '<span class="k">Entry</span><span class="mono">' + esc(formatPx(entry)) + "</span>" +
      '<span class="k">Now</span><span class="mono ' + pnlClass(pnlPct) + '">' + esc(formatPx(current)) + "</span>" +
      '<span class="k">P&amp;L</span><span class="mono ' + pnlClass(pnlPct) + '">' + pnlTxt + "</span>" +
      '<span class="k">Held</span><span>' + esc(held) + "</span>" +
      '<span class="k">Next exit</span><span>' + esc(next) + "</span>" +
    "</div>" + bar + "</div>";
}

function paintVerdict(snap) {
  const check = latestCheck(snap);
  const badge = $("verdict-badge");
  const raw = check ? String(check.verdict || "").toUpperCase() : "";
  let cls = "scanning";
  let label = "SCANNING";
  if (!check) {
    cls = "scanning";
    label = "SCANNING";
  } else if (raw === "BUY" || raw === "PASS") {
    cls = "buy";
    label = raw;
  } else if (raw === "SELL") {
    cls = "sell";
    label = "SELL";
  } else if (raw === "SKIP" || raw === "REJECT" || raw === "BLOCK" || raw === "FAIL") {
    cls = "block";
    label = "BLOCK";
  } else if (raw) {
    cls = "scanning";
    label = raw;
  }
  if (badge) {
    badge.className = "verdict " + cls;
    badge.textContent = label;
  }
  const sym = check ? pick(check, ["symbol", "ticker", "name"]) || "—" : "—";
  setText("verdict-ticker", check ? "$" + String(sym).toUpperCase() : "—");
  const sub = [];
  if (check) {
    if (label !== raw && raw) sub.push(raw);
    if (check.reason) sub.push(humanize(check.reason));
    if (check.timeIst) sub.push(check.timeIst + " IST");
    if (check.mode) sub.push(String(check.mode));
  } else {
    sub.push(snap.loop && snap.loop.running ? "Waiting for the next door check" : "Loop is stopped");
  }
  setText("verdict-sub", sub.join(" · "));
  const note = $("verdict-note");
  if (note) {
    const lead = String((snap.notice && snap.notice.lead) || "").trim();
    note.textContent = lead;
    note.hidden = !lead;
  }
  const card = $("positions");
  const body = $("position-body");
  const rows = snap.openPositions;
  if (card) card.classList.toggle("hot", rows.length > 0);
  if (body) {
    body.innerHTML = rows.length
      ? rows.map(renderOnePosition).join("")
      : '<p class="flat-msg">Flat — waiting for setups...</p>';
  }

  const sol = displayedSol(snap);
  const price = displayedPrice(snap);
  const open = rows.length;
  const maxOpen = toNum(snap.limits.maxOpen);
  const entries = toNum(snap.limits.entriesToday);
  const maxEntries = toNum(snap.limits.maxEntriesPerDay);
  const used = toNum(snap.pnl.dailyLossUsedUsd) || 0;
  const cap = toNum(snap.pnl.dailyLossCapUsd);
  const capN = cap === null ? 50 : cap;
  const tickets = ticketCount(snap, sol, price);
  const primary = snap.rpc.primary || "—";
  const pill = loopStatus(snap.loop || {});
  setText("m-tickets", formatInt(tickets));
  setText("m-loss", formatUsd(used) + " / " + formatCap(capN));
  setText("m-open", formatInt(open) + " / " + (maxOpen === null ? "—" : formatInt(maxOpen)));
  setText("m-entries", (entries === null ? "—" : formatInt(entries)) + " / " + (maxEntries === null ? "—" : formatInt(maxEntries)));
  const rpcEl = $("m-rpc");
  if (rpcEl) {
    rpcEl.textContent = primary;
    rpcEl.title = primary;
  }
  const loopEl = $("m-loop");
  if (loopEl) {
    loopEl.textContent = pill.label;
    loopEl.className = "loop-" + pill.key;
  }
}

function buildLog(snap) {
  const rows = [];
  snap.checks.forEach((c) => {
    const verdict = String(c.verdict || "").toUpperCase();
    let tag = "EVAL";
    if (verdict === "BUY" || verdict === "PASS") tag = "BUY";
    else if (verdict === "SELL") tag = "SELL";
    else if (verdict === "SKIP" || verdict === "REJECT" || verdict === "BLOCK" || verdict === "FAIL") tag = "BLOCK";
    const sym = pick(c, ["symbol", "ticker", "name"]) || "—";
    const bits = ["$" + String(sym).toUpperCase()];
    if (c.mode) bits.push(String(c.mode).toLowerCase());
    const reason = humanize(c.reason || "");
    if (reason && reason !== "—") bits.push(reason);
    const liq = toNum(c.liqUsd);
    if (liq !== null) bits.push("liq " + formatCompactUsd(liq));
    rows.push({
      t: parseClock(c.timeIst),
      time: clockLabel(c.timeIst),
      rawTime: c.timeIst || "—",
      tag,
      msg: bits.join(" · "),
    });
  });
  snap.events.forEach((ev) => {
    const tone = toneName(ev.tone);
    const tag = tone === "ok" ? "OK" : tone === "warn" || tone === "bad" ? "WARN" : "EVAL";
    rows.push({
      t: parseClock(ev.timeIst),
      time: clockLabel(ev.timeIst),
      rawTime: ev.timeIst || "—",
      tag,
      msg: ev.message || "",
    });
  });
  rows.sort((a, b) => {
    if (a.t == null && b.t == null) return 0;
    if (a.t == null) return 1;
    if (b.t == null) return -1;
    return b.t - a.t;
  });
  return rows;
}

function paintLog(snap) {
  const el = $("log");
  if (!el) return;
  const top = el.scrollTop;
  const rows = buildLog(snap);
  setText("log-count", rows.length + (rows.length === 1 ? " line" : " lines"));
  if (!rows.length) {
    el.innerHTML = '<div class="tail-row"><span class="tail-msg">No desk events in this snapshot.</span></div>';
    return;
  }
  el.innerHTML = rows.map((row, i) => {
    const opacity = rows.length <= 1 ? 1 : 1 - (i / (rows.length - 1)) * 0.55;
    return '<div class="tail-row" style="opacity:' + opacity.toFixed(3) + '" title="' + esc(row.rawTime + " · " + row.msg) + '">' +
      "<time>" + esc(row.time) + "</time>" +
      '<span class="tag ' + esc(row.tag.toLowerCase()) + '">' + esc(row.tag) + "</span>" +
      '<span class="tail-msg">' + esc(row.msg) + "</span></div>";
  }).join("");
  el.scrollTop = top;
}

function renderNotice(snap) {
  const text = String((snap.notice && snap.notice.text) || "").trim();
  if (!text) return "";
  const tone = toneName(snap.notice.tone);
  const lead = String(snap.notice.lead || "").trim();
  return '<div class="banner ' + tone + '" role="status"><span class="mark-dot" aria-hidden="true"></span><div>' +
    (lead ? '<strong class="lead">' + esc(lead) + "</strong>" : "") +
    "<p>" + esc(text) + "</p></div></div>";
}

function paintNotice(snap) {
  const el = $("notice");
  if (!el) return;
  if (!snap) {
    el.innerHTML = state.snapError
      ? '<div class="banner bad" role="alert"><span class="mark-dot"></span><div><strong class="lead">Snapshot unavailable</strong><p>' + esc(state.snapError) + "</p></div></div>"
      : "";
    return;
  }
  el.innerHTML = renderNotice(snap);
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
  const visible = [];
  checks.forEach((c, i) => {
    if (checkMatches(c, state.filter)) visible.push({ c, i });
  });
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
    const trs = visible.map(({ c, i }) => {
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
      return '<tr class="check-row" data-check="' + i + '">' +
        "<td>" + esc(c.timeIst || "—") + "</td>" +
        "<td>" + modeBadge(c.mode) + "</td>" +
        "<td>" + symbolCell(c) + "</td>" +
        "<td>" + verdictBadge(c.verdict) + "</td>" +
        '<td class="' + reasonCls + '" title="' + esc(reasonRaw) + '">' + esc(humanize(reasonRaw)) + "</td>" +
        '<td class="num ' + (liq !== null && liq < GATES.minLiq ? "breach" : "") + '" title="' + esc(formatFullUsd(liq)) + '">' + esc(formatCompactUsd(liq)) + "</td>" +
        '<td class="num ' + (age !== null && (age < GATES.minAge || age > GATES.maxAge) ? "breach" : "") + '" title="' + esc(age === null ? "" : age + " min") + '">' + esc(formatAge(age)) + "</td>" +
        '<td class="num ' + (lp !== null && lp < GATES.minLp ? "breach" : "") + '">' + esc(formatPctPlain(lp)) + "</td>" +
        '<td class="num ' + (top !== null && top > GATES.maxTop10 ? "breach" : "") + '">' + esc(formatPctPlain(top)) + "</td>" +
        '<td class="num ' + ((ins !== null && ins > GATES.maxInsiders) || (graph !== null && graph >= 0 && graph > GATES.maxGraph) ? "breach" : "") + '"><div class="stacknum"><span>' + esc(insMain) + "</span>" + graphHtml + "</div></td>" +
        "</tr>";
    }).join("");
    table = '<div class="table-scroll"><table class="grid scanner"><thead><tr>' +
      "<th>Time (IST)</th><th>Mode</th><th>Symbol</th><th>Verdict</th><th>Reason</th>" +
      '<th class="num">Liquidity</th><th class="num">Age</th><th class="num">LP lock %</th>' +
      '<th class="num">Top-10 %</th><th class="num">Insiders</th>' +
      "</tr></thead><tbody>" + trs + "</tbody></table></div>";
  }
  const note = snap.scannerNote ? '<p class="note">' + esc(snap.scannerNote) + "</p>" : "";
  return '<section class="card" id="scanner"><div class="card-h"><h2>Scanner Door Checks</h2><span class="meta">' +
    esc(String(passed)) + " of " + esc(String(checks.length)) + " passed</span></div>" +
    note + '<div class="filters" role="toolbar" aria-label="Filter checks">' + pills + "</div>" + table + "</section>";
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
      (item.note ? '<p class="rule-note">' + esc(item.note) + "</p>" : "") + "</div>"
    ).join("");
    return "<div><h3 class=\"group-label\">" + esc(group.group) + "</h3>" + items + "</div>";
  }).join("");
  return '<section class="card" id="rules"><div class="card-h"><h2>Active Rules</h2><span class="meta">Desk config</span></div>' +
    '<div class="tabs" role="tablist">' + tabs + "</div>" +
    '<div class="rules" id="rule-panel" role="tabpanel" aria-labelledby="tab-' + esc(state.tab) + '">' + groups + "</div></section>";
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
      const slow = latency !== null && latency >= 1000 ? " breach" : "";
      return "<tr><td class=\"host" + (primary ? " primary" : "") + "\">" + esc(host) + "</td><td>" + esc(ep.role || "—") +
        '</td><td class="' + statusCls + '">' + status + '</td><td class="num' + slow + '">' + esc(formatLatency(latency)) + "</td></tr>";
    }).join("");
    body = '<div class="table-scroll"><table class="grid rpc"><thead><tr><th>Host</th><th>Role</th><th>Status</th><th class="num">Latency</th></tr></thead><tbody>' + trs + "</tbody></table></div>";
  }
  return '<section class="card" id="rpc"><div class="card-h"><h2>RPC Pool Health</h2><span class="meta">' +
    esc(healthy + "/" + endpoints.length) + " ready · slot " + esc(formatInt(slot)) + "</span></div>" + body + "</section>";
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
    return "<tr><td>" + symbolCell(row) + "</td><td>" + esc(when) + '</td><td class="num">' + esc(formatPx(entry)) +
      '</td><td class="num">' + esc(formatPx(exit)) + '</td><td class="num ' + pnlClass(pnlPct) + '">' + esc(formatPct(pnlPct, true)) +
      '</td><td class="num ' + pnlClass(pnlUsd) + '">' + esc(formatUsd(pnlUsd, true)) + "</td><td>" + esc(held) + "</td><td>" + esc(reason) + "</td></tr>";
  }).join("");
  return '<section class="card" id="closed"><div class="card-h"><h2>Closed Trades</h2><span class="meta">' + esc(String(rows.length)) + "</span></div>" +
    '<div class="table-scroll"><table class="grid"><thead><tr><th>Symbol</th><th>Closed</th><th class="num">Entry</th><th class="num">Exit</th>' +
    '<th class="num">P&amp;L %</th><th class="num">P&amp;L $</th><th>Held</th><th>Reason</th></tr></thead><tbody>' + trs + "</tbody></table></div></section>";
}

function paintDeep(snap) {
  const main = $("deep");
  if (!main) return;
  const scrolls = Array.from(main.querySelectorAll(".table-scroll")).map((el) => ({ x: el.scrollLeft, y: el.scrollTop }));
  const active = document.activeElement;
  const focusKey = active && active.dataset ? (active.dataset.filter || active.dataset.tab || "") : "";
  main.innerHTML = renderChecks(snap) + '<div class="split"><div class="col">' + renderRules() + '</div><div class="col">' + renderRpc(snap) + "</div></div>" + renderClosed(snap);
  main.querySelectorAll(".table-scroll").forEach((el, i) => {
    if (!scrolls[i]) return;
    el.scrollLeft = scrolls[i].x;
    el.scrollTop = scrolls[i].y;
  });
  if (focusKey && document.activeElement === document.body) {
    const again = main.querySelector('[data-filter="' + focusKey + '"], [data-tab="' + focusKey + '"]');
    if (again) again.focus();
  }
}

function detailShell(title, rows, note) {
  const grid = rows.map((pair) => "<span>" + esc(pair[0]) + "</span><span>" + esc(pair[1]) + "</span>").join("");
  return '<div class="detail-top"><div class="detail-sym">' + esc(title) + "</div></div>" +
    '<div class="detail-grid">' + grid + "</div>" +
    '<p class="detail-note">' + esc(note) + "</p>";
}

function renderCheckDetail(c) {
  const sym = String(pick(c, ["symbol", "ticker", "name"]) || "—").toUpperCase();
  const ins = toNum(c.insiders);
  const graph = toNum(c.graphInsiders);
  return detailShell("$" + sym, [
    ["Verdict", String(c.verdict || "—").toUpperCase()],
    ["Mode", String(c.mode || "—")],
    ["Reason", humanize(c.reason)],
    ["Time", (c.timeIst || "—") + " IST"],
    ["Liquidity", formatCompactUsd(c.liqUsd)],
    ["Age", formatAge(c.ageMin)],
    ["LP locked", formatPctPlain(c.lpLockedPct)],
    ["Top 10", formatPctPlain(c.top10Pct)],
    ["Insiders", ins === null || ins < 0 ? "—" : formatInt(ins)],
    ["Graph", graph === null || graph < 0 ? "—" : formatInt(graph)],
  ], "No public 1m candle feed for this mint. Figures are the door check from the snapshot.");
}

function renderPosDetail(row) {
  const sym = String(pick(row, ["symbol", "ticker", "name"]) || "—").toUpperCase();
  const entry = pick(row, ["entry", "entryUsd", "entryPrice", "entrySol"]);
  const current = pick(row, ["current", "currentUsd", "mark", "price"]);
  const pnlPct = toNum(pick(row, ["pnlPct", "pnlPercent", "unrealizedPct"]));
  const pnlUsd = toNum(pick(row, ["pnlUsd", "unrealizedUsd", "pnl"]));
  const held = formatHeld(pick(row, ["held", "heldFor", "hold", "age"]));
  const next = pick(row, ["nextExit", "next", "exitPlan"]) || "—";
  return detailShell("$" + sym, [
    ["Entry", formatPx(entry)],
    ["Now", formatPx(current)],
    ["P&L %", formatPct(pnlPct, true)],
    ["P&L $", formatUsd(pnlUsd, true)],
    ["Held", held],
    ["Next exit", String(next)],
  ], "No public 1m candle feed for this mint. Prices are the open position in the snapshot.");
}

function chartSubject() {
  if (state.tape === "sol") return { kind: "sol" };
  if (state.focus) return { kind: "check", check: state.focus };
  const pos = state.snap && state.snap.openPositions[0];
  if (pos) return { kind: "pos", row: pos };
  return { kind: "sol" };
}

function paintChart() {
  const subject = chartSubject();
  const canvas = $("chart");
  const detail = $("chart-detail");
  const empty = $("chart-empty");
  const sw = $("chart-switch");
  const open = state.snap ? state.snap.openPositions.length : 0;
  const mkt = $("mkt-state");
  if (mkt) {
    mkt.textContent = open ? "HOLDING" : "FLAT";
    mkt.className = "mkt-state " + (open ? "hold" : "flat");
  }
  if (sw) {
    if (subject.kind === "sol" && open && state.tape === "sol") {
      sw.hidden = false;
      sw.textContent = "Position";
      sw.dataset.mode = "desk";
    } else if (subject.kind !== "sol") {
      sw.hidden = false;
      sw.textContent = "SOL/USD";
      sw.dataset.mode = "sol";
    } else {
      sw.hidden = true;
    }
  }
  const status = $("chart-status");
  if (subject.kind === "check") {
    setText("chart-pair", "$" + String(pick(subject.check, ["symbol", "ticker", "name"]) || "—").toUpperCase());
    setText("chart-tf", "Door check");
    setText("chart-last", "—");
    const lastEl = $("chart-last");
    if (lastEl) lastEl.className = "last";
    const chgEl = $("chart-chg");
    if (chgEl) {
      chgEl.textContent = String(subject.check.verdict || "—").toUpperCase();
      chgEl.className = "chg flat";
      chgEl.title = "Scanner verdict from the snapshot. This is not a price change.";
    }
    if (detail) {
      detail.hidden = false;
      detail.innerHTML = renderCheckDetail(subject.check);
    }
    if (canvas) canvas.style.visibility = "hidden";
    if (empty) empty.hidden = true;
    if (status) {
      status.textContent = "Snapshot door check · no candle series for this mint";
      status.title = "";
    }
    return;
  }
  if (subject.kind === "pos") {
    setText("chart-pair", "$" + String(pick(subject.row, ["symbol", "ticker", "name"]) || "—").toUpperCase());
    setText("chart-tf", "Position");
    const cur = toNum(pick(subject.row, ["current", "currentUsd", "mark", "price"]));
    const pnl = toNum(pick(subject.row, ["pnlPct", "pnlPercent", "unrealizedPct"]));
    const lastEl = $("chart-last");
    if (lastEl) {
      lastEl.textContent = formatPx(pick(subject.row, ["current", "currentUsd", "mark", "price"]));
      lastEl.className = "last " + (pnl > 0 ? "up" : pnl < 0 ? "down" : "");
    }
    const chgEl = $("chart-chg");
    if (chgEl) {
      chgEl.textContent = formatPct(pnl, true);
      chgEl.className = "chg " + (pnl > 0 ? "up" : pnl < 0 ? "down" : "flat");
      chgEl.title = "Unrealized P&L from the snapshot";
    }
    if (detail) {
      detail.hidden = false;
      detail.innerHTML = renderPosDetail(subject.row);
    }
    if (canvas) canvas.style.visibility = "hidden";
    if (empty) empty.hidden = true;
    if (status) status.textContent = cur == null ? "Open position from the snapshot" : "Open position from the snapshot";
    return;
  }

  if (detail) {
    detail.hidden = true;
    detail.innerHTML = "";
  }
  if (canvas) canvas.style.visibility = "visible";
  setText("chart-pair", "SOL/USD");
  const meta = state.candleMeta;
  setText("chart-tf", (meta ? meta.interval : "1m") + " · " + (meta ? meta.source : "SPOT"));
  const candles = state.candles || [];
  const lastEl = $("chart-last");
  const chgEl = $("chart-chg");
  if (candles.length >= 2) {
    const last = candles[candles.length - 1].c;
    const openPx = candles[0].o;
    const chg = openPx ? ((last - openPx) / openPx) * 100 : null;
    if (lastEl) {
      lastEl.textContent = formatUsd(last);
      lastEl.className = "last " + (chg > 0 ? "up" : chg < 0 ? "down" : "");
    }
    if (chgEl) {
      chgEl.textContent = formatPct(chg, true);
      chgEl.className = "chg " + (chg > 0 ? "up" : chg < 0 ? "down" : "flat");
      chgEl.title = "Change from the first loaded candle's open to the last close";
    }
  } else if (state.chain.priceOk) {
    if (lastEl) {
      lastEl.textContent = formatUsd(state.chain.price);
      lastEl.className = "last";
    }
    if (chgEl) {
      chgEl.textContent = "—";
      chgEl.className = "chg flat";
      chgEl.title = "Spot price only. No candle window is loaded, so no change is shown.";
    }
  } else {
    if (lastEl) {
      lastEl.textContent = "—";
      lastEl.className = "last";
    }
    if (chgEl) {
      chgEl.textContent = "—";
      chgEl.className = "chg flat";
      chgEl.title = "";
    }
  }
  if (empty) {
    const show = !candles.length && !!state.candleError;
    empty.hidden = !show;
    empty.textContent = show ? state.candleError : "";
  }
  if (status) {
    if (!candles.length && !state.candleError) status.textContent = "Fetching public candles…";
    else if (!candles.length && state.candleError) status.textContent = "Public candle feeds did not respond";
    else {
      status.textContent = meta.source + " · " + meta.symbol + " · " + meta.interval + " · " + candles.length + " bars" + (state.candleStale ? " · last refresh failed" : "");
      status.title = meta.host || "";
    }
  }
  drawChart();
}

function emaSeries(values, period) {
  const out = new Array(values.length).fill(null);
  if (values.length < period) return out;
  const k = 2 / (period + 1);
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let prev = sum / period;
  out[period - 1] = prev;
  for (let i = period; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

function fitCanvas(canvas) {
  const rect = canvas.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.max(1, rect.width);
  const h = Math.max(1, rect.height);
  const pw = Math.round(w * dpr);
  const ph = Math.round(h * dpr);
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw;
    canvas.height = ph;
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}

function roundRectPath(ctx, x, y, w, h, r) {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawChart() {
  const canvas = $("chart");
  if (!canvas || canvas.style.visibility === "hidden") return;
  const { ctx, w, h } = fitCanvas(canvas);
  ctx.clearRect(0, 0, w, h);
  const candles = state.candles || [];
  if (candles.length < 2 || w < 40 || h < 40) return;

  const vols = candles.some((c) => c.v > 0);
  const padL = 8;
  const padR = 66;
  const padT = 16;
  const padB = 18;
  const gap = 8;
  const volH = vols ? Math.max(28, Math.round(h * 0.16)) : 0;
  const plotBottom = h - padB - (vols ? volH + gap : 0);
  const plotTop = padT;
  const plotH = Math.max(10, plotBottom - plotTop);
  const plotW = Math.max(10, w - padL - padR);
  let hi = -Infinity;
  let lo = Infinity;
  let maxV = 0;
  candles.forEach((c) => {
    if (c.h > hi) hi = c.h;
    if (c.l < lo) lo = c.l;
    if (c.v > maxV) maxV = c.v;
  });
  const span = hi - lo || Math.abs(hi) * 0.002 || 1;
  hi += span * 0.1;
  lo -= span * 0.08;
  const yOf = (p) => plotTop + ((hi - p) / (hi - lo)) * plotH;
  const n = candles.length;
  const slot = plotW / n;

  ctx.font = "10px JetBrains Mono, ui-monospace, monospace";
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  ctx.setLineDash([]);
  for (let i = 0; i < 4; i++) {
    const p = lo + ((hi - lo) * i) / 3;
    const y = yOf(p);
    ctx.strokeStyle = "rgba(255,255,255,0.05)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(padL + plotW, y);
    ctx.stroke();
    ctx.fillStyle = "#7e8796";
    ctx.fillText(formatAxis(p), w - 6, y);
  }

  const levels = [
    { p: candles.reduce((m, c) => Math.max(m, c.h), -Infinity), label: "HIGH", color: "rgba(0,255,102,0.7)" },
    { p: candles.reduce((m, c) => Math.min(m, c.l), Infinity), label: "LOW", color: "rgba(255,59,92,0.7)" },
    { p: candles[0].o, label: "OPEN", color: "rgba(0,229,255,0.65)" },
  ];
  ctx.font = "9px JetBrains Mono, ui-monospace, monospace";
  ctx.textAlign = "left";
  ctx.textBaseline = "bottom";
  levels.forEach((lv) => {
    const y = yOf(lv.p);
    if (y < plotTop + 8 || y > plotBottom - 4) return;
    ctx.setLineDash([3, 4]);
    ctx.strokeStyle = lv.color;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(padL + plotW, y);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = lv.color;
    ctx.fillText(lv.label, padL + 4, y - 2);
  });

  candles.forEach((c, i) => {
    const x = padL + slot * i + slot / 2;
    const up = c.c >= c.o;
    const color = up ? "#00ff66" : "#ff3b5c";
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, yOf(c.h));
    ctx.lineTo(x, yOf(c.l));
    ctx.stroke();
    const y1 = yOf(Math.max(c.o, c.c));
    const y2 = yOf(Math.min(c.o, c.c));
    const bw = Math.max(1.5, Math.min(9, slot * 0.62));
    ctx.globalAlpha = 0.95;
    ctx.fillRect(x - bw / 2, y1, bw, Math.max(1, y2 - y1));
    ctx.globalAlpha = 1;
  });

  drawEma(ctx, emaSeries(candles.map((c) => c.c), 9), "#00e5ff", padL, slot, yOf);
  drawEma(ctx, emaSeries(candles.map((c) => c.c), 21), "#c6ff4a", padL, slot, yOf);

  ctx.font = "10px JetBrains Mono, ui-monospace, monospace";
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillStyle = "#00e5ff";
  ctx.fillText("EMA 9", padL, 1);
  ctx.fillStyle = "#c6ff4a";
  ctx.fillText("EMA 21", padL + 46, 1);

  const last = candles[candles.length - 1];
  const upLast = last.c >= candles[0].o;
  const ly = Math.max(plotTop + 8, Math.min(plotBottom - 8, yOf(last.c)));
  const label = formatAxis(last.c);
  ctx.font = "600 11px JetBrains Mono, ui-monospace, monospace";
  const tw = ctx.measureText(label).width + 10;
  ctx.fillStyle = upLast ? "#00ff66" : "#ff3b5c";
  roundRectPath(ctx, w - 6 - tw, ly - 8, tw, 16, 3);
  ctx.fill();
  ctx.fillStyle = upLast ? "#04140a" : "#ffffff";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(label, w - 6 - tw / 2, ly + 0.5);

  if (vols && maxV > 0) {
    const base = h - padB;
    candles.forEach((c, i) => {
      const x = padL + slot * i + slot / 2;
      const bh = (c.v / maxV) * volH;
      ctx.fillStyle = c.c >= c.o ? "rgba(0,255,102,0.4)" : "rgba(255,59,92,0.42)";
      const bw = Math.max(1.5, Math.min(9, slot * 0.62));
      ctx.fillRect(x - bw / 2, base - bh, bw, bh);
    });
  }

  ctx.fillStyle = "#7e8796";
  ctx.font = "10px JetBrains Mono, ui-monospace, monospace";
  ctx.textAlign = "right";
  ctx.textBaseline = "alphabetic";
  ctx.fillText(formatIstClock(candles[0].t) + "–" + formatIstClock(last.t) + " IST", padL + plotW, h - 3);

  if (state.chartHover) {
    const i = Math.floor((state.chartHover.x - padL) / slot);
    if (i >= 0 && i < n) {
      const c = candles[i];
      const x = padL + slot * i + slot / 2;
      ctx.save();
      ctx.strokeStyle = "rgba(255,255,255,0.28)";
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(x, plotTop);
      ctx.lineTo(x, vols ? h - padB : plotBottom);
      ctx.stroke();
      ctx.restore();
      const text = "O " + formatAxis(c.o) + "  H " + formatAxis(c.h) + "  L " + formatAxis(c.l) + "  C " + formatAxis(c.c) + (c.v ? "  V " + formatCompact(c.v) : "");
      ctx.font = "10px JetBrains Mono, ui-monospace, monospace";
      const pw = ctx.measureText(text).width + 12;
      const bx = Math.min(padL + 6, w - pw - 8);
      ctx.fillStyle = "rgba(8,10,15,0.9)";
      ctx.strokeStyle = "#2a3142";
      ctx.setLineDash([]);
      roundRectPath(ctx, bx, plotTop + 4, pw, 16, 3);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#e8eef7";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(text, bx + 6, plotTop + 12);
    }
  }
}

function drawEma(ctx, series, color, padL, slot, yOf) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.6;
  ctx.shadowColor = color;
  ctx.shadowBlur = 6;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.beginPath();
  let started = false;
  series.forEach((v, i) => {
    if (v == null || !Number.isFinite(v)) return;
    const x = padL + slot * i + slot / 2;
    const y = yOf(v);
    if (!started) {
      ctx.moveTo(x, y);
      started = true;
    } else ctx.lineTo(x, y);
  });
  ctx.stroke();
  ctx.restore();
}

function drawIcon(ctx, name, s) {
  const u = s * 0.42;
  ctx.beginPath();
  if (name === "radar") {
    ctx.arc(0, 1, u, Math.PI * 1.08, Math.PI * 1.92);
    ctx.moveTo(-u * 0.55, 1);
    ctx.arc(0, 1, u * 0.5, Math.PI * 1.15, Math.PI * 1.85);
    ctx.moveTo(-u, 1);
    ctx.lineTo(u, 1);
    ctx.moveTo(0, 1);
    ctx.lineTo(u * 0.55, -u * 0.45);
  } else if (name === "shield") {
    ctx.moveTo(0, -u);
    ctx.lineTo(u * 0.78, -u * 0.42);
    ctx.lineTo(u * 0.62, u * 0.28);
    ctx.quadraticCurveTo(0, u, 0, u);
    ctx.quadraticCurveTo(0, u, -u * 0.62, u * 0.28);
    ctx.lineTo(-u * 0.78, -u * 0.42);
    ctx.closePath();
  } else if (name === "lock") {
    ctx.rect(-u * 0.58, -u * 0.02, u * 1.16, u * 0.9);
    ctx.moveTo(-u * 0.34, -u * 0.02);
    ctx.arc(0, -u * 0.02, u * 0.34, Math.PI, 0);
  } else if (name === "bars") {
    [0.4, 0.85, 0.58, 1].forEach((hh, i) => {
      const x = -u * 0.9 + i * u * 0.52;
      ctx.rect(x, u * 0.85 - hh * u * 1.5, u * 0.32, hh * u * 1.5);
    });
  } else if (name === "user") {
    ctx.moveTo(u * 0.32, -u * 0.45);
    ctx.arc(0, -u * 0.45, u * 0.32, 0, Math.PI * 2);
    ctx.moveTo(-u * 0.72, u * 0.78);
    ctx.quadraticCurveTo(0, -u * 0.05, u * 0.72, u * 0.78);
  } else if (name === "eye") {
    ctx.moveTo(-u, 0);
    ctx.quadraticCurveTo(0, -u * 0.72, u, 0);
    ctx.quadraticCurveTo(0, u * 0.72, -u, 0);
    ctx.moveTo(u * 0.22, 0);
    ctx.arc(0, 0, u * 0.22, 0, Math.PI * 2);
  } else if (name === "hex") {
    for (let i = 0; i < 6; i++) {
      const a = -Math.PI / 2 + (i * Math.PI) / 3;
      const x = Math.cos(a) * u;
      const y = Math.sin(a) * u * 0.92;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
  } else if (name === "waves") {
    ctx.moveTo(-u, -u * 0.25);
    ctx.bezierCurveTo(-u * 0.35, -u * 0.85, u * 0.35, u * 0.15, u, -u * 0.25);
    ctx.moveTo(-u, u * 0.35);
    ctx.bezierCurveTo(-u * 0.35, -u * 0.25, u * 0.35, u * 0.75, u, u * 0.35);
  } else if (name === "exit") {
    ctx.rect(-u * 0.05, -u * 0.72, u * 0.85, u * 1.44);
    ctx.moveTo(-u * 0.95, 0);
    ctx.lineTo(-u * 0.05, 0);
    ctx.moveTo(-u * 0.4, -u * 0.32);
    ctx.lineTo(-u * 0.95, 0);
    ctx.lineTo(-u * 0.4, u * 0.32);
  } else if (name === "bolt") {
    ctx.moveTo(u * 0.18, -u);
    ctx.lineTo(-u * 0.42, u * 0.05);
    ctx.lineTo(0, u * 0.05);
    ctx.lineTo(-u * 0.18, u);
    ctx.lineTo(u * 0.5, -u * 0.12);
    ctx.lineTo(u * 0.05, -u * 0.12);
    ctx.closePath();
  }
  ctx.stroke();
}

function moduleAngle(index, spin) {
  return spin + index * ((Math.PI * 2) / MODULES.length);
}

function drawFace(ctx, r, now) {
  const breathe = reducedMotion ? 1 : 1 + Math.sin(now / 780) * 0.035;
  const rr = r * breathe;
  ctx.save();
  ctx.shadowColor = "rgba(255,255,255,0.4)";
  ctx.shadowBlur = 16;
  ctx.fillStyle = "#f4f7fb";
  ctx.beginPath();
  ctx.arc(0, 0, rr, 0, Math.PI * 2);
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.strokeStyle = "rgba(0, 229, 255, 0.55)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(0, 0, rr + 8, 0, Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = "#0c0e12";
  ctx.beginPath();
  ctx.ellipse(-rr * 0.32, -rr * 0.02, rr * 0.15, rr * 0.32, 0, 0, Math.PI * 2);
  ctx.ellipse(rr * 0.32, -rr * 0.02, rr * 0.15, rr * 0.32, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function hideTip() {
  const tip = $("tip");
  if (!tip) return;
  tip.hidden = true;
  state.tipKey = "";
}

function placeTip(key, html, clientX, clientY) {
  const tip = $("tip");
  if (!tip) return;
  if (!key) {
    hideTip();
    return;
  }
  tip.hidden = false;
  if (state.tipKey !== key) {
    state.tipKey = key;
    tip.innerHTML = html;
  }
  const maxX = window.innerWidth - tip.offsetWidth - 12;
  const maxY = window.innerHeight - tip.offsetHeight - 12;
  tip.style.left = Math.max(8, Math.min(clientX + 14, maxX)) + "px";
  tip.style.top = Math.max(8, Math.min(clientY + 14, maxY)) + "px";
}

function drawWheel(now) {
  const canvas = $("wheel");
  if (!canvas) return;
  const { ctx, w, h } = fitCanvas(canvas);
  ctx.clearRect(0, 0, w, h);
  wheelHits = [];
  if (w < 40 || h < 40) return;

  const cx = w * 0.5;
  const cy = h * 0.5;
  const tokens = state.snap ? state.snap.checks.slice(0, 12) : [];
  ctx.font = "600 10px JetBrains Mono, ui-monospace, monospace";
  let maxPill = 52;
  tokens.forEach((c) => {
    const label = "$" + String(c.symbol || "—").toUpperCase();
    maxPill = Math.max(maxPill, ctx.measureText(label).width + 12);
  });
  const bound = Math.min(cx, cy, w - cx, h - cy) - 2;
  const rTick = Math.max(96, bound - 1);
  // Wide upright pills extend inward by half their width when they sit on the
  // left or right of the ring. Keep the letter nodes inside that clearance.
  const letterOuter = Math.max(88, Math.min(rTick * 0.58, rTick - maxPill - 12));
  const letterR = Math.max(12, Math.min(17, letterOuter * 0.115));
  const rLetter = letterOuter - letterR;
  const rIcon = Math.max(40, rLetter * 0.6);
  const iconR = Math.max(8, letterR * 0.68);
  const rFace = Math.max(16, Math.min(30, rIcon * 0.46));
  const rToken = letterOuter + 8 + maxPill / 2;
  const rOuter = rTick - 16;
  const spin = reducedMotion ? -Math.PI / 2 : (now / 90000) * Math.PI * 2 - Math.PI / 2;
  const orbit = reducedMotion ? -Math.PI / 3 : (now / 46000) * Math.PI * 2 - Math.PI / 2;
  const sweep = reducedMotion ? -0.4 : (now / 7000) * Math.PI * 2;
  const hotIndex = TX_CYCLE[txStep].module;

  if (!reducedMotion) {
    const slot = Math.floor(now / 1100);
    if (slot !== lastBeamSlot) {
      lastBeamSlot = slot;
      sparks.push({ index: hotIndex, born: now, life: 900 });
      if (sparks.length > 16) sparks.splice(0, sparks.length - 16);
    }
  }

  const glow = ctx.createRadialGradient(cx, cy, rFace, cx, cy, rOuter);
  glow.addColorStop(0, "rgba(0, 229, 255, 0.06)");
  glow.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(cx, cy, rOuter, 0, Math.PI * 2);
  ctx.fill();

  const rings = [
    { r: rFace + 16, color: "rgba(255,255,255,0.18)", dash: [1.2, 5] },
    { r: (rIcon + rLetter) / 2, color: "rgba(0, 229, 255, 0.38)", dash: [2, 7] },
    { r: Math.max(letterOuter + 4, rTick - 22), color: "rgba(0, 255, 120, 0.32)", dash: [5, 7] },
  ];
  rings.forEach((ring) => {
    ctx.beginPath();
    ctx.arc(cx, cy, ring.r, 0, Math.PI * 2);
    ctx.strokeStyle = ring.color;
    ctx.lineWidth = 1.15;
    ctx.setLineDash(ring.dash);
    ctx.stroke();
  });
  ctx.setLineDash([]);

  ctx.save();
  ctx.translate(cx, cy);
  for (let i = 0; i < 72; i++) {
    const a = (i / 72) * Math.PI * 2;
    const inner = rTick - 12;
    const outer = inner + (i % 6 === 0 ? 9 : 4);
    ctx.strokeStyle = i % 6 === 0 ? "rgba(0,255,140,0.5)" : "rgba(150,160,180,0.28)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * inner, Math.sin(a) * inner);
    ctx.lineTo(Math.cos(a) * outer, Math.sin(a) * outer);
    ctx.stroke();
  }
  ctx.restore();

  const arcs = [
    { color: "rgba(0,255,120,0.9)", a0: -0.2, a1: 1.15 },
    { color: "rgba(255,0,128,0.75)", a0: 2.0, a1: 3.05 },
    { color: "rgba(0,229,255,0.8)", a0: 3.5, a1: 4.5 },
  ];
  const shift = reducedMotion ? 0 : now / 14000;
  arcs.forEach((arc) => {
    ctx.save();
    ctx.strokeStyle = arc.color;
    ctx.lineWidth = 2;
    ctx.shadowColor = arc.color;
    ctx.shadowBlur = 8;
    ctx.beginPath();
    ctx.arc(cx, cy, rTick - 2, arc.a0 + shift, arc.a1 + shift);
    ctx.stroke();
    ctx.restore();
  });

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.arc(cx, cy, rTick - 4, sweep - 0.7, sweep, false);
  ctx.closePath();
  ctx.fillStyle = "rgba(0, 255, 102, 0.12)";
  ctx.fill();
  ctx.strokeStyle = "rgba(0, 255, 150, 0.9)";
  ctx.shadowColor = "rgba(0, 255, 140, 0.8)";
  ctx.shadowBlur = 8;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + Math.cos(sweep) * (rTick - 4), cy + Math.sin(sweep) * (rTick - 4));
  ctx.stroke();
  ctx.restore();

  sparks = sparks.filter((s) => now - s.born < s.life);
  sparks.forEach((s) => {
    const age = (now - s.born) / s.life;
    const a = moduleAngle(s.index, spin);
    const mod = MODULES[s.index];
    const dist = rLetter * (0.15 + 0.85 * age);
    const x2 = cx + Math.cos(a) * dist;
    const y2 = cy + Math.sin(a) * dist;
    ctx.save();
    ctx.globalAlpha = 1 - age * 0.85;
    ctx.strokeStyle = mod.color;
    ctx.shadowColor = mod.color;
    ctx.shadowBlur = 8;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * (rFace + 12), cy + Math.sin(a) * (rFace + 12));
    ctx.lineTo(x2, y2);
    ctx.stroke();
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(x2, y2, 2.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  });

  MODULES.forEach((mod, i) => {
    const a = moduleAngle(i, spin);
    const ix = cx + Math.cos(a) * rIcon;
    const iy = cy + Math.sin(a) * rIcon;
    const lx = cx + Math.cos(a) * rLetter;
    const ly = cy + Math.sin(a) * rLetter;
    ctx.save();
    ctx.strokeStyle = mod.color;
    ctx.globalAlpha = 0.35;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(ix, iy);
    ctx.lineTo(lx, ly);
    ctx.stroke();
    ctx.restore();

    ctx.save();
    ctx.shadowColor = mod.color;
    ctx.shadowBlur = i === hotIndex ? 16 : 8;
    ctx.fillStyle = mod.color;
    ctx.beginPath();
    ctx.arc(ix, iy, iconR, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = mod.ink;
    ctx.lineWidth = Math.max(1.2, iconR * 0.16);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.translate(ix, iy);
    drawIcon(ctx, mod.icon, iconR * 1.35);
    ctx.restore();

    ctx.save();
    ctx.shadowColor = mod.color;
    ctx.shadowBlur = i === hotIndex ? 18 : 10;
    ctx.fillStyle = mod.color;
    ctx.beginPath();
    ctx.arc(lx, ly, letterR, 0, Math.PI * 2);
    ctx.fill();
    if (i === hotIndex) {
      ctx.shadowBlur = 0;
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    ctx.shadowBlur = 0;
    ctx.fillStyle = mod.ink;
    ctx.font = "700 " + Math.round(letterR * 0.78) + "px Inter, system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(mod.code, lx, ly + 0.5);
    ctx.restore();
    wheelHits.push({ kind: "module", index: i, x: lx, y: ly, r: letterR + 4, id: mod.id, blurb: mod.blurb, color: mod.color });
  });

  tokens.forEach((c, i) => {
    const a = orbit + i * ((Math.PI * 2) / tokens.length);
    const verdict = String(c.verdict || "").toUpperCase();
    const passed = verdict === "BUY" || verdict === "PASS";
    const color = passed ? "#00ff66" : "#ff4d8d";
    const label = "$" + String(c.symbol || "—").toUpperCase();
    ctx.font = "600 10px JetBrains Mono, ui-monospace, monospace";
    const pw = ctx.measureText(label).width + 12;
    const ph = 16;
    const extent = Math.abs(Math.cos(a)) * (pw / 2) + Math.abs(Math.sin(a)) * (ph / 2);
    const minR = letterOuter + 6 + extent;
    const maxR = rTick - extent - 2;
    const radius = minR <= maxR ? Math.min(maxR, Math.max(minR, rToken)) : maxR;
    const x = cx + Math.cos(a) * radius;
    const y = cy + Math.sin(a) * radius;
    const selected = state.focus && checkKey(state.focus) === checkKey(c);
    ctx.save();
    ctx.shadowColor = color;
    ctx.shadowBlur = selected ? 14 : 7;
    ctx.fillStyle = "rgba(8,10,15,0.82)";
    ctx.strokeStyle = color;
    ctx.lineWidth = selected ? 1.8 : 1;
    roundRectPath(ctx, x - pw / 2, y - ph / 2, pw, ph, 9);
    ctx.fill();
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.fillStyle = color;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, x, y + 0.5);
    ctx.restore();
    wheelHits.push({
      kind: "token",
      x,
      y,
      r: Math.max(pw, ph) / 2,
      check: c,
      label,
      color,
      verdict,
    });
  });

  ctx.save();
  ctx.translate(cx, cy);
  drawFace(ctx, rFace, now);
  ctx.restore();

  const gutterX = cx + rTick + 10;
  if (gutterX < w - 12) {
    const colors = ["#ffe14a", "#ffe14a", "#00ff66", "#ffe14a", "#00ff66"];
    colors.forEach((color, i) => {
      const x = gutterX + i * 7;
      if (x > w - 4) return;
      const amp = reducedMotion ? 0.6 : 0.3 + 0.7 * (0.5 + 0.5 * Math.sin(now / 260 + i * 0.9));
      const len = amp * Math.min(90, rOuter * 0.42);
      ctx.save();
      ctx.strokeStyle = color;
      ctx.shadowColor = color;
      ctx.shadowBlur = 6;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(x, cy + 10);
      ctx.lineTo(x, cy + 10 - len);
      ctx.stroke();
      ctx.restore();
    });
  }

  const canvasEl = $("wheel");
  if (!state.pointer) {
    hideTip();
    if (canvasEl) canvasEl.style.cursor = "default";
    return;
  }
  const hit = hitAt(state.pointer.x, state.pointer.y);
  if (canvasEl) canvasEl.style.cursor = hit ? "pointer" : "default";
  if (!hit) {
    hideTip();
    return;
  }
  if (hit.kind === "module") {
    placeTip(
      "m" + hit.index,
      "<b>" + esc(hit.id) + "</b><br><span>" + esc(hit.blurb) + "</span>",
      state.pointer.cx,
      state.pointer.cy
    );
  } else {
    const c = hit.check;
    const liq = toNum(c.liqUsd);
    placeTip(
      "t" + checkKey(c),
      "<b>" + esc(hit.label) + "</b> " + esc(String(c.verdict || "")) +
        "<br><span>" + esc(humanize(c.reason)) + (liq != null ? " · " + esc(formatCompactUsd(liq)) : "") + "</span>",
      state.pointer.cx,
      state.pointer.cy
    );
  }
}

function hitAt(x, y) {
  for (let i = wheelHits.length - 1; i >= 0; i--) {
    const h = wheelHits[i];
    const dx = x - h.x;
    const dy = y - h.y;
    if (dx * dx + dy * dy <= h.r * h.r) return h;
  }
  return null;
}

function render() {
  paintChrome(state.snap);
  paintNotice(state.snap);
  if (!state.snap) {
    const body = $("position-body");
    if (body) body.textContent = state.snapError || "Loading desk…";
    return;
  }
  if (state.focus && !state.snap.checks.some((c) => checkKey(c) === checkKey(state.focus))) state.focus = null;
  paintStats(state.snap);
  paintVerdict(state.snap);
  paintLog(state.snap);
  paintChart();
  paintDeep(state.snap);
}

async function refresh() {
  const id = ++gen;
  setBusy(true);
  try {
    const addr = walletAddress(state.snap);
    const chainP = refreshChain(addr);
    const candleP = refreshCandles(id);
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
    await candleP;
    if (id !== gen) return;
    paintChart();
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

function wheelFrame(now) {
  drawWheel(now);
  if (!reducedMotion && !document.hidden) wheelRAF = requestAnimationFrame(wheelFrame);
  else wheelRAF = 0;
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
      return;
    }
    const sw = event.target.closest("#chart-switch");
    if (sw) {
      if (sw.dataset.mode === "desk") state.tape = "desk";
      else {
        state.tape = "sol";
        state.focus = null;
      }
      paintChart();
      return;
    }
    if (event.target.closest("a, button")) return;
    const row = event.target.closest("[data-check]");
    if (row && state.snap) {
      const check = state.snap.checks[Number(row.dataset.check)];
      if (check) {
        state.focus = check;
        state.tape = "desk";
        paintChart();
        const panel = $("chart-panel");
        if (panel) panel.scrollIntoView({ block: "nearest" });
      }
    }
  });

  const refreshBtn = $("refresh");
  if (refreshBtn) refreshBtn.addEventListener("click", () => refresh());

  const wheel = $("wheel");
  if (wheel) {
    wheel.addEventListener("mousemove", (event) => {
      const rect = wheel.getBoundingClientRect();
      state.pointer = {
        x: event.clientX - rect.left,
        y: event.clientY - rect.top,
        cx: event.clientX,
        cy: event.clientY,
      };
    });
    wheel.addEventListener("mouseleave", () => {
      state.pointer = null;
      hideTip();
    });
    wheel.addEventListener("click", (event) => {
      const rect = wheel.getBoundingClientRect();
      const hit = hitAt(event.clientX - rect.left, event.clientY - rect.top);
      if (!hit) return;
      if (hit.kind === "token") {
        state.focus = hit.check;
        state.tape = "desk";
        paintChart();
      } else if (hit.kind === "module") {
        const idx = TX_CYCLE.findIndex((step) => step.module === hit.index);
        if (idx >= 0) {
          txStep = idx;
          setText("tx-name", TX_CYCLE[txStep].name);
        }
      }
    });
  }

  const chart = $("chart");
  if (chart) {
    chart.addEventListener("mousemove", (event) => {
      if (chart.style.visibility === "hidden") return;
      const rect = chart.getBoundingClientRect();
      state.chartHover = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      drawChart();
    });
    chart.addEventListener("mouseleave", () => {
      state.chartHover = null;
      drawChart();
    });
  }

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      if (wheelRAF) cancelAnimationFrame(wheelRAF);
      wheelRAF = 0;
      return;
    }
    if (!wheelRAF) wheelRAF = requestAnimationFrame(wheelFrame);
    if (!state.snapAt || Date.now() - state.snapAt >= POLL_MS) refresh();
  });

  if (window.ResizeObserver) {
    const stage = document.querySelector(".chart-stage");
    if (stage) new ResizeObserver(() => drawChart()).observe(stage);
  }

  tickClock();
  setInterval(tickClock, 1000);
  setInterval(updateSyncNote, 5000);
  setInterval(() => {
    txStep = (txStep + 1) % TX_CYCLE.length;
    setText("tx-name", TX_CYCLE[txStep].name);
  }, 2200);
  wheelRAF = requestAnimationFrame(wheelFrame);
  refresh();
}

init();

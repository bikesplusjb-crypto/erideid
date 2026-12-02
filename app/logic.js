/* ==========================================================
   eRideID shop app: rules that don't need the network.
   Status flow, money math, scanner parsing, search and CSV.
   Plain functions, no dependencies, so tests/run.js checks them
   in Node and the browser uses the exact same code.

   The database enforces the same status moves and totals
   (sql/002_build28.sql); tests/run.js checks the two match.
   ========================================================== */
(function (root) {
  "use strict";

  var STATUSES = [
    { key: "checked_in", label: "Checked in" },
    { key: "inspection", label: "Inspection" },
    { key: "estimate_pending", label: "Estimate pending" },
    { key: "approved", label: "Approved" },
    { key: "waiting_parts", label: "Waiting for parts" },
    { key: "in_progress", label: "In progress" },
    { key: "ready_pickup", label: "Ready for pickup" },
    { key: "completed", label: "Completed" },
    { key: "cancelled", label: "Cancelled" }
  ];
  var OPEN = ["checked_in", "inspection", "estimate_pending", "approved", "waiting_parts", "in_progress", "ready_pickup"];

  // Allowed moves. Must match public.ticket_status_transitions in 002_build28.sql.
  var TRANSITIONS = {
    checked_in: ["inspection", "cancelled"],
    inspection: ["estimate_pending", "cancelled"],
    estimate_pending: ["approved", "inspection", "cancelled"],
    approved: ["waiting_parts", "in_progress", "cancelled"],
    waiting_parts: ["in_progress", "cancelled"],
    in_progress: ["waiting_parts", "ready_pickup", "cancelled"],
    ready_pickup: ["completed", "in_progress"],
    completed: [],
    cancelled: ["checked_in"]
  };

  var ESTIMATE_STATUS = {
    draft: "Draft", pending: "Waiting for decision", approved: "Approved", declined: "Declined",
    change_requested: "Changes requested", superseded: "Replaced by newer version"
  };
  var ROLES = { owner: "Owner", manager: "Manager", mechanic: "Mechanic", front_desk: "Front desk" };

  function statusLabel(key) {
    for (var i = 0; i < STATUSES.length; i++) if (STATUSES[i].key === key) return STATUSES[i].label;
    return key || "";
  }
  function nextStatuses(from) { return (TRANSITIONS[from] || []).slice(); }
  function canMove(from, to) { return nextStatuses(from).indexOf(to) !== -1; }
  function isOpen(status) { return OPEN.indexOf(status) !== -1; }

  /* ---------- money: whole cents only, never floating point ---------- */
  // "24.99", 24.99, "$1,024.5" -> 2499, 2499, 102450. Bad input -> NaN.
  function toCents(v) {
    if (typeof v === "number") return Number.isFinite(v) ? Math.round(v * 100) : NaN;
    var s = String(v == null ? "" : v).replace(/[$,\s]/g, "");
    if (!/^-?\d*(\.\d{0,2})?$/.test(s) || s === "" || s === "-" || s === ".") return NaN;
    var neg = s[0] === "-"; if (neg) s = s.slice(1);
    var parts = s.split("."); var whole = parseInt(parts[0] || "0", 10); var frac = (parts[1] || "").padEnd(2, "0");
    var c = whole * 100 + parseInt(frac, 10);
    return neg ? -c : c;
  }
  // Quantity to hundredths: "1.5" -> 150. Bad -> NaN.
  function toHundredths(v) { return toCents(v); }
  function fmt(cents) {
    if (!Number.isFinite(cents)) return "";
    var neg = cents < 0; var a = Math.abs(cents);
    var s = Math.floor(a / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",") + "." + String(a % 100).padStart(2, "0");
    return (neg ? "-$" : "$") + s;
  }
  // Round half away from zero, like Postgres round(numeric, 2).
  function divRound(n, d) { var q = Math.floor((Math.abs(n) * 2 + d) / (2 * d)); return n < 0 ? -q : q; }
  // One line: qty x unit price, rounded to the cent.
  function lineCents(qty, unitPrice) {
    var q = toHundredths(qty), u = toCents(unitPrice);
    if (!Number.isFinite(q) || !Number.isFinite(u)) return NaN;
    return divRound(q * u, 100);
  }
  // Tax rate as a fraction ("0.065" or 0.065) -> ten-thousandths (650).
  function rateUnits(rate) {
    var s = String(rate == null ? "0" : rate).trim();
    if (!/^\d*(\.\d{0,4})?$/.test(s) || s === "" || s === ".") return NaN;
    var p = s.split("."); return parseInt(p[0] || "0", 10) * 10000 + parseInt((p[1] || "").padEnd(4, "0"), 10);
  }
  // Same rounding as public.estimate_totals(): lines to the cent, tax on taxable subtotal.
  function totals(items, taxRate) {
    var sub = 0, taxable = 0;
    (items || []).forEach(function (it) {
      var c = lineCents(it.qty, it.unit_price);
      if (!Number.isFinite(c)) return;
      sub += c; if (it.taxable) taxable += c;
    });
    var r = rateUnits(taxRate); if (!Number.isFinite(r)) r = 0;
    var tax = divRound(taxable * r, 10000);
    return { subtotal: sub, taxable: taxable, tax: tax, total: sub + tax };
  }
  // "6.5" (percent typed by a person) -> "0.065"
  function percentToRate(p) {
    var s = String(p == null ? "" : p).replace(/[%\s]/g, "");
    if (!/^\d{1,2}(\.\d{1,2})?$/.test(s)) return null;
    var u = rateUnits(s); if (!Number.isFinite(u)) return null;
    return (u / 1000000).toFixed(4);
  }
  function rateToPercent(rate) {
    var u = rateUnits(rate); if (!Number.isFinite(u)) return "0";
    return String(Math.round(u) / 100).replace(/\.0+$/, "");
  }

  /* ---------- stock ---------- */
  // Part lines on a ticket that have not been taken out of stock yet.
  function pendingDeductions(usages) { return (usages || []).filter(function (u) { return !u.consumed_at; }); }
  function isLowStock(item) { return item && !item.archived_at && Number(item.qty_on_hand) <= Number(item.low_stock_threshold) && Number(item.low_stock_threshold) > 0; }

  /* ---------- scanner ---------- */
  var PASSPORT_RE = /EBP-[0-9A-F]{10}/i;
  // Keyboard-wedge scanners type the code then (usually) Enter. Codes may arrive bare
  // ("EBP-1A2B3C4D5E") or inside a future link ("https://.../p/EBP-1A2B3C4D5E").
  function parseScan(raw) {
    var s = String(raw == null ? "" : raw).replace(/[\u0000-\u001f\u007f]/g, "").trim();
    if (!s) return { type: "empty" };
    var m = s.match(PASSPORT_RE);
    if (m) return { type: "passport", code: m[0].toUpperCase() };
    var t = s.match(/^(?:#|T-?|TKT-?|TICKET\s*)(\d{1,7})$/i);
    if (t) return { type: "ticket", number: parseInt(t[1], 10) };
    if (/^\d{1,7}$/.test(s)) return { type: "number", number: parseInt(s, 10), text: s };
    return { type: "text", text: s.slice(0, 120) };
  }
  // Look a scan up in this shop's own (already private) records.
  function resolveScan(raw, data) {
    var p = parseScan(raw), bikes = (data && data.bikes) || [], tickets = (data && data.tickets) || [];
    var norm = function (x) { return String(x || "").replace(/\s+/g, "").toUpperCase(); };
    if (p.type === "empty") return { kind: "none", message: "Nothing was scanned." };
    if (p.type === "passport") {
      var b = bikes.filter(function (x) { return norm(x.passport_code) === p.code; })[0];
      return b ? { kind: "bike", bike: b } : { kind: "none", message: "No bike in this shop has passport code " + p.code + "." };
    }
    if (p.type === "ticket" || p.type === "number") {
      var t = tickets.filter(function (x) { return Number(x.ticket_number) === p.number; })[0];
      if (t) return { kind: "ticket", ticket: t };
      if (p.type === "ticket") return { kind: "none", message: "No ticket #" + p.number + " in this shop." };
    }
    var text = norm(p.text);
    var bySerial = bikes.filter(function (x) { return x.serial_number && norm(x.serial_number) === text; })[0];
    if (bySerial) return { kind: "bike", bike: bySerial };
    return { kind: "none", message: "That code didn't match a bike passport, ticket number or serial number in this shop." };
  }

  /* ---------- search ---------- */
  function digits(s) { return String(s || "").replace(/\D/g, ""); }
  // Tickets matching a free-text query: ticket number, customer name or phone digits,
  // bike name/brand/model, serial number or passport code.
  function searchTickets(query, data) {
    var q = String(query || "").trim().toLowerCase();
    var tickets = (data && data.tickets) || [];
    if (!q) return tickets.slice();
    var cust = {}, bike = {};
    ((data && data.customers) || []).forEach(function (c) { cust[c.id] = c; });
    ((data && data.bikes) || []).forEach(function (b) { bike[b.id] = b; });
    var qd = digits(q), num = q.replace(/^#|^t-?/i, "");
    return tickets.filter(function (t) {
      var c = cust[t.customer_id] || {}, b = bike[t.bike_id] || {};
      if (/^\d+$/.test(num) && String(t.ticket_number) === num) return true;
      if (qd.length >= 3 && digits(c.phone).indexOf(qd) !== -1) return true;
      var hay = [c.name, c.email, b.name, b.brand, b.model, b.serial_number, b.passport_code, t.complaint]
        .join(" \u0001 ").toLowerCase();
      return q.split(/\s+/).every(function (w) { return hay.indexOf(w) !== -1; });
    });
  }

  /* ---------- CSV ---------- */
  // Spreadsheet-safe: quotes doubled; a leading = + - @ is prefixed with ' so a
  // customer's "notes" can't run as a formula when the file is opened.
  function csvCell(v) {
    var s = v == null ? "" : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function toCSV(rows, columns) {
    var head = columns.map(function (c) { return csvCell(c.label); }).join(",");
    var body = (rows || []).map(function (r) {
      return columns.map(function (c) { return csvCell(typeof c.get === "function" ? c.get(r) : r[c.key]); }).join(",");
    });
    return [head].concat(body).join("\r\n") + "\r\n";
  }

  function ticketLabel(n) { return "#" + n; }

  // Phone numbers: 7 to 15 digits (an "ext 12" part is kept separately).
  // US/Canada 10-digit numbers (or 11 starting with 1) are tidied to (772) 555-0142.
  function checkPhone(raw) {
    var s = String(raw == null ? "" : raw).trim();
    if (!s) return { ok: true, value: null };
    var ext = "", m = s.match(/^(.*?)(?:\s*(?:ext\.?|x|#)\s*(\d{1,6}))$/i);
    if (m) { s = m[1]; ext = m[2]; }
    if (/[^0-9+().\-\s]/.test(s)) return { ok: false, message: "Phone numbers can only have digits, spaces, + ( ) - and an extension." };
    var d = s.replace(/\D/g, "");
    if (d.length < 7) return { ok: false, message: "That phone number is too short (needs at least 7 digits)." };
    if (d.length > 15) return { ok: false, message: "That phone number is too long." };
    var us = d.length === 10 ? d : (d.length === 11 && d[0] === "1" && s.trim()[0] !== "+" ? d.slice(1) : null);
    var v = us ? "(" + us.slice(0, 3) + ") " + us.slice(3, 6) + "-" + us.slice(6) : s.replace(/\s+/g, " ").trim();
    return { ok: true, value: v + (ext ? " ext " + ext : "") };
  }
  // Another customer with the same phone (last 10 digits), ignoring one id.
  function samePhone(customers, phone, exceptId) {
    var d = digits(phone).slice(-10);
    if (d.length < 7) return null;
    return (customers || []).filter(function (c) { return c.id !== exceptId && !c.archived_at && digits(c.phone).slice(-10) === d; })[0] || null;
  }
  var api = {
    checkPhone: checkPhone, samePhone: samePhone,
    STATUSES: STATUSES, OPEN: OPEN, TRANSITIONS: TRANSITIONS, ESTIMATE_STATUS: ESTIMATE_STATUS, ROLES: ROLES,
    statusLabel: statusLabel, nextStatuses: nextStatuses, canMove: canMove, isOpen: isOpen,
    toCents: toCents, fmt: fmt, lineCents: lineCents, totals: totals, rateUnits: rateUnits,
    percentToRate: percentToRate, rateToPercent: rateToPercent,
    pendingDeductions: pendingDeductions, isLowStock: isLowStock,
    parseScan: parseScan, resolveScan: resolveScan, searchTickets: searchTickets, digits: digits,
    csvCell: csvCell, toCSV: toCSV, ticketLabel: ticketLabel
  };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ShopLogic = api;
})(typeof self !== "undefined" ? self : this);

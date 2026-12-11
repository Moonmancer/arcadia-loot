import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm';
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';

// PKCE: Login-Code kommt als ?code=..., der Hash bleibt frei für das Routing
const sb = createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { flowType: 'pkce' } });

const $app = document.getElementById('app');
let me = null;

// ---------- Hilfsfunktionen ----------

// DOM-Builder: Texte immer über textContent, nie innerHTML (Namen kommen von Nutzern)
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v == null) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

const zenyFmt = new Intl.NumberFormat('de-DE');
const zeny = (n) => (n == null ? '–' : zenyFmt.format(n) + ' z');
const dateFmt = new Intl.DateTimeFormat('de-DE', { dateStyle: 'medium', timeStyle: 'short' });
const date = (s) => dateFmt.format(new Date(s));

function icon(src) {
  return src ? h('img', { class: 'icon', src, alt: '', loading: 'lazy' }) : h('span', { class: 'icon empty' });
}

// Stückpreis für die Wertschätzung: Median der Angebote, sonst günstigstes Angebot
const unitPrice = (p) => (p ? p.sell_median ?? p.sell_min ?? null : null);

// Item-Kategorie aus dem API-Typ; Reihenfolge für Loot- und Müll-Liste (danach Item-ID)
const CATEGORY_ORDER = ['usable', 'pet', 'armor', 'weapon', 'ammo', 'card', 'misc', 'costume'];
function itemCategory(type, name) {
  switch (type) {
    case 'IT_USABLE': case 'IT_HEALING': case 'IT_DELAYCONSUME': case 'IT_CASH': return 'usable';
    case 'IT_PETEGG': case 'IT_PETARMOR': return 'pet';
    case 'IT_ARMOR': return /\bcostume\b/i.test(name ?? '') ? 'costume' : 'armor';
    case 'IT_WEAPON': return 'weapon';
    case 'IT_AMMO': return 'ammo';
    case 'IT_CARD': return 'card';
    default: return 'misc';                      // IT_ETC und unbekannte Items
  }
}
const byCategory = (typeOf, nameOf, idOf) => (a, b) =>
  CATEGORY_ORDER.indexOf(itemCategory(typeOf(a), nameOf(a))) - CATEGORY_ORDER.indexOf(itemCategory(typeOf(b), nameOf(b)))
  || idOf(a) - idOf(b);

// Verkauf an NPC: halber NPC-Preis, mit Overcharge (Stufe 10) +24 % – Verkäufer hat den Skill
const npcSell = (npcPrice) => (npcPrice > 0 ? Math.floor(Math.floor(npcPrice / 2) * 124 / 100) : null);

let toastTimer;
function toast(msg, isError = false) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.className = 'toast' + (isError ? ' error' : '');
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), isError ? 6000 : 3000);
}

// Supabase-Ergebnis auspacken, Fehler als Exception
async function q(promise) {
  const { data, error } = await promise;
  if (error) throw new Error(error.message);
  return data;
}

// Button während einer Aktion sperren; Fehler als Toast
function action(fn) {
  return async (ev) => {
    const btn = ev?.currentTarget;
    if (btn) btn.disabled = true;
    try { await fn(ev); }
    catch (e) { toast(e.message, true); }
    finally { if (btn && btn.isConnected) btn.disabled = false; }
  };
}

function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

// Zahlenfeld mit eigenen −/+ Knöpfen statt der Browser-Pfeile. Klicks lösen sofort „input“ aus und – kurz nach
// dem letzten Klick – einmal „change“, damit schnelles Hochzählen nur einmal speichert.
function numberStepper(input) {
  const min = input.min === '' ? -Infinity : Number(input.min);
  const max = input.max === '' ? Infinity : Number(input.max);
  const fireChange = debounce(() => input.dispatchEvent(new Event('change')), 500);
  const step = (d) => {
    const next = Math.min(max, Math.max(min, (Number(input.value) || 0) + d));
    if (String(next) === input.value) return;
    input.value = String(next);
    input.dispatchEvent(new Event('input'));
    fireChange();
  };
  const btn = (d, label, title) => h('button', { type: 'button', class: 'step-btn', title, tabindex: '-1', onclick: () => step(d) }, label);
  return h('span', { class: 'number-stepper' }, btn(-1, '−', 'Weniger'), input, btn(1, '+', 'Mehr'));
}

// ---------- Dialoge (statt confirm/prompt) ----------

// Eigener Dialog: Titel, Text, Liste offener Punkte, Felder (radio/check/text) und Knöpfe.
// Liefert { button, values } oder null bei Abbrechen/Escape/Klick daneben.
//   fields: [{ type: 'radio', name, value, options: [{ value, label, hint }] },
//            { type: 'check', name, label, value }, { type: 'text', name, value, placeholder }]
//   buttons: [{ label, value, primary, danger }]
function dialog({ title, text, items = [], fields = [], buttons }) {
  return new Promise((resolve) => {
    const values = Object.fromEntries(fields.map((f) => [f.name, f.value]));
    let firstInput = null;
    const fieldEls = fields.map((f) => {
      if (f.type === 'radio') {
        return h('div', { class: 'stack dialog-field' }, f.options.map((o) => {
          const r = h('input', { type: 'radio', name: f.name, value: o.value });
          r.checked = o.value === f.value;
          r.addEventListener('change', () => { values[f.name] = o.value; });
          return h('label', { class: 'dialog-option' }, r,
            h('span', {}, o.label, o.hint ? h('span', { class: 'muted small' }, ' – ' + o.hint) : null));
        }));
      }
      if (f.type === 'heading') return h('div', { class: 'muted small dialog-heading' }, f.label);
      if (f.type === 'itemsearch') {
        const search = h('input', { type: 'search', placeholder: f.placeholder ?? 'Item suchen (Name oder ID)' });
        const results = h('ul', { class: 'list dialog-results' });
        const chosen = h('div', { class: 'small' });
        const pick = (it) => {
          values[f.name] = it;
          chosen.replaceChildren('Ausgewählt: ', h('strong', {}, it.name), h('span', { class: 'muted' }, ` #${it.item_id}`));
          results.replaceChildren();
          search.value = '';
        };
        search.addEventListener('input', debounce(async () => {
          const term = search.value.trim();
          if (term.length < 2 && !/^[0-9]+$/.test(term)) return results.replaceChildren();
          try {
            let query = sb.from('items').select('item_id, name, icon').limit(8);
            query = /^[0-9]+$/.test(term) ? query.eq('item_id', Number(term)) : query.ilike('name', `%${term}%`).order('name');
            const found = await q(query);
            results.replaceChildren(...found.map((it) => h('li', {},
              icon(it.icon), h('span', {}, it.name), h('span', { class: 'muted small' }, `#${it.item_id}`),
              f.exclude?.has(it.item_id)
                ? h('span', { class: 'badge', style: 'margin-left:auto' }, 'schon in der Liste')
                : h('button', { class: 'small', style: 'margin-left:auto', onclick: () => pick(it) }, 'Wählen'))));
            if (!found.length) results.append(h('li', { class: 'muted small' }, 'Nichts gefunden.'));
          } catch (e) { toast(e.message, true); }
        }, 300));
        return h('div', { class: 'stack dialog-field' }, search, results, chosen);
      }
      if (f.type === 'number') {
        const n = h('input', { type: 'number', min: 0, value: f.value ?? '', placeholder: '–', class: 'amount-input' });
        n.addEventListener('input', () => { values[f.name] = n.value; });
        n.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') close(buttons.find((b) => b.primary)?.value ?? buttons[0].value);
        });
        firstInput ??= n;
        return h('label', { class: 'dialog-option dialog-amount' }, numberStepper(n), h('span', {}, f.label),
          f.hint ? h('span', { class: 'muted small', style: 'margin-left:auto' }, f.hint) : null);
      }
      if (f.type === 'check') {
        const c = h('input', { type: 'checkbox' });
        c.checked = !!f.value;
        c.addEventListener('change', () => { values[f.name] = c.checked; });
        return h('label', { class: 'dialog-option dialog-field' }, c, h('span', {}, f.label));
      }
      const inp = h('input', { type: 'text', value: f.value ?? '', placeholder: f.placeholder ?? '' });
      inp.addEventListener('input', () => { values[f.name] = inp.value; });
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') close(buttons.find((b) => b.primary)?.value ?? buttons[0].value);
      });
      firstInput ??= inp;
      return h('div', { class: 'dialog-field row' }, inp);
    });

    const backdrop = h('div', { class: 'modal-backdrop' });
    const close = (button) => {
      backdrop.remove();
      document.removeEventListener('keydown', onKey);
      resolve(button == null ? null : { button, values });
    };
    const onKey = (e) => { if (e.key === 'Escape') close(null); };
    const btnEls = buttons.map((b) => h('button', {
      class: [b.primary && 'primary', b.danger && 'danger'].filter(Boolean).join(' '),
      onclick: () => close(b.value),
    }, b.label));
    const modal = h('div', { class: 'modal panel', role: 'dialog', 'aria-modal': 'true' },
      h('h3', {}, title),
      text ? h('p', { class: 'muted' }, text) : null,
      items.length ? h('ul', { class: 'dialog-issues' }, items.map((i) => h('li', {}, i))) : null,
      fieldEls,
      h('div', { class: 'row dialog-buttons' },
        h('button', { onclick: () => close(null) }, 'Abbrechen'), btnEls),
    );
    backdrop.append(modal);
    backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(null); });
    document.addEventListener('keydown', onKey);
    document.body.append(backdrop);
    (firstInput ?? btnEls.find((b) => b.classList.contains('primary')) ?? btnEls[0])?.focus();
  });
}

async function confirmBox(title, text, ok = 'OK', danger = false) {
  return !!(await dialog({ title, text, buttons: [{ label: ok, value: 'ok', primary: !danger, danger }] }));
}

async function textBox(title, text, value = '', ok = 'Speichern', placeholder = '') {
  const r = await dialog({ title, text, fields: [{ type: 'text', name: 'v', value: String(value ?? ''), placeholder }],
    buttons: [{ label: ok, value: 'ok', primary: true }] });
  return r ? r.values.v : null;
}

// ---------- Kopfzeile / Login ----------

function renderUser() {
  const box = document.getElementById('user');
  box.replaceChildren();
  document.getElementById('nav').hidden = !me;
  if (!me) return;
  const meta = me.user_metadata || {};
  const name = meta.custom_claims?.global_name || meta.full_name || meta.name || 'Ich';
  box.append(
    ...[meta.avatar_url && h('img', { class: 'avatar', src: meta.avatar_url, alt: '' }),
      h('span', { class: 'name' }, name),
      h('button', { class: 'small', onclick: () => sb.auth.signOut() }, 'Abmelden')].filter(Boolean),
  );
}

function renderLogin() {
  $app.replaceChildren(
    h('div', { class: 'center stack' },
      h('h1', {}, 'Arcadia Loot'),
      h('p', { class: 'muted' }, 'Loot-Verteilung für Partys auf Arcadia Online – mit aktuellen Marktpreisen.'),
      pendingInvite() ? h('p', {}, 'Du wurdest in eine Party eingeladen. Melde dich an, um beizutreten.') : null,
      h('button', {
        class: 'discord',
        onclick: action(async () => {
          await q(sb.auth.signInWithOAuth({
            provider: 'discord',
            options: { redirectTo: location.origin + location.pathname },
          }));
        }),
      }, 'Mit Discord anmelden'),
    ),
  );
}

// ---------- Routing ----------

const routes = [
  [/^#?\/?$/, viewParties],
  [/^#\/party\/(\d+)$/, viewParty],
  [/^#\/run\/(\d+)$/, viewRun],
  [/^#\/wunschliste$/, viewWishlist],
  [/^#\/einladung\/([0-9a-f]+)$/, viewInvite],
];

// Einladungs-Token über den Discord-Login hinweg merken (der Login-Redirect verliert den #-Teil)
const INVITE_KEY = 'arcadia-loot-invite';
function pendingInvite() {
  try { return localStorage.getItem(INVITE_KEY); } catch { return null; }
}
function setPendingInvite(token) {
  try { token ? localStorage.setItem(INVITE_KEY, token) : localStorage.removeItem(INVITE_KEY); } catch { /* egal */ }
}

let renderSeq = 0;
async function route() {
  renderUser();
  const invite = (location.hash.match(/^#\/einladung\/([0-9a-f]+)$/) || [])[1];
  if (invite) setPendingInvite(invite);
  if (!me) return renderLogin();
  if (!invite && pendingInvite()) { location.hash = `#/einladung/${pendingInvite()}`; return; }
  const hash = location.hash || '#/';
  for (const a of document.querySelectorAll('#nav a')) {
    a.classList.toggle('active', a.getAttribute('href') === hash);
  }
  const match = routes.map(([re, fn]) => [hash.match(re), fn]).find(([m]) => m);
  if (!match) { location.hash = '#/'; return; }
  const seq = ++renderSeq;
  try {
    const view = await match[1](...match[0].slice(1));
    if (seq === renderSeq) {
      $app.replaceChildren(view);
      $app.classList.toggle('wide', match[1] === viewRun);   // Loot-Tabelle braucht Breite
    }
  } catch (e) {
    if (seq === renderSeq) $app.replaceChildren(h('p', { class: 'muted' }, 'Fehler: ' + e.message));
  }
}

const rerender = () => route();
window.addEventListener('hashchange', route);

// ---------- Abrechnung ----------

// Abrechnung eines Runs: Empfänger zahlen den Partypreis (pct % vom Stückpreis) in die Kasse, Rest ist gratis.
// Kasse + Verkaufserlöse werden gleichmäßig auf die Teilnehmer verteilt; Saldo = erhält − zahlt.
// Erwartet interests/participants mit profiles.display_name.
// Verbrauchsmaterialien (consumption: run_consumption-Zeilen mit amount/price) werden vor der Aufteilung
// aus der Kasse erstattet.
function settle({ status, pct, drops, interests, participants, consumption = [] }) {
  const open = status === 'offen' || status === 'muell';
  // Stückpreis: Override des Admins, sonst Marktpreis (nur normale Items), sonst NPC-Verkaufspreis
  const unit = (d) => d.price_override ?? (d.is_plain ? unitPrice(d) : null) ?? npcSell(d.npc_price);
  const value = (d, amount = d.amount) => (unit(d) != null ? unit(d) * amount : null);
  const partyPrice = (d, amount = d.amount) => (unit(d) != null ? Math.round(unit(d) * amount * pct / 100) : null);

  const dropById = new Map(drops.map((d) => [d.id, d]));
  const withInterest = new Set(interests.map((i) => i.drop_id));
  // In der Phase „offen“ zählen nur direkte Zuweisungen, sonst alle zugeteilten Anteile
  const handouts = interests.filter((i) => i.share > 0 && !(open && dropById.get(i.drop_id)?.assigned_to == null));

  const people = new Map(participants.map((p) => [p.user_id, { name: p.profiles.display_name, items: [], pays: 0, paid_at: p.paid_at }]));
  let pot = 0;
  let missingPrice = 0;
  for (const i of handouts) {
    const d = dropById.get(i.drop_id);
    const p = people.get(i.user_id) ?? { name: i.profiles.display_name, items: [], pays: 0 };
    people.set(i.user_id, p);
    p.items.push(`${i.share}× ${d.name}` + (i.source === 'rest' ? ' (Rest)' : ''));
    if (i.source === 'rest') continue;
    const pp = partyPrice(d, i.share);
    if (pp == null) missingPrice++;
    p.pays += pp ?? 0;
    pot += pp ?? 0;
  }
  const sold = drops.filter((d) => !withInterest.has(d.id) && d.sold_price != null);
  const sales = sold.reduce((s, d) => s + d.sold_price, 0);
  const partIds = new Set(participants.map((p) => p.user_id));
  const usedBy = new Map();
  for (const c of consumption) {
    if (partIds.has(c.user_id)) usedBy.set(c.user_id, (usedBy.get(c.user_id) ?? 0) + c.amount * c.price);
  }
  const reimburse = [...usedBy.values()].reduce((s, v) => s + v, 0);
  const shareEach = participants.length ? Math.floor((pot + sales - reimburse) / participants.length) : 0;
  const rows = [...people.entries()]
    .map(([uid, p]) => ({ uid, ...p, used: usedBy.get(uid) ?? 0, gets: partIds.has(uid) ? shareEach + (usedBy.get(uid) ?? 0) : 0 }))
    .map((p) => ({ ...p, saldo: p.gets - p.pays }));
  return { unit, value, partyPrice, handouts, pot, sold, sales, reimburse, shareEach, missingPrice, rows, partIds };
}

// ---------- Partys ----------

// Was beim angemeldeten Nutzer noch offen ist: Anteile abholen, Auszahlung (Saldo) in laufenden Runs
async function openTasks() {
  const [pickups, unpaid] = await Promise.all([
    q(sb.from('interests')
      .select('drop_id, share, source, drops!inner(name, run_id, runs!inner(id, title, status, parties(name)))')
      .eq('user_id', me.id).gt('share', 0).is('picked_up_at', null)
      .in('drops.runs.status', ['abholung', 'verkauf', 'auszahlung'])),
    q(sb.from('run_participants')
      .select('run_id, runs!inner(id, title, status, parties(name, party_price_pct))')
      .eq('user_id', me.id).is('paid_at', null).eq('runs.status', 'auszahlung')),
  ]);

  // Saldo je Run mit Auszahlung berechnen (gleiche Rechnung wie in der Run-Ansicht)
  const runIds = unpaid.map((u) => u.run_id);
  let payouts = [];
  if (runIds.length) {
    const [drops, interests, participants, consumption] = await Promise.all([
      q(sb.from('drop_overview').select('*').in('run_id', runIds)),
      q(sb.from('interests')
        .select('drop_id, user_id, share, source, profiles!interests_user_id_fkey(display_name), drops!inner(run_id)')
        .in('drops.run_id', runIds)),
      q(sb.from('run_participants').select('run_id, user_id, paid_at, profiles!run_participants_user_id_fkey(display_name)')
        .in('run_id', runIds)),
      q(sb.from('run_consumption').select('run_id, user_id, amount, price').in('run_id', runIds)),
    ]);
    payouts = unpaid.map((u) => {
      const calc = settle({
        status: u.runs.status,
        pct: u.runs.parties.party_price_pct,
        drops: drops.filter((d) => d.run_id === u.run_id),
        interests: interests.filter((i) => i.drops.run_id === u.run_id),
        participants: participants.filter((p) => p.run_id === u.run_id),
        consumption: consumption.filter((c) => c.run_id === u.run_id),
      });
      return { run: u.runs, saldo: calc.rows.find((r) => r.uid === me.id)?.saldo ?? 0 };
    });
  }

  const byRun = new Map();
  for (const i of pickups) {
    const r = i.drops.runs;
    if (i.source === 'rest' && r.status !== 'auszahlung') continue;   // Rest wird mit der Auszahlung ausgehändigt
    if (!byRun.has(r.id)) byRun.set(r.id, { run: r, items: [] });
    byRun.get(r.id).items.push(`${zenyFmt.format(i.share)}× ${i.drops.name}` + (i.source === 'rest' ? ' (Rest)' : ''));
  }

  if (!byRun.size && !payouts.length) return null;
  const runLink = (r) => h('a', { href: `#/run/${r.id}` }, r.title, h('span', { class: 'muted small' }, ` · ${r.parties.name}`));
  return h('div', { class: 'cards', style: 'margin-bottom:8px' },
    byRun.size ? h('div', { class: 'panel', style: 'border-color:var(--accent)' },
      h('strong', {}, 'Abholen'),
      h('ul', { class: 'list' }, [...byRun.values()].map(({ run, items }) => h('li', { style: 'display:block' },
        runLink(run),
        h('div', { class: 'small muted' }, items.join(', ')),
      ))),
    ) : null,
    payouts.length ? h('div', { class: 'panel', style: 'border-color:var(--accent)' },
      h('strong', {}, 'Auszahlung'),
      h('ul', { class: 'list' }, payouts.map(({ run, saldo }) => h('li', { style: 'display:block' },
        runLink(run),
        h('div', { class: 'small', style: `color:var(${saldo < 0 ? '--bad' : '--good'})` },
          saldo < 0 ? `Du zahlst ${zeny(-saldo)} in die Kasse` : saldo > 0 ? `Du bekommst ${zeny(saldo)}` : 'Ausgeglichen – nichts zu zahlen'),
      ))),
    ) : null,
  );
}

async function viewParties() {
  const [parties, tasks] = await Promise.all([
    q(sb.from('parties')
      .select('id, name, created_at, party_members(count), runs(count)')
      .order('created_at', { ascending: false })),
    openTasks(),
  ]);

  const name = h('input', { type: 'text', placeholder: 'Name der neuen Party', maxlength: 60 });
  const create = action(async () => {
    if (!name.value.trim()) return name.focus();
    const p = await q(sb.from('parties').insert({ name: name.value.trim() }).select('id').single());
    location.hash = `#/party/${p.id}`;
  });
  name.addEventListener('keydown', (e) => e.key === 'Enter' && create(e));

  return h('div', {},
    tasks ? h('h1', {}, 'Offen bei dir') : null,
    tasks,
    h('h1', { style: tasks ? 'margin-top:24px' : '' }, 'Meine Partys'),
    parties.length
      ? h('div', { class: 'cards' }, parties.map((p) =>
          h('a', { class: 'panel card', href: `#/party/${p.id}` },
            h('strong', {}, p.name),
            h('div', { class: 'muted small' },
              `${p.party_members[0]?.count ?? 0} Mitglieder · ${p.runs[0]?.count ?? 0} Runs`),
          )))
      : h('p', { class: 'muted' }, 'Du bist noch in keiner Party. Lege eine an oder lass dich von einem Admin einer Party hinzufügen.'),
    h('h2', {}, 'Neue Party'),
    h('div', { class: 'row' }, name, h('button', { class: 'primary', onclick: create }, 'Anlegen')),
  );
}

const ROLES = { admin: 'Admin', verkaeufer: 'Verkäufer', teilnehmer: 'Teilnehmer' };
const ROLE_ORDER = { admin: 0, verkaeufer: 1, teilnehmer: 2 };
const byRoleAndName = (a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role]
  || a.profiles.display_name.localeCompare(b.profiles.display_name);

// Zeny-Eingabe: "2.300", "2300 z" usw. → Zahl; leer → null
function parseZeny(text) {
  const digits = String(text ?? '').replace(/[^\d]/g, '');
  return digits === '' ? null : Number(digits);
}

async function viewParty(id) {
  id = Number(id);
  const [party, members, runs, trash, consumables, consumableSets] = await Promise.all([
    q(sb.from('parties').select('id, name, created_by, party_price_pct').eq('id', id).maybeSingle()),
    q(sb.from('party_members').select('user_id, role, profiles(display_name, avatar_url)').eq('party_id', id)),
    q(sb.from('runs').select('id, title, status, created_at, drops(count)').eq('party_id', id)
      .order('created_at', { ascending: false })),
    q(sb.from('party_trash').select('item_id, items(name, type, icon, slots, npc_price)').eq('party_id', id)),
    q(sb.from('party_consumables').select('item_id, price, items(name, type, icon, slots)').eq('party_id', id)),
    q(sb.from('party_consumable_sets').select('id, name, item_ids').eq('party_id', id).order('name')),
  ]);
  if (!party) return h('p', { class: 'muted' }, 'Party nicht gefunden oder kein Zugriff.');

  const isAdmin = members.some((m) => m.user_id === me.id && m.role === 'admin');
  // Einladungslinks: nur Admins und der Ersteller der Party (gleiche Regel wie can_invite in der DB)
  const canInvite = isAdmin || party.created_by === me.id;
  const invites = canInvite
    ? await q(sb.from('party_invites').select('token, expires_at, uses, created_at').eq('party_id', id)
        .gt('expires_at', new Date().toISOString()).order('created_at', { ascending: false }))
    : [];
  members.sort(byRoleAndName);

  // Runs
  const title = h('input', { type: 'text', placeholder: 'z. B. Glast Heim, 23.10.', maxlength: 80 });
  const createRun = action(async () => {
    if (!title.value.trim()) return title.focus();
    const r = await q(sb.from('runs').insert({ party_id: id, title: title.value.trim() }).select('id').single());
    location.hash = `#/run/${r.id}`;
  });
  title.addEventListener('keydown', (e) => e.key === 'Enter' && createRun(e));

  const runList = runs.length
    ? h('ul', { class: 'list' }, runs.map((r) => h('li', {},
        h('a', { href: `#/run/${r.id}` }, r.title),
        statusBadge(r.status),
        h('span', { class: 'muted small', style: 'margin-left:auto' }, `${r.drops[0]?.count ?? 0} Drops · ${date(r.created_at)}`),
      )))
    : h('p', { class: 'muted' }, 'Noch keine Runs.');

  // Mitglieder
  const roleControl = (m) => {
    if (!isAdmin) return h('span', { class: 'badge' + (m.role === 'admin' ? ' warn' : '') }, ROLES[m.role]);
    const sel = h('select', {}, Object.entries(ROLES).map(([v, label]) => h('option', { value: v }, label)));
    sel.value = m.role;
    sel.addEventListener('change', async () => {
      try {
        await q(sb.from('party_members').update({ role: sel.value }).eq('party_id', id).eq('user_id', m.user_id));
        toast(`${m.profiles.display_name} ist jetzt ${ROLES[sel.value]}`);
      } catch (e) { toast(e.message, true); }
      rerender();
    });
    return sel;
  };

  const memberList = h('ul', { class: 'list' }, members.map((m) => h('li', {},
    m.profiles.avatar_url ? h('img', { class: 'avatar', src: m.profiles.avatar_url, alt: '' }) : null,
    h('span', {}, m.profiles.display_name),
    h('span', { class: 'row', style: 'margin-left:auto' },
      roleControl(m),
      m.user_id === me.id
        ? h('button', {
            class: 'small danger',
            onclick: action(async () => {
              if (!await confirmBox('Party verlassen', `Party „${party.name}“ wirklich verlassen?`, 'Verlassen', true)) return;
              await q(sb.from('party_members').delete().eq('party_id', id).eq('user_id', me.id));
              location.hash = '#/';
            }),
          }, 'Verlassen')
        : isAdmin
          ? h('button', {
              class: 'small danger',
              onclick: action(async () => {
                if (!await confirmBox('Mitglied entfernen', `${m.profiles.display_name} aus der Party entfernen?`, 'Entfernen', true)) return;
                await q(sb.from('party_members').delete().eq('party_id', id).eq('user_id', m.user_id));
                rerender();
              }),
            }, 'Entfernen')
          : null,
    ),
  )));

  let addMember = null;
  if (isAdmin) {
    const search = h('input', { type: 'search', placeholder: 'Spieler suchen (Discord-Name)' });
    const results = h('ul', { class: 'list' });
    const memberIds = new Set(members.map((m) => m.user_id));
    search.addEventListener('input', debounce(async () => {
      const term = search.value.trim();
      if (term.length < 2) return results.replaceChildren();
      try {
        const found = await q(sb.from('profiles').select('id, display_name, avatar_url')
          .ilike('display_name', `%${term}%`).limit(10));
        results.replaceChildren(...found.filter((p) => !memberIds.has(p.id)).map((p) => h('li', {},
          p.avatar_url ? h('img', { class: 'avatar', src: p.avatar_url, alt: '' }) : null,
          h('span', {}, p.display_name),
          h('button', {
            class: 'small', style: 'margin-left:auto',
            onclick: action(async () => {
              await q(sb.from('party_members').insert({ party_id: id, user_id: p.id }));
              toast(`${p.display_name} hinzugefügt`);
              rerender();
            }),
          }, 'Hinzufügen'),
        )));
        if (!results.children.length) results.append(h('li', { class: 'muted small' }, 'Niemand gefunden.'));
      } catch (e) { toast(e.message, true); }
    }, 300));
    addMember = h('div', { class: 'stack', style: 'margin-top:12px' },
      search, results,
      h('p', { class: 'muted small' }, 'Nur Spieler, die sich schon einmal angemeldet haben, sind auffindbar.'));
  }

  // Partypreis
  let priceSetting;
  if (isAdmin) {
    const pct = h('input', { type: 'number', min: 0, max: 100, value: party.party_price_pct, class: 'amount-input' });
    priceSetting = h('div', { class: 'row' },
      h('span', {}, 'Partypreis'), numberStepper(pct), h('span', {}, '% vom Marktpreis'),
      h('button', {
        class: 'small',
        onclick: action(async () => {
          await q(sb.from('parties').update({ party_price_pct: Number(pct.value) }).eq('id', id));
          toast('Partypreis gespeichert');
          rerender();
        }),
      }, 'Speichern'));
  } else {
    priceSetting = h('span', {}, `Partypreis: ${party.party_price_pct} % vom Marktpreis`);
  }

  const rename = isAdmin && h('button', {
    class: 'link small', title: 'Party umbenennen',
    onclick: action(async () => {
      const n = await textBox('Party umbenennen', null, party.name);
      if (!n || !n.trim()) return;
      await q(sb.from('parties').update({ name: n.trim() }).eq('id', id));
      rerender();
    }),
  }, '✎');

  const del = isAdmin && h('button', {
    class: 'small danger',
    onclick: action(async () => {
      if (!await confirmBox('Party löschen', `Party „${party.name}“ mit allen Runs endgültig löschen? Das lässt sich nicht rückgängig machen.`, 'Endgültig löschen', true)) return;
      await q(sb.from('parties').delete().eq('id', id));
      location.hash = '#/';
    }),
  }, 'Party löschen');

  // Verbrauchsmaterialien: Preisliste der Party (Admins pflegen, alle sehen)
  consumables.sort(byCategory((c) => c.items?.type, (c) => c.items?.name, (c) => c.item_id));
  const consumableIds = new Set(consumables.map((c) => c.item_id));
  // Preise legen nur Admins fest; leer = „Preis fehlt“ (Verbrauch wird dann mit 0 z erstattet)
  const savePrice = async (itemId, input) => {
    const price = parseZeny(input.value);
    await q(sb.from('party_consumables').update({ price }).eq('party_id', id).eq('item_id', itemId));
    input.defaultValue = price == null ? '' : zenyFmt.format(price);
    toast(price == null ? 'Preis entfernt' : 'Preis gespeichert');
    rerender();
  };
  const missingPrices = consumables.filter((c) => c.price == null).length;
  const consumableList = consumables.length
    ? h('ul', { class: 'list' }, consumables.map((c) => {
        const inp = h('input', { type: 'text', inputmode: 'numeric', class: 'price-input', placeholder: 'Preis fehlt',
          value: c.price == null ? '' : zenyFmt.format(c.price) });
        const save = action(() => savePrice(c.item_id, inp));
        inp.addEventListener('keydown', (e) => e.key === 'Enter' && save(e));
        return h('li', {},
          icon(c.items?.icon),
          h('span', {}, (c.items?.name ?? `#${c.item_id}`) + (c.items?.slots ? ` [${c.items.slots}]` : '')),
          h('span', { class: 'row', style: 'margin-left:auto;flex-wrap:nowrap' },
            isAdmin ? [inp, h('button', { class: 'link small', title: 'Preis übernehmen', onclick: save }, '✎'),
              h('button', {
                class: 'small danger',
                onclick: action(async () => {
                  if (!await confirmBox('Verbrauchsmaterial entfernen', `${c.items?.name ?? c.item_id} von der Preisliste nehmen? ` +
                    'Bereits eingetragener Verbrauch in Runs bleibt erhalten.', 'Entfernen', true)) return;
                  await q(sb.from('party_consumables').delete().eq('party_id', id).eq('item_id', c.item_id));
                  rerender();
                }),
              }, 'Entfernen')]
              : c.price == null ? h('span', { class: 'badge warn' }, 'Preis fehlt') : h('strong', {}, zeny(c.price))));
      }))
    : h('p', { class: 'muted small', style: 'margin:0' }, 'Noch keine Verbrauchsmaterialien hinterlegt.');
  let consumableAdd = null;
  if (members.some((m) => m.user_id === me.id)) {
    const search = h('input', { type: 'search', placeholder: 'Verbrauchsmaterial hinzufügen (Name oder ID)' });
    const results = h('ul', { class: 'list' });
    search.addEventListener('input', debounce(async () => {
      const term = search.value.trim();
      if (term.length < 2 && !/^[0-9]+$/.test(term)) return results.replaceChildren();
      try {
        let query = sb.from('items').select('item_id, name, icon, slots').limit(15);
        query = /^[0-9]+$/.test(term) ? query.eq('item_id', Number(term)) : query.ilike('name', `%${term}%`).order('name');
        const found = await q(query);
        results.replaceChildren(...found.map((it) => {
          // Nicht-Admins nehmen Materialien ohne Preis auf, den Preis trägt ein Admin nach
          const price = isAdmin ? h('input', { type: 'text', inputmode: 'numeric', class: 'price-input', placeholder: 'Preis' }) : null;
          const add = action(async () => {
            const value = price ? parseZeny(price.value) : null;
            await q(sb.from('party_consumables').insert({ party_id: id, item_id: it.item_id, price: value }));
            toast(value == null ? `${it.name} hinzugefügt – Preis legt ein Admin fest` : `${it.name} hinzugefügt`);
            rerender();
          });
          price?.addEventListener('keydown', (e) => e.key === 'Enter' && add(e));
          return h('li', {},
            icon(it.icon),
            h('span', {}, it.name + (it.slots ? ` [${it.slots}]` : '')),
            h('span', { class: 'muted small' }, `#${it.item_id}`),
            consumableIds.has(it.item_id)
              ? h('span', { class: 'badge', style: 'margin-left:auto' }, 'schon in der Liste')
              : h('span', { class: 'row', style: 'margin-left:auto;flex-wrap:nowrap' }, price, h('button', { class: 'small', onclick: add }, 'Hinzufügen')));
        }));
        if (!found.length) results.append(h('li', { class: 'muted small' }, 'Nichts gefunden.'));
      } catch (e) { toast(e.message, true); }
    }, 300));
    consumableAdd = h('div', { class: 'stack', style: 'margin-top:12px' }, search, results);
  }
  // Sets: Eingabehilfe, z. B. Bomb Set = Acid Bottle + Bottle Grenade (im Run wird jedes Item um N erhöht)
  const consumableName = (itemId) => consumables.find((c) => c.item_id === itemId)?.items?.name ?? `#${itemId}`;
  const setList = consumableSets.length
    ? h('ul', { class: 'list' }, consumableSets.map((st) => h('li', {},
        h('strong', {}, st.name),
        h('span', { class: 'muted small' }, st.item_ids.map(consumableName).join(' + ')),
        h('span', { class: 'muted small', style: 'margin-left:auto' },
          zeny(st.item_ids.reduce((sum, itemId) => sum + (consumables.find((c) => c.item_id === itemId)?.price ?? 0), 0))),
        isAdmin ? h('button', {
          class: 'small danger',
          onclick: action(async () => {
            if (!await confirmBox('Set entfernen', `Set „${st.name}“ entfernen? Eingetragener Verbrauch bleibt.`, 'Entfernen', true)) return;
            await q(sb.from('party_consumable_sets').delete().eq('id', st.id));
            rerender();
          }),
        }, 'Entfernen') : null)))
    : null;
  let setAdd = null;
  if (isAdmin && consumables.length >= 2) {
    setAdd = h('button', {
      class: 'small',
      onclick: action(async () => {
        const r = await dialog({
          title: 'Set anlegen',
          text: 'Ein Set trägt im Run mit einer Eingabe mehrere Materialien ein (je 1 Stück pro Set).',
          fields: [
            { type: 'text', name: 'name', value: '', placeholder: 'Name, z. B. Bomb Set' },
            ...consumables.map((c) => ({ type: 'check', name: `i${c.item_id}`, value: false, label: c.items?.name ?? `#${c.item_id}` })),
          ],
          buttons: [{ label: 'Anlegen', value: 'ok', primary: true }],
        });
        if (!r) return;
        const itemIds = consumables.filter((c) => r.values[`i${c.item_id}`]).map((c) => c.item_id);
        if (!r.values.name?.trim()) return toast('Bitte einen Namen angeben', true);
        if (itemIds.length < 2) return toast('Ein Set braucht mindestens zwei Materialien', true);
        await q(sb.from('party_consumable_sets').insert({ party_id: id, name: r.values.name.trim(), item_ids: itemIds }));
        rerender();
      }),
    }, 'Set anlegen');
  }

  const consumableBox = h('div', {},
    h('h2', {}, `Verbrauchsmaterialien (${consumables.length})`),
    h('div', { class: 'panel' },
      h('p', { class: 'muted small', style: 'margin-top:0' },
        'Preis pro Stück, mit dem der Verbrauch eines Teilnehmers in der Abrechnung aus der Kasse erstattet wird. ' +
        'Preisänderungen gelten für alle Runs, die noch nicht in der Auszahlung sind. Neue Materialien kann jedes ' +
        'Mitglied aufnehmen, den Preis legen Admins fest.'),
      missingPrices ? h('p', { class: 'small', style: 'color:var(--accent);margin-top:0' },
        `${missingPrices} Material(ien) ohne Preis – Verbrauch davon wird mit 0 z erstattet, bis ein Admin den Preis einträgt.`) : null,
      consumableList, consumableAdd,
      consumableSets.length || setAdd ? h('div', { style: 'margin-top:14px' },
        h('div', { class: 'row spread' }, h('strong', {}, 'Sets'), setAdd),
        setList ?? h('p', { class: 'muted small', style: 'margin:4px 0 0' }, 'Noch keine Sets.')) : null));

  // Einladungslinks
  let inviteBox = null;
  if (canInvite) {
    const inviteUrl = (token) => `${location.origin}${location.pathname}#/einladung/${token}`;
    const copy = async (url) => {
      try { await navigator.clipboard.writeText(url); toast('Link kopiert'); }
      catch { toast('Kopieren nicht möglich – Link bitte markieren und kopieren', true); }
    };
    const create = action(async () => {
      const r = await dialog({
        title: 'Einladungslink erstellen',
        text: 'Wer den Link öffnet und sich mit Discord anmeldet, kann der Party als Teilnehmer beitreten.',
        fields: [{ type: 'radio', name: 'days', value: '7', options: [
          { value: '1', label: '1 Tag' }, { value: '7', label: '7 Tage' }, { value: '30', label: '30 Tage' }] }],
        buttons: [{ label: 'Erstellen', value: 'ok', primary: true }],
      });
      if (!r) return;
      const token = await q(sb.rpc('create_invite', { p_party: id, p_days: Number(r.values.days) }));
      await copy(inviteUrl(token));
      rerender();
    });
    inviteBox = h('div', {},
      h('div', { class: 'row spread' },
        h('h2', {}, `Einladungslinks (${invites.length})`),
        h('button', { class: 'small', onclick: create }, 'Einladungslink erstellen')),
      h('div', { class: 'panel' },
        invites.length
          ? h('ul', { class: 'list' }, invites.map((inv) => {
              const field = h('input', { type: 'text', readonly: true, value: inviteUrl(inv.token) });
              field.addEventListener('focus', () => field.select());
              return h('li', {},
                field,
                h('span', { class: 'muted small', style: 'white-space:nowrap' },
                  `bis ${date(inv.expires_at)} · ${inv.uses}× benutzt`),
                h('button', { class: 'small', onclick: () => copy(inviteUrl(inv.token)) }, 'Kopieren'),
                h('button', {
                  class: 'small danger',
                  onclick: action(async () => {
                    if (!await confirmBox('Link widerrufen', 'Der Link funktioniert danach nicht mehr. Wer schon beigetreten ist, bleibt Mitglied.',
                      'Widerrufen', true)) return;
                    await q(sb.from('party_invites').delete().eq('token', inv.token));
                    rerender();
                  }),
                }, 'Widerrufen'));
            }))
          : h('p', { class: 'muted small', style: 'margin:0' },
              'Noch kein aktiver Link. Ein Link lädt neue Spieler ein – sie müssen sich vorher nicht angemeldet haben.')),
    );
  }

  // Müll-Liste: Items, die in der Phase „Müll verkaufen“ automatisch an NPC gehen
  trash.sort(byCategory((t) => t.items?.type, (t) => t.items?.name, (t) => t.item_id));
  const trashIds = new Set(trash.map((t) => t.item_id));
  let trashAdd = null;
  if (isAdmin) {
    const search = h('input', { type: 'search', placeholder: 'Item zur Müll-Liste hinzufügen (Name oder ID)' });
    const results = h('ul', { class: 'list' });
    search.addEventListener('input', debounce(async () => {
      const term = search.value.trim();
      if (term.length < 2 && !/^\d+$/.test(term)) return results.replaceChildren();
      try {
        let query = sb.from('items').select('item_id, name, icon, slots, npc_price').limit(15);
        query = /^\d+$/.test(term) ? query.eq('item_id', Number(term)) : query.ilike('name', `%${term}%`).order('name');
        const found = await q(query);
        results.replaceChildren(...found.map((it) => h('li', {},
          icon(it.icon),
          h('span', {}, it.name + (it.slots ? ` [${it.slots}]` : '')),
          h('span', { class: 'muted small' }, `#${it.item_id} · NPC ${zeny(npcSell(it.npc_price))}`),
          trashIds.has(it.item_id)
            ? h('span', { class: 'badge', style: 'margin-left:auto' }, 'schon Müll')
            : h('button', {
                class: 'small', style: 'margin-left:auto',
                onclick: action(async () => {
                  await q(sb.from('party_trash').insert({ party_id: id, item_id: it.item_id }));
                  toast(`${it.name} ist jetzt Müll`);
                  rerender();
                }),
              }, 'Als Müll'),
        )));
        if (!found.length) results.append(h('li', { class: 'muted small' }, 'Nichts gefunden.'));
      } catch (e) { toast(e.message, true); }
    }, 300));
    trashAdd = h('div', { class: 'stack', style: 'margin-top:12px' }, search, results);
  }
  const trashList = trash.length
    ? h('ul', { class: 'list' }, trash.map((t) => h('li', {},
        icon(t.items?.icon),
        h('span', {}, (t.items?.name ?? `#${t.item_id}`) + (t.items?.slots ? ` [${t.items.slots}]` : '')),
        h('span', { class: 'muted small' }, `NPC ${zeny(npcSell(t.items?.npc_price))}`),
        isAdmin ? h('button', {
          class: 'small danger', style: 'margin-left:auto',
          onclick: action(async () => {
            await q(sb.from('party_trash').delete().eq('party_id', id).eq('item_id', t.item_id));
            rerender();
          }),
        }, 'Entfernen') : null,
      )))
    : h('p', { class: 'muted small' }, 'Noch keine Items als Müll markiert.');

  return h('div', {},
    h('p', { class: 'small' }, h('a', { href: '#/' }, '← Partys')),
    h('div', { class: 'row spread' }, h('h1', {}, party.name, rename), del),
    h('div', { class: 'muted small' }, priceSetting),
    h('h2', {}, 'Runs'),
    h('div', { class: 'row', style: 'margin-bottom:10px' }, title,
      h('button', { class: 'primary', onclick: createRun }, 'Neuer Run')),
    h('div', { class: 'panel' }, runList),
    h('h2', {}, `Mitglieder (${members.length})`),
    h('div', { class: 'panel' }, memberList, addMember),
    inviteBox,
    consumableBox,
    h('div', { class: 'row spread' },
      h('h2', {}, `Müll-Liste (${trash.length})`),
      isAdmin && trash.length ? h('button', {
        class: 'small danger',
        onclick: action(async () => {
          if (!await confirmBox('Müll-Liste leeren', `Alle ${trash.length} Einträge von der Müll-Liste der Party entfernen? ` +
            'Bereits verkaufter Müll in Runs bleibt verkauft.', 'Liste leeren', true)) return;
          await q(sb.from('party_trash').delete().eq('party_id', id));
          toast('Müll-Liste geleert');
          rerender();
        }),
      }, 'Müll-Liste leeren') : null),
    h('div', { class: 'panel' },
      h('p', { class: 'muted small', style: 'margin-top:0' },
        'Müll wird beim Würfeln automatisch an NPC verkauft – außer bei Wunschlisten-Konflikt, Interesse oder Zuweisung.'),
      trashList, trashAdd),
    h('p', { class: 'muted small' },
      'Admin: Mitglieder, Rollen, Partypreis, Müll-Liste, alle Runs, Preise überschreiben, Items zuweisen. ' +
      'Verkäufer: Verkaufserlöse erfassen. Teilnehmer: Interesse eintragen, eigene Runs anlegen.'),
  );
}

// ---------- Run ----------

const PHASES = ['offen', 'muell', 'abholung', 'verkauf', 'auszahlung', 'beendet'];
const PHASE_LABEL = {
  offen: 'Loot & Interessen', muell: 'Müll verkauft', abholung: 'Abholung', verkauf: 'Verkauf & Rest',
  auszahlung: 'Auszahlung', beendet: 'Beendet',
};
const statusBadge = (status) => h('span', {
  class: 'badge ' + (status === 'beendet' ? '' : status === 'offen' || status === 'muell' ? 'warn' : 'good'),
}, PHASE_LABEL[status]);

// Fortschrittsleiste: Erstellen → Loot → Müll → Würfeln → Abholung → Verkauf/Rest → Auszahlung → Beendet
function stepper(status, hasDrops) {
  const phase = PHASES.indexOf(status);
  const steps = [
    ['Erstellt', true],
    ['Loot befüllt', hasDrops],
    ['Müll verkauft', phase >= 2],
    ['Ausgewürfelt', phase >= 2],
    ['Abholung', phase > 2],
    ['Verkauf & Rest', phase > 3],
    ['Auszahlung', phase > 4],
    ['Beendet', phase >= 5],
  ];
  // hervorgehoben wird die aktuelle Phase („Ausgewürfelt“ ist nur der Übergang und nie aktuell)
  const current = { offen: hasDrops ? 1 : 0, muell: 2, abholung: 4, verkauf: 5, auszahlung: 6, beendet: 7 }[status];
  return h('ol', { class: 'stepper' }, steps.map(([label, done], i) =>
    h('li', { class: i === current ? 'current' : done ? 'done' : '' }, label)));
}

async function viewRun(id) {
  id = Number(id);
  const run = await q(sb.from('runs')
    .select('id, title, status, created_by, created_at, rolled_at, finished_at, party_id, parties(name, party_price_pct)')
    .eq('id', id).maybeSingle());
  if (!run) return h('p', { class: 'muted' }, 'Run nicht gefunden oder kein Zugriff.');

  // interests und run_participants haben je zwei FKs auf profiles → Beziehung explizit benennen
  const [drops, interests, members, participants, wishlist] = await Promise.all([
    q(sb.from('drop_overview').select('*').eq('run_id', id).order('pos'))
      .then((list) => list.sort(byCategory((d) => d.item_type, (d) => d.name, (d) => d.item_id))),
    q(sb.from('interests')
      .select('drop_id, user_id, roll, share, source, picked_up_at, profiles!interests_user_id_fkey(display_name), drops!inner(run_id)')
      .eq('drops.run_id', id)),
    q(sb.from('party_members').select('user_id, role, profiles(display_name)').eq('party_id', run.party_id)),
    q(sb.from('run_participants').select('user_id, paid_at, profiles!run_participants_user_id_fkey(display_name)').eq('run_id', id)),
    q(sb.from('wishlist').select('item_id')),
  ]);
  const [consumables, consumption, consumableSets] = await Promise.all([
    q(sb.from('party_consumables').select('item_id, price, items(name, type, icon)').eq('party_id', run.party_id)),
    q(sb.from('run_consumption').select('user_id, item_id, amount, price').eq('run_id', id)),
    q(sb.from('party_consumable_sets').select('id, name, item_ids').eq('party_id', run.party_id).order('name')),
  ]);
  // Verbrauch aus den letzten 10 Runs der Party: pro Nutzer die Materialien, die er schon einmal eingetragen hat,
  // werden in der Verbrauchskarte als leere Zeilen vorgeblendet (nur bis zur Auszahlung gebraucht)
  let usualUse = new Map();
  if (['offen', 'muell', 'abholung', 'verkauf'].includes(run.status)) {
    const prevRuns = await q(sb.from('runs').select('id').eq('party_id', run.party_id).neq('id', id)
      .order('created_at', { ascending: false }).limit(10));
    if (prevRuns.length) {
      const prev = await q(sb.from('run_consumption').select('user_id, item_id').in('run_id', prevRuns.map((r) => r.id)));
      for (const c of prev) {
        if (!usualUse.has(c.user_id)) usualUse.set(c.user_id, new Set());
        usualUse.get(c.user_id).add(c.item_id);
      }
    }
  }
  // Historie der letzten 10 Runs: was wurde mit übrigen Items gemacht → Vorbelegung in „Verkauf & Rest“
  const trends = run.status === 'verkauf' ? await q(sb.rpc('leftover_trends', { p_run: id })) : [];
  const trendBy = new Map(trends.map((t) => [t.item_id, t]));
  // Müll-Liste der Party und Wunschlisten-Konflikte (Müll wird in „Loot & Interessen“ markiert)
  // Müll-Liste wird immer gebraucht (Markieren in „offen“, danach Filter „Müll ausblenden“)
  const [trashRows, conflicts] = await Promise.all([
    q(sb.from('party_trash').select('item_id').eq('party_id', run.party_id)),
    run.status === 'offen' ? q(sb.rpc('wishlist_conflicts', { p_run: id })) : [],
  ]);
  const trash = new Set(trashRows.map((t) => t.item_id));
  // Nach dem Beenden: Items, die in den letzten 10 Runs immer an NPC gingen, als Müll vorschlagen (nur Admins)
  const isAdminHere = members.some((m) => m.user_id === me.id && m.role === 'admin');
  const suggestions = run.status === 'beendet' && isAdminHere ? await q(sb.rpc('trash_suggestions', { p_run: id })) : [];
  const conflictBy = new Map(conflicts.map((c) => [c.drop_id, c.names]));

  const status = run.status;
  const open = status === 'offen' || status === 'muell';          // vor dem Würfeln
  const trashPhase = status === 'offen';                          // Müll markieren
  const finished = status === 'beendet';
  const myRole = members.find((m) => m.user_id === me.id)?.role;
  const isAdmin = myRole === 'admin';
  const isSeller = isAdmin || myRole === 'verkaeufer';
  const canManage = run.created_by === me.id || isAdmin;
  const canAdvance = canManage || isSeller;
  const amParticipant = participants.some((p) => p.user_id === me.id);
  const pct = run.parties.party_price_pct;
  participants.sort((a, b) => a.profiles.display_name.localeCompare(b.profiles.display_name));
  const wished = new Set(wishlist.map((w) => w.item_id));
  const dropById = new Map(drops.map((d) => [d.id, d]));
  const byDrop = new Map();
  for (const i of interests) {
    if (!byDrop.has(i.drop_id)) byDrop.set(i.drop_id, []);
    byDrop.get(i.drop_id).push(i);
  }
  for (const list of byDrop.values()) {
    list.sort((a, b) => (b.roll ?? 0) - (a.roll ?? 0) || a.profiles.display_name.localeCompare(b.profiles.display_name));
  }

  const calc = settle({ status, pct, drops, interests, participants, consumption });
  const { unit, value, partyPrice, handouts } = calc;
  const total = drops.reduce((s, d) => s + (value(d) ?? 0), 0);
  const leftovers = drops.filter((d) => !byDrop.has(d.id));          // ohne Empfänger
  const unsold = leftovers.filter((d) => d.sold_price == null);
  // Müll ohne NPC-Preis ist kein Konflikt: er wird beim Weiter-Klick mit 0 z entsorgt
  const trashBlock = (d) => (conflictBy.has(d.id) ? 'wunschliste' : d.assigned_to != null ? 'zuweisung'
    : byDrop.has(d.id) ? 'interesse' : null);
  // als Funktion, weil die Müll-Markierung ohne Neuladen geändert wird
  const trashToSell = () => (trashPhase ? drops.filter((d) => trash.has(d.item_id) && d.sold_price == null && !trashBlock(d)) : []);

  // Einträge für die Dialog-Listen: jedes betroffene Item einzeln, damit man es in der Tabelle findet
  const dropLabel = (d) => `${zenyFmt.format(d.amount)}× ${d.name}`;
  const shareLabel = (i) => `${i.profiles.display_name}: ${zenyFmt.format(i.share)}× ${dropById.get(i.drop_id).name}` +
    (i.source === 'rest' ? ' (Rest)' : '');
  const conflictLabel = (d) => `⚠ ${dropLabel(d)} – ` + {
    wunschliste: `auf der Wunschliste von ${(conflictBy.get(d.id) || []).join(', ')}`,
    interesse: `Interesse von ${(byDrop.get(d.id) || []).map((i) => i.profiles.display_name).join(', ')}`,
    zuweisung: 'direkt zugewiesen',
  }[trashBlock(d)];

  const goTo = async (to) => {
    const n = await q(sb.rpc('set_run_status', { p_run: id, p_status: to }));
    rerender();
    return n;
  };
  const changeStatus = (to) => action(async () => {
    if (await resolvePendingPrices()) await goTo(to);
  });

  // Vor jedem Phasenwechsel: geänderte, aber noch nicht übernommene Stückpreise übernehmen oder verwerfen
  const priceInputs = [];
  const pendingPrices = () => priceInputs.filter(({ inp }) =>
    inp.value.trim() !== inp.defaultValue.trim() && parseZeny(inp.value) !== parseZeny(inp.defaultValue));
  const resolvePendingPrices = async () => {
    const list = pendingPrices();
    if (!list.length) return true;
    const r = await dialog({
      title: 'Nicht übernommene Preise',
      text: `${list.length} Stückpreis(e) wurden geändert, aber noch nicht mit ✎ übernommen.`,
      items: list.map(({ d, inp }) => `${d.name}: ${inp.defaultValue || 'Marktpreis'} → ${inp.value.trim() || 'Marktpreis'}`),
      buttons: [{ label: 'Verwerfen', value: 'drop' }, { label: 'Übernehmen', value: 'save', primary: true }],
    });
    if (!r) return false;
    if (r.button === 'save') {
      for (const { d, inp } of list) await q(sb.rpc('set_price', { p_drop: d.id, p_price: parseZeny(inp.value) }));
    }
    return true;
  };

  // Behebungen, die die Phasen-Dialoge anbieten
  const markPicked = async (list) => {
    for (const i of list) await q(sb.rpc('set_picked_up', { p_drop: i.drop_id, p_user: i.user_id, p_done: true }));
  };
  const sellNpc = async (list) => {
    for (const d of list) await q(sb.rpc('sell_to_npc', { p_drop: d.id }));
  };
  const splitRest = async (list) => {
    if (list.length) await q(sb.rpc('split_rest', { p_run: id, p_drops: list.map((d) => d.id) }));
  };
  const npcSum = (list) => list.reduce((s, d) => s + d.amount * npcSell(d.npc_price), 0);

  // ----- Kopf mit Phasen-Aktionen -----
  const phaseButtons = [];
  if (status === 'offen' && canAdvance && drops.length) {
    phaseButtons.push(h('button', {
      class: 'primary',
      onclick: action(async () => {
        if (!await resolvePendingPrices()) return;
        await trashSaving();   // noch laufende Müll-Markierungen abwarten
        const sell = trashToSell();
        const blocked = drops.filter((d) => trash.has(d.item_id) && d.sold_price == null && trashBlock(d));
        const r = await dialog({
          title: 'Weiter: Müll verkaufen',
          text: sell.length
            ? [(() => { const n = sell.filter((d) => npcSell(d.npc_price) != null).length;
                return n ? `${n} Müll-Drop(s) werden für ${zeny(npcSum(sell))} an NPC verkauft.` : ''; })(),
              (() => { const n = sell.filter((d) => npcSell(d.npc_price) == null).length;
                return n ? `${n} ohne NPC-Preis werden entsorgt.` : ''; })()].filter(Boolean).join(' ')
            : 'Es ist kein Müll zu verkaufen.',
          items: [
            ...sell.map((d) => `${zenyFmt.format(d.amount)}× ${d.name} → ` +
              (npcSell(d.npc_price) != null ? zeny(d.amount * npcSell(d.npc_price)) : 'entsorgt (kein NPC-Preis)')),
            ...(blocked.length ? [`${blocked.length} Müll-Drop(s) bleiben wegen Konflikt:`, ...blocked.map(conflictLabel)] : []),
          ],
          buttons: [{ label: sell.length ? 'Müll verkaufen & weiter' : 'Weiter', value: 'go', primary: true }],
        });
        if (!r) return;
        const n = await goTo('muell');
        toast(n ? `${n} Müll-Drop(s) an NPC verkauft` : 'Weiter – kein Müll verkauft');
      }),
    }, 'Weiter: Müll verkaufen →'));
  }
  if (status === 'muell' && canAdvance) {
    phaseButtons.push(h('button', {
      class: 'small',
      onclick: action(async () => {
        if (!await resolvePendingPrices()) return;
        if (await confirmBox('Zurück zu „Loot & Interessen“',
          'Die Müll-Verkäufe dieses Runs werden rückgängig gemacht.', 'Zurück')) await goTo('offen');
      }),
    }, `← ${PHASE_LABEL.offen}`));
  }
  if (status === 'muell' && canManage) {
    phaseButtons.push(h('button', {
      class: 'primary',
      onclick: action(async () => {
        if (!await resolvePendingPrices()) return;
        const withInterest = drops.filter((d) => (byDrop.get(d.id) || []).length).length;
        const free = drops.filter((d) => !byDrop.has(d.id) && d.sold_price == null).length;
        if (!await confirmBox('Auswürfeln',
          `${withInterest} Drop(s) mit Interessenten werden ausgewürfelt. ${free ? `${free} Drop(s) ohne Interessenten bleiben übrig ` +
          '(während der Abholung kann man sie nachmelden, danach verkaufen oder als Rest verteilen). ' : ''}` +
          'Danach können keine Interessen mehr geändert werden.', 'Auswürfeln')) return;
        await q(sb.rpc('roll_run', { p_run: id }));
        toast('Gewürfelt – Abholung beginnt');
        rerender();
      }),
    }, 'Auswürfeln'));
  }
  if (canAdvance && !open) {
    const i = PHASES.indexOf(status);
    if (i > 2) phaseButtons.push(h('button', { class: 'small', onclick: changeStatus(PHASES[i - 1]) }, `← ${PHASE_LABEL[PHASES[i - 1]]}`));
    // Rest wird erst mit der Auszahlung ausgehändigt und zählt vorher nicht als offene Abholung
    const openPickups = handouts.filter((x) => !x.picked_up_at && x.source !== 'rest');
    const openAll = handouts.filter((x) => !x.picked_up_at);
    const pickupField = (list) => (isSeller && list.length
      ? [{ type: 'check', name: 'pick', value: true, label: `${list.length} Anteil(e) jetzt als abgeholt markieren` }] : []);

    if (status === 'abholung') {
      phaseButtons.push(h('button', {
        class: 'primary',
        onclick: action(async () => {
          if (!await resolvePendingPrices()) return;
          if (openPickups.length) {
            const r = await dialog({
              title: 'Weiter: Verkauf & Rest',
              text: 'Noch nicht alles ist abgeholt.',
              items: [`${openPickups.length} Anteil(e) nicht abgeholt:`, ...openPickups.map(shareLabel)],
              fields: pickupField(openPickups),
              buttons: [{ label: isSeller ? 'Ausführen & weiter' : 'Trotzdem weiter', value: 'go', primary: true }],
            });
            if (!r) return;
            if (r.values.pick) await markPicked(openPickups);
          }
          await goTo('verkauf');
        }),
      }, 'Weiter: Verkauf & Rest →'));
    } else if (status === 'verkauf') {
      phaseButtons.push(h('button', {
        class: 'primary',
        onclick: action(async () => {
          if (!await resolvePendingPrices()) return;
          if (unsold.length || openPickups.length) {
            // Vorauswahl aus der Tabelle: markierte Rest-Drops verteilen, übrige mit NPC-Preis an NPC
            const presetRest = unsold.filter((d) => restPick.has(d.id));
            const presetNpc = npcCandidates();
            const npcAble = unsold.filter((d) => npcSell(d.npc_price) != null);
            const noNpc = unsold.length - npcAble.length;
            const fields = [];
            if (unsold.length && isSeller) {
              const options = [];
              if (presetRest.length) {
                options.push({ value: 'preset', label: `Vorauswahl übernehmen: ${presetRest.length} als Rest verteilen, ${presetNpc.length} an NPC`,
                  hint: presetNpc.length ? `≈ ${zeny(npcSum(presetNpc))}` : '' });
              }
              if (npcAble.length) {
                options.push({ value: 'npc', label: `Alle übrigen an NPC verkaufen (${npcAble.length})`,
                  hint: `≈ ${zeny(npcSum(npcAble))}${noNpc ? `, ${noNpc} ohne NPC-Preis bleiben übrig` : ''}` });
              }
              options.push({ value: 'rest', label: `Alle übrigen als Rest zufällig verteilen (${unsold.length})`, hint: 'gratis, mit der Auszahlung ausgehändigt' });
              options.push({ value: 'none', label: 'Nichts tun', hint: 'übrige Drops sind nicht in der Abrechnung' });
              fields.push({ type: 'radio', name: 'leftover', value: options[0].value, options });
            }
            fields.push(...pickupField(openPickups));
            const r = await dialog({
              title: 'Weiter: Auszahlung',
              text: 'Es sind noch Entscheidungen offen.',
              items: [
                ...(unsold.length ? [`${unsold.length} Drop(s) weder verkauft noch als Rest verteilt:`,
                  ...unsold.map((d) => dropLabel(d) + (npcSell(d.npc_price) == null ? ' (kein NPC-Preis)' : ''))] : []),
                ...(openPickups.length ? [`${openPickups.length} Anteil(e) nicht abgeholt:`, ...openPickups.map(shareLabel)] : []),
              ],
              fields,
              buttons: [{ label: isSeller ? 'Ausführen & weiter' : 'Trotzdem weiter', value: 'go', primary: true }],
            });
            if (!r) return;
            const choice = r.values.leftover;
            if (choice === 'preset') { await splitRest(presetRest); await sellNpc(presetNpc); }
            if (choice === 'npc') await sellNpc(npcAble);
            if (choice === 'rest') await splitRest(unsold);
            if (r.values.pick) await markPicked(openPickups);
          }
          await goTo('auszahlung');
        }),
      }, 'Weiter: Auszahlung →'));
    } else if (status === 'auszahlung') {
      phaseButtons.push(h('button', {
        class: 'primary',
        onclick: action(async () => {
          if (!await resolvePendingPrices()) return;
          const unpaid = participants.filter((p) => !p.paid_at);
          const fields = [];
          if (isSeller && unpaid.length) {
            fields.push({ type: 'check', name: 'paid', value: true, label: `${unpaid.length} Teilnehmer jetzt als ausgezahlt markieren` });
          }
          if (isSeller && openAll.length) {
            fields.push({ type: 'check', name: 'pick', value: true, label: `${openAll.length} Anteil(e) jetzt als ausgehändigt markieren` });
          }
          const r = await dialog({
            title: 'Run beenden',
            text: unpaid.length || openAll.length ? 'Es ist noch etwas offen.' : 'Danach ist der Run nur noch lesbar.',
            items: [
              ...(unpaid.length ? [`Nicht ausgezahlt: ${unpaid.map((p) => p.profiles.display_name).join(', ')}`] : []),
              ...(openAll.length ? [`${openAll.length} Anteil(e) nicht ausgehändigt:`, ...openAll.map(shareLabel)] : []),
            ],
            fields,
            buttons: [{ label: fields.length ? 'Ausführen & beenden' : 'Run beenden', value: 'go', primary: true }],
          });
          if (!r) return;
          if (r.values.paid) {
            for (const p of unpaid) await q(sb.rpc('set_paid', { p_run: id, p_user: p.user_id, p_done: true }));
          }
          if (r.values.pick) await markPicked(openAll);
          await goTo('beendet');
        }),
      }, 'Run beenden'));
    }
  }

  // ----- Teilnehmer (Phase offen) -----
  let participantBox = null;
  if (open) {
    const partIds = new Set(participants.map((p) => p.user_id));
    const sorted = [...members].sort((a, b) => a.profiles.display_name.localeCompare(b.profiles.display_name));
    participantBox = h('div', { class: 'panel', style: 'margin:14px 0' },
      h('div', { class: 'row spread' },
        h('strong', {}, `Teilnehmer (${participants.length})`),
        h('span', { class: 'muted small' }, canManage ? 'Wer war beim Run dabei? Nur Teilnehmer bekommen Loot und Anteile.' : '')),
      h('div', { class: 'chips', style: 'margin-top:8px' }, sorted.map((m) => {
        const on = partIds.has(m.user_id);
        if (!canManage) return on ? h('span', { class: 'chip' + (m.user_id === me.id ? ' me' : '') }, m.profiles.display_name) : null;
        return h('button', {
          class: 'chip toggle' + (on ? ' win' : ' lose'),
          title: on ? 'Als Teilnehmer entfernen' : 'Als Teilnehmer hinzufügen',
          onclick: action(async () => {
            if (on) await q(sb.from('run_participants').delete().eq('run_id', id).eq('user_id', m.user_id));
            else await q(sb.from('run_participants').insert({ run_id: id, user_id: m.user_id }));
            rerender();
          }),
        }, (on ? '✓ ' : '+ ') + m.profiles.display_name);
      })),
      !amParticipant ? h('p', { class: 'small', style: 'color:var(--accent);margin:8px 0 0' },
        'Du bist kein Teilnehmer dieses Runs und kannst kein Interesse anmelden.') : null,
    );
  }

  // ----- Import -----
  let importBox = null;
  if (status === 'offen' && canManage) {
    const text = h('textarea', { placeholder: 'Guild-Storage-Liste hier einfügen (ID, Name, Amount, Attributes, Cards – tab-getrennt)' });
    importBox = h('details', { class: 'panel', open: drops.length === 0, style: 'margin:14px 0' },
      h('summary', {}, drops.length ? 'Weitere Liste einfügen' : 'Loot einfügen'),
      h('div', { class: 'stack', style: 'margin-top:10px' },
        text,
        h('button', {
          class: 'primary',
          onclick: action(async () => {
            if (!text.value.trim()) return text.focus();
            const n = await q(sb.rpc('import_drops', { p_run: id, p_text: text.value }));
            toast(n ? `${n} Drops importiert` : 'Keine Zeilen erkannt – Format prüfen', !n);
            if (n) rerender();
          }),
        }, 'Importieren'),
      ));
  }

  // ----- Ausgabe / Abholung -----
  const pickToggle = (i) => {
    const restLater = i.source === 'rest' && status !== 'auszahlung';
    const allowed = !finished && !restLater && (i.user_id === me.id || isSeller) && status !== 'offen';
    const box = h('input', { type: 'checkbox', disabled: !allowed, title: restLater ? 'Rest wird mit der Auszahlung ausgehändigt' : '' });
    box.checked = !!i.picked_up_at;
    box.addEventListener('change', async () => {
      try {
        await q(sb.rpc('set_picked_up', { p_drop: i.drop_id, p_user: i.user_id, p_done: box.checked }));
      } catch (e) { toast(e.message, true); }
      rerender();
    });
    return box;
  };

  let pickupBox = null;
  // In der Auszahlung werden nur noch die Rest-Items ausgehändigt
  const toHandOut = status === 'auszahlung' ? handouts.filter((i) => i.source === 'rest') : handouts;
  if (!open && toHandOut.length) {
    const byUser = new Map();
    for (const i of toHandOut) {
      if (!byUser.has(i.user_id)) byUser.set(i.user_id, { name: i.profiles.display_name, list: [] });
      byUser.get(i.user_id).list.push(i);
    }
    const done = toHandOut.filter((i) => i.picked_up_at).length;
    pickupBox = h('div', {},
      h('h2', {}, `${status === 'auszahlung' ? 'Ausgabe Rest' : 'Ausgabe'} (${done}/${toHandOut.length} abgeholt)`),
      h('div', { class: 'cards' }, [...byUser.entries()]
        .sort((a, b) => (a[0] === me.id ? -1 : b[0] === me.id ? 1 : a[1].name.localeCompare(b[1].name)))
        .map(([uid, u]) => {
          const all = u.list.every((i) => i.picked_up_at);
          // „Alles abgeholt“: alle offenen Anteile, die jetzt abgehakt werden dürfen (Rest erst in der Auszahlung)
          const pickable = finished || !(uid === me.id || isSeller) ? []
            : u.list.filter((i) => !i.picked_up_at && !(i.source === 'rest' && status !== 'auszahlung'));
          const allBtn = pickable.length ? h('button', {
            class: 'small',
            onclick: action(async () => {
              for (const i of pickable) await q(sb.rpc('set_picked_up', { p_drop: i.drop_id, p_user: uid, p_done: true }));
              toast(`${u.name}: ${pickable.length} Anteil(e) als abgeholt markiert`);
              rerender();
            }),
          }, 'Alles abgeholt') : null;
          return h('div', { class: 'panel', style: uid === me.id ? 'border-color:var(--accent)' : '' },
            h('div', { class: 'row spread' }, h('strong', {}, u.name),
              all ? h('span', { class: 'badge good' }, 'alles abgeholt')
                : h('span', { class: 'row' }, allBtn, h('span', { class: 'badge warn' }, 'offen'))),
            h('ul', { class: 'list' }, u.list.map((i) => h('li', { class: 'small' },
              h('label', { class: 'row', style: 'flex-wrap:nowrap' }, pickToggle(i),
                `${zenyFmt.format(i.share)}× ${dropById.get(i.drop_id).name}`,
                i.source === 'rest' ? h('span', { class: 'badge' }, status === 'verkauf' ? 'Rest · bei Auszahlung' : 'Rest') : null),
            ))),
          );
        })),
    );
  }

  // ----- Aktionen in der Tabelle -----
  const toggleInterest = (d, mine) => action(async () => {
    if (mine) await q(sb.from('interests').delete().eq('drop_id', d.id).eq('user_id', me.id));
    else await q(sb.from('interests').insert({ drop_id: d.id }));
    rerender();
  });

  const toggleWish = (d) => action(async () => {
    const base = d.name.replace(/\s*\[\d+\]$/, '');
    if (wished.has(d.item_id)) {
      await q(sb.from('wishlist').delete().eq('item_id', d.item_id).eq('user_id', me.id));
      toast(`${base} von der Wunschliste entfernt`);
    } else {
      await q(sb.from('wishlist').insert({ item_id: d.item_id }));
      toast(open ? `${base} auf die Wunschliste gesetzt – Interesse automatisch eingetragen` : `${base} auf die Wunschliste gesetzt`);
    }
    rerender();
  });

  // Admins: Stückpreis direkt im Feld bearbeiten, ✎ oder Enter übernimmt ihn als festen Preis (leer = Marktpreis)
  const priceEditor = (d) => {
    const inp = h('input', {
      type: 'text', inputmode: 'numeric', class: 'price-input',
      value: unit(d) != null ? zenyFmt.format(unit(d)) : '', placeholder: 'Marktpreis',
      title: 'Stückpreis in Zeny – leer lassen für den Marktpreis',
    });
    const save = action(async () => {
      await q(sb.rpc('set_price', { p_drop: d.id, p_price: parseZeny(inp.value) }));
      toast(inp.value.trim() ? `Preis für ${d.name} festgelegt` : `${d.name}: wieder Marktpreis`);
      rerender();
    });
    inp.addEventListener('keydown', (e) => e.key === 'Enter' && save(e));
    priceInputs.push({ d, inp });
    return [inp, h('button', { class: 'link small', title: 'Preis übernehmen', onclick: save }, '✎')];
  };

  const assignSelect = (d) => {
    const sel = h('select', { title: 'Direkt zuweisen (wird nicht gewürfelt)' },
      h('option', { value: '' }, open ? 'würfeln' : '– niemand –'),
      participants.map((p) => h('option', { value: p.user_id }, '→ ' + p.profiles.display_name)));
    sel.value = d.assigned_to ?? '';
    sel.addEventListener('change', async () => {
      try {
        await q(sb.rpc('assign_drop', { p_drop: d.id, p_user: sel.value || null }));
      } catch (e) { toast(e.message, true); }
      rerender();
    });
    return sel;
  };

  const saleControl = (d) => {
    const inp = h('input', { type: 'text', inputmode: 'numeric', placeholder: 'Erlös', style: 'width:110px;flex:none',
      value: d.sold_price != null ? zenyFmt.format(d.sold_price) : '' });
    const save = action(async () => {
      await q(sb.rpc('set_sale', { p_drop: d.id, p_price: parseZeny(inp.value) }));
      toast(inp.value.trim() ? 'Verkauf gespeichert' : 'Verkauf entfernt');
      rerender();
    });
    inp.addEventListener('keydown', (e) => e.key === 'Enter' && save(e));
    return h('div', { class: 'row', style: 'flex-wrap:nowrap' }, inp, h('button', { class: 'small', onclick: save }, '✓'));
  };

  // Rest-Auswahl (Phase Verkauf)
  const restPick = new Set();
  const restMode = status === 'verkauf' && isSeller;
  const restButton = h('button', {
    class: 'primary', disabled: true,
    onclick: action(async () => {
      const n = restPick.size;
      if (!await confirmBox('Rest verteilen', `${n} Drop(s) gratis und zufällig an die ${participants.length} Teilnehmer verteilen? ` +
        'Jeder Eintrag geht komplett an eine Person.', 'Verteilen')) return;
      await q(sb.rpc('split_rest', { p_run: id, p_drops: [...restPick] }));
      toast(`${n} Drop(s) aufgeteilt`);
      rerender();
    }),
  }, 'Ausgewählte zufällig verteilen');
  const restBoxes = [];
  // „Alle an NPC“ verkauft alle übrigen Drops mit NPC-Preis, außer den als Rest markierten
  const npcCandidates = () => unsold.filter((d) => npcSell(d.npc_price) != null && !restPick.has(d.id));
  const npcAllButton = h('button', {
    class: 'small',
    title: 'Alle übrigen Drops mit NPC-Preis an NPC verkaufen – als Rest markierte bleiben übrig',
    onclick: action(async () => {
      const list = npcCandidates();
      if (!list.length) return;
      const sum = list.reduce((s, d) => s + d.amount * npcSell(d.npc_price), 0);
      if (!await confirmBox('An NPC verkaufen', `${list.length} übrige Drop(s) für zusammen ${zeny(sum)} an NPC verkaufen? ` +
        'Als Rest markierte bleiben übrig.', 'Verkaufen')) return;
      for (const d of list) await q(sb.rpc('sell_to_npc', { p_drop: d.id }));
      toast(`${list.length} Drop(s) an NPC verkauft`);
      rerender();
    }),
  });
  const updateRestButton = () => {
    restButton.disabled = restPick.size === 0;
    restButton.textContent = restPick.size ? `${restPick.size} zufällig verteilen` : 'Ausgewählte zufällig verteilen';
    const n = npcCandidates().length;
    npcAllButton.disabled = n === 0;
    npcAllButton.textContent = `Übrige an NPC (${n})`;
  };

  // Vorschlag aus der Historie: häufigstes Ergebnis, bei Gleichstand keiner
  const TREND_LABEL = { rest: 'Rest', npc: 'NPC', sold: 'Spieler' };
  const suggestion = (d) => {
    const t = trendBy.get(d.item_id);
    if (!t) return null;
    const counts = [['rest', t.rest_count], ['npc', t.npc_count], ['sold', t.sold_count]].sort((a, b) => b[1] - a[1]);
    if (counts[0][1] === 0 || counts[0][1] === counts[1][1]) return null;
    return { kind: counts[0][0], n: counts[0][1], total: t.rest_count + t.npc_count + t.sold_count };
  };

  // ----- Müll markieren: sofort anzeigen, im Hintergrund speichern -----
  const trashRowsByItem = new Map();
  const trashCount = h('span');
  const trashBadge = (d) => {
    if (!trashPhase || !trash.has(d.item_id)) return null;
    const block = d.sold_price == null ? trashBlock(d) : null;
    if (!block) {
      return npcSell(d.npc_price) != null
        ? h('span', { class: 'badge', title: 'Wird beim Weiter-Klick an NPC verkauft' }, 'Müll → NPC')
        : h('span', { class: 'badge', title: 'Kein NPC-Preis – wird beim Weiter-Klick ohne Erlös entsorgt' }, 'Müll → entsorgen');
    }
    const text = {
      wunschliste: `⚠ Wunschliste: ${(conflictBy.get(d.id) || []).join(', ')}`,
      interesse: '⚠ Interesse eingetragen',
      zuweisung: '⚠ zugewiesen',
    }[block];
    return h('span', { class: 'badge warn', title: 'Müll – wird nicht verkauft' }, `Müll · ${text}`);
  };
  const showTrash = (itemId) => {
    const on = trash.has(itemId);
    for (const { d, tr, btn, slot } of trashRowsByItem.get(itemId) || []) {
      tr.dataset.trash = on ? '1' : '';
      slot.replaceChildren(...[trashBadge(d)].filter(Boolean));
      if (btn) {
        btn.textContent = on ? 'Müll ✓' : 'Müll';
        btn.classList.toggle('on', on);
        btn.title = on ? 'Von der Müll-Liste der Party nehmen' : 'Auf die Müll-Liste der Party setzen';
      }
    }
    const n = trashToSell().length;
    trashCount.textContent = n ? ` Aktuell ${n} Müll-Drop(s).` : '';
  };
  // Speichern je Item nacheinander, damit schnelles An/Aus in der richtigen Reihenfolge ankommt
  const trashQueue = new Map();
  const toggleTrash = (itemId) => {
    const on = !trash.has(itemId);
    on ? trash.add(itemId) : trash.delete(itemId);
    showTrash(itemId);
    applyFilter();
    const next = (trashQueue.get(itemId) || Promise.resolve()).then(async () => {
      const { error } = on
        ? await sb.from('party_trash').insert({ party_id: run.party_id, item_id: itemId })
        : await sb.from('party_trash').delete().eq('party_id', run.party_id).eq('item_id', itemId);
      if (error && error.code !== '23505') {                       // 23505 = war schon Müll
        on ? trash.delete(itemId) : trash.add(itemId);
        showTrash(itemId);
        applyFilter();
        toast(`Müll-Markierung nicht gespeichert: ${error.message}`, true);
      }
    });
    trashQueue.set(itemId, next);
  };
  const trashSaving = () => Promise.all(trashQueue.values());

  // Filter
  const filter = h('input', { type: 'search', placeholder: 'Filtern …' });
  const withoutRecipients = h('input', { type: 'checkbox' });
  const onlyMine = h('input', { type: 'checkbox' });
  const onlyTrash = h('input', { type: 'checkbox' });
  // Ab „Müll verkauft“: an NPC verkauften Müll standardmäßig ausblenden
  const hideTrash = h('input', { type: 'checkbox' });
  hideTrash.checked = status !== 'offen';
  const isSoldTrash = (d) => trash.has(d.item_id) && d.sold_to_npc;
  // Summe verkaufter Müll (Müll-Liste + an NPC verkauft, entsorgter Müll zählt mit 0 z)
  const trashSold = drops.filter(isSoldTrash);
  const trashSum = trashSold.reduce((sum, d) => sum + (d.sold_price ?? 0), 0);
  const soldTrashCount = drops.filter(isSoldTrash).length;

  const rows = drops.map((d) => {
    const list = byDrop.get(d.id) || [];
    const mine = list.some((i) => i.user_id === me.id);
    const assigned = d.assigned_to != null;
    const isRest = list.some((i) => i.source === 'rest');
    const chips = h('div', { class: 'chips' }, list.filter((i) => !isRest || i.share > 0).map((i) => {
      const settled = !open || assigned;
      const cls = ['chip', i.user_id === me.id && 'me', settled && (i.share > 0 ? 'win' : 'lose')].filter(Boolean).join(' ');
      let label = i.profiles.display_name;
      if (i.source === 'zuweisung') label += ` → ${i.share}× (zugewiesen)`;
      else if (i.source === 'nachmeldung') label += ` → ${i.share}× (nachgemeldet)`;
      else if (i.source === 'rest') label += ` ${i.share}×`;
      else if (!open) label += ` ${i.roll}` + (d.amount > 1 ? ` → ${i.share}×` : '');
      else if (i.source === 'wunschliste') label += ' ★';
      if (i.picked_up_at) label += ' ✓';
      return h('span', { class: cls, title: i.picked_up_at ? 'abgeholt' : i.source === 'wunschliste' ? 'über Wunschliste' : '' }, label);
    }));
    if (isRest) chips.prepend(h('span', { class: 'badge', style: 'margin:0 4px 0 0' }, 'Rest'));
    if (!list.length) {
      chips.append(d.sold_price != null
        ? h('span', { class: 'chip win' }, d.sold_to_npc && d.sold_price === 0 ? 'entsorgt'
          : `${d.sold_to_npc ? 'an NPC verkauft' : 'verkauft'} ${zeny(d.sold_price)}`)
        : open ? h('span', { class: 'muted small' }, '–') : h('span', { class: 'muted small' }, 'übrig'));
    }

    const priceEditable = isAdmin && ['offen', 'muell', 'abholung', 'verkauf'].includes(status);
    const npcFallback = d.price_override == null && !(d.is_plain && unitPrice(d) != null) && npcSell(d.npc_price) != null;
    const priceTag = d.price_override != null
      ? h('span', { class: 'badge warn badge-before', title: 'Vom Admin festgelegt' }, 'fest')
      : npcFallback
        ? h('span', { class: 'badge badge-before', title: d.is_plain ? 'Kein Marktpreis – NPC-Verkaufspreis als Ersatz'
            : 'Marktpreis gilt nur für normale Items – NPC-Verkaufspreis als Ersatz' }, 'NPC')
        : null;
    const priceCell = h('td', { class: 'num hide-sm' },
      priceTag,
      priceEditable ? priceEditor(d) : zeny(unit(d)),
      isAdmin ? h('a', {
        class: 'small', style: 'padding:0 4px;text-decoration:none',
        href: `https://arcadia-market.de/sells/item_id/${encodeURIComponent(d.item_id)}`,
        target: '_blank', rel: 'noopener noreferrer',
        title: 'Verkaufsangebote auf arcadia-market.de',
      }, '📈') : null);

    const actions = [];
    if (open && !assigned && d.sold_price == null && amParticipant) {
      actions.push(h('button', { class: 'small want' + (mine ? ' on' : ''), onclick: toggleInterest(d, mine) }, mine ? 'Will ich ✓' : 'Will ich'));
    }
    // Nachmelden während der Abholung: wer zuerst kommt, übernimmt den Drop zum Partypreis
    if (status === 'abholung' && myRole && !list.length && d.sold_price == null && !assigned) {
      actions.push(h('button', {
        class: 'small',
        title: 'Übrigen Drop übernehmen – wer zuerst kommt',
        onclick: action(async () => {
          const pp = partyPrice(d);
          if (!await confirmBox('Item übernehmen', `${d.name} (${zenyFmt.format(d.amount)}×) übernehmen?` +
            (pp != null ? ` Du zahlst den Partypreis von ${zeny(pp)} in die Kasse.` : ''), 'Übernehmen')) return;
          await q(sb.rpc('claim_drop', { p_drop: d.id }));
          toast(`${d.name} übernommen`);
          rerender();
        }),
      }, 'Nehme ich'));
    }
    if (status === 'abholung' && list.some((i) => i.user_id === me.id && i.source === 'nachmeldung' && !i.picked_up_at)) {
      actions.push(h('button', {
        class: 'small',
        onclick: action(async () => {
          await q(sb.rpc('unclaim_drop', { p_drop: d.id }));
          rerender();
        }),
      }, 'Zurückgeben'));
    }
    if (['abholung', 'verkauf'].includes(status) && !list.length && isSeller) actions.push(saleControl(d));
    if (status === 'verkauf' && !list.length && isSeller && !d.sold_to_npc && npcSell(d.npc_price) != null) {
      actions.push(h('button', {
        class: 'small',
        title: `An NPC verkaufen: ${zenyFmt.format(d.amount)} × ${zeny(npcSell(d.npc_price))} (½ NPC-Preis + 24 % Overcharge)`,
        onclick: action(async () => {
          const price = await q(sb.rpc('sell_to_npc', { p_drop: d.id }));
          toast(`${d.name} an NPC verkauft: ${zeny(price)}`);
          rerender();
        }),
      }, 'NPC'));
    }
    if (restMode && !list.length && d.sold_price == null) {
      const box = h('input', { type: 'checkbox', title: 'Für zufällige Aufteilung auswählen' });
      if (suggestion(d)?.kind === 'rest') { box.checked = true; restPick.add(d.id); }
      box.addEventListener('change', () => { box.checked ? restPick.add(d.id) : restPick.delete(d.id); updateRestButton(); });
      restBoxes.push([box, d.id]);
      actions.push(h('label', { class: 'row small muted', style: 'flex-wrap:nowrap' }, box, 'Rest'));
    }
    if (restMode && isRest) {
      actions.push(h('button', {
        class: 'small',
        onclick: action(async () => {
          await q(sb.rpc('undo_rest', { p_drop: d.id }));
          rerender();
        }),
      }, 'Aufteilung zurück'));
    }
    if (isAdmin && ['offen', 'muell', 'abholung', 'verkauf'].includes(status) && !isRest && !d.sold_to_npc) {
      actions.push(assignSelect(d));
    }
    let trashBtn = null;
    if (trashPhase && isAdmin && d.item_type != null) {
      trashBtn = h('button', { class: 'small', onclick: () => toggleTrash(d.item_id) });
      actions.push(trashBtn);
    }
    if (open && canManage) {
      actions.push(h('button', {
        class: 'link small', title: 'Drop löschen',
        onclick: action(async () => {
          const who = list.length ? ` Eingetragene Interessen (${list.map((i) => i.profiles.display_name).join(', ')}) gehen verloren.` : '';
          if (!await confirmBox('Eintrag löschen', `${zenyFmt.format(d.amount)}× ${d.name} aus der Loot-Liste löschen?${who}`,
            'Löschen', true)) return;
          await q(sb.from('drops').delete().eq('id', d.id));
          rerender();
        }),
      }, '✕'));
    }

    const trashSlot = h('span');
    const tr = h('tr', {},
      h('td', { class: 'hide-sm' }, icon(d.icon)),
      h('td', {},
        d.name,
        !d.is_plain ? h('span', { class: 'badge warn', title: [d.attributes, d.cards].filter(Boolean).join(' · ') },
          'Attr./Karten') : null,
        trashSlot,
        (() => {
          const sug = restMode && !list.length && d.sold_price == null ? suggestion(d) : null;
          return sug ? h('span', {
            class: 'badge' + (sug.kind === 'rest' ? ' good' : ''),
            title: `In den letzten Runs übrig: ${sug.total}×, davon ${sug.n}× ${TREND_LABEL[sug.kind]}`,
          }, `Trend: ${TREND_LABEL[sug.kind]} ${sug.n}/${sug.total}`) : null;
        })(),
        // nur Items, die in der Item-Datenbank stehen (Wunschliste hat FK auf items)
        d.item_type != null ? h('div', {},
          h('button', {
            class: 'wish' + (wished.has(d.item_id) ? ' on' : ''),
            title: wished.has(d.item_id) ? 'Von deiner Wunschliste entfernen' : 'Auf deine Wunschliste setzen',
            onclick: toggleWish(d),
          }, wished.has(d.item_id) ? '★ Wunschliste' : '☆ Wunschliste'),
        ) : null,
      ),
      h('td', { class: 'num' }, zenyFmt.format(d.amount)),
      priceCell,
      h('td', { class: 'num hide-sm muted' }, zeny(npcSell(d.npc_price))),
      h('td', { class: 'num hide-sm' }, zeny(value(d))),
      h('td', { class: 'num' }, isRest ? h('span', { class: 'muted', title: 'Rest ist gratis' }, 'gratis') : zeny(partyPrice(d))),
      h('td', {}, chips),
      h('td', {}, actions.length ? h('div', { class: 'row', style: 'flex-wrap:nowrap' }, actions) : null),
    );
    tr.dataset.search = d.name.toLowerCase();
    tr.dataset.interest = list.length ? '1' : '';
    tr.dataset.mine = mine ? '1' : '';
    tr.dataset.soldtrash = isSoldTrash(d) ? '1' : '';
    if (!trashRowsByItem.has(d.item_id)) trashRowsByItem.set(d.item_id, []);
    trashRowsByItem.get(d.item_id).push({ d, tr, btn: trashBtn, slot: trashSlot });
    return tr;
  });

  const applyFilter = () => {
    const term = filter.value.trim().toLowerCase();
    for (const tr of rows) {
      tr.hidden = (term && !tr.dataset.search.includes(term)) || (withoutRecipients.checked && tr.dataset.interest)
        || (onlyMine.checked && !tr.dataset.mine)
        || (onlyTrash.checked && !tr.dataset.trash) || (hideTrash.checked && tr.dataset.soldtrash);
    }
    // Zebrastreifen über die sichtbaren Zeilen, damit sie auch mit Filter abwechseln
    let visible = 0;
    for (const tr of rows) if (!tr.hidden) tr.classList.toggle('alt', visible++ % 2 === 1);
  };
  filter.addEventListener('input', applyFilter);
  withoutRecipients.addEventListener('change', applyFilter);
  onlyMine.addEventListener('change', applyFilter);
  onlyTrash.addEventListener('change', applyFilter);
  hideTrash.addEventListener('change', applyFilter);
  for (const itemId of trashRowsByItem.keys()) showTrash(itemId);
  applyFilter();

  updateRestButton();
  const restBar = restMode && unsold.length ? h('div', { class: 'panel row spread', style: 'margin:10px 0' },
    h('span', { class: 'small' },
      `${unsold.length} Drop(s) übrig: Erlös eintragen, an NPC verkaufen oder als „Rest“ markieren und gratis zufällig verteilen ` +
      '(jeder Eintrag komplett an eine Person, reihum gleichmäßig). Vorauswahl „Rest“ nach Trend der letzten 10 Runs.'),
    h('div', { class: 'row' },
      unsold.some((d) => npcSell(d.npc_price) != null) ? npcAllButton : null,
      h('button', {
        class: 'small',
        onclick: () => { for (const [box, did] of restBoxes) { box.checked = true; restPick.add(did); } updateRestButton(); },
      }, 'Alle übrigen auswählen'),
      restButton),
  ) : null;

  const table = drops.length
    ? h('div', { class: 'table-wrap' }, h('table', {},
        h('thead', {}, h('tr', {},
          h('th', { class: 'hide-sm' }), h('th', {}, 'Item'), h('th', { class: 'num' }, 'Menge'),
          h('th', { class: 'num hide-sm' }, 'Stückpreis'),
          h('th', { class: 'num hide-sm', title: 'Verkauf an NPC pro Stück (½ NPC-Preis + 24 % Overcharge)' }, 'NPC'),
          h('th', { class: 'num hide-sm' }, 'Gesamt'),
          h('th', { class: 'num', title: `${pct} % vom Gesamtpreis` }, `Partypreis ${pct} %`),
          h('th', {}, open ? 'Interessenten' : 'Ergebnis'), h('th', {}),
        )),
        h('tbody', {}, rows),
      ))
    : h('p', { class: 'muted' }, 'Noch kein Loot.');

  // ----- Abrechnung: Empfänger zahlen den Partypreis, Kasse + Verkäufe gehen an die Teilnehmer -----
  let summary = null;
  if (drops.length && (handouts.length || consumption.length)) {
    const { pot, sold, sales, reimburse, shareEach, missingPrice, partIds } = calc;
    const rowsSum = [...calc.rows].sort((a, b) => a.saldo - b.saldo);
    const showPaid = ['auszahlung', 'beendet'].includes(status);

    const paidToggle = (p) => {
      if (!partIds.has(p.uid)) return null;
      const box = h('input', { type: 'checkbox', disabled: !(isSeller && status === 'auszahlung') });
      box.checked = !!p.paid_at;
      box.addEventListener('change', async () => {
        try {
          await q(sb.rpc('set_paid', { p_run: id, p_user: p.uid, p_done: box.checked }));
        } catch (e) { toast(e.message, true); }
        rerender();
      });
      return box;
    };

    summary = h('div', {},
      h('h2', {}, open ? 'Abrechnung (bisher zugewiesen)' : 'Abrechnung'),
      h('div', { class: 'cards', style: 'margin-bottom:10px' },
        h('div', { class: 'panel' }, h('div', { class: 'muted small' }, 'Kasse aus Partypreisen'), h('strong', {}, zeny(pot))),
        h('div', { class: 'panel' }, h('div', { class: 'muted small' }, `Verkäufe (${sold.length})`), h('strong', {}, zeny(sales)),
          trashSold.length ? h('div', { class: 'muted small' }, `davon Müll (${trashSold.length}): ${zeny(trashSum)}`) : null),
        reimburse ? h('div', { class: 'panel' }, h('div', { class: 'muted small' }, 'Verbrauch erstattet'), h('strong', {}, '− ' + zeny(reimburse))) : null,
        h('div', { class: 'panel' }, h('div', { class: 'muted small' }, `Anteil pro Teilnehmer (${participants.length})`), h('strong', {}, zeny(shareEach))),
        !open && unsold.length ? h('div', { class: 'panel' },
          h('div', { class: 'muted small' }, `Noch übrig (${unsold.length})`),
          h('strong', {}, '≈ ' + zeny(unsold.reduce((s, d) => s + (value(d) ?? 0), 0)))) : null,
      ),
      consumption.some((c) => consumables.find((x) => x.item_id === c.item_id)?.price == null)
        ? h('p', { class: 'small', style: 'color:var(--accent)' },
          'Verbrauch enthält Materialien ohne Preis – sie werden mit 0 z erstattet, bis ein Admin in der Party den Preis einträgt.')
        : null,
      missingPrice ? h('p', { class: 'small', style: 'color:var(--accent)' },
        `${missingPrice} Zuteilung(en) ohne Preis – Partypreis zählt als 0. Admin kann den Preis mit ✎ festlegen.`) : null,
      h('div', { class: 'table-wrap' }, h('table', {},
        h('thead', {}, h('tr', {},
          h('th', {}, 'Spieler'), h('th', { class: 'hide-sm' }, 'Items'),
          h('th', { class: 'num' }, 'Zahlt'), reimburse ? h('th', { class: 'num', title: 'Erstattung für Verbrauchsmaterial (in „Erhält“ enthalten)' }, 'Verbrauch') : null,
          h('th', { class: 'num' }, 'Erhält'), h('th', { class: 'num' }, 'Saldo'),
          showPaid ? h('th', {}, 'Ausgezahlt') : null)),
        h('tbody', {}, rowsSum.map((p) => h('tr', {},
          h('td', {}, p.uid === me.id ? h('strong', {}, p.name) : p.name),
          h('td', { class: 'small muted hide-sm' }, p.items.join(', ') || '–'),
          h('td', { class: 'num' }, zeny(p.pays)),
          reimburse ? h('td', { class: 'num muted' }, p.used ? zeny(p.used) : '–') : null,
          h('td', { class: 'num' }, zeny(p.gets)),
          h('td', { class: 'num', style: `color:var(${p.saldo < 0 ? '--bad' : '--good'})` },
            (p.saldo > 0 ? '+' : '') + zeny(p.saldo)),
          showPaid ? h('td', {}, paidToggle(p)) : null,
        ))),
      )),
      h('p', { class: 'muted small' },
        'Negativer Saldo: an die Kasse zahlen. Positiver Saldo: bekommt Zeny aus der Kasse. Rest-Items sind gratis. ' +
        (reimburse ? 'Verbrauch wird vor der Aufteilung aus der Kasse erstattet und ist in „Erhält“ enthalten. ' : '') +
        (!open && unsold.length ? 'Noch übrige Drops sind nicht enthalten.' : '')),
    );
  }

  const hints = {
    offen: 'Teilnehmer festlegen, Loot einfügen, Interesse anmelden. ★ = automatisch über deine Wunschliste. ' +
      'Admins markieren Müll (Müll-Liste der Party). Mit „Weiter: Müll verkaufen“ geht aller Müll an NPC (ohne NPC-Preis: ' +
      'entsorgt) – außer er steht auf der Wunschliste eines Teilnehmers, jemand hat Interesse eingetragen oder er ist zugewiesen.',
    muell: 'Müll ist an NPC verkauft. Interessen können noch geändert werden, dann wird ausgewürfelt: ' +
      'Die Menge wird gleichmäßig auf alle Interessenten verteilt, den Rest bekommen die höchsten Würfe. ' +
      `Empfänger zahlen den Partypreis (${pct} %) in die Kasse.`,
    abholung: 'Jeder holt seinen Anteil im Guild Storage ab und hakt ihn ab (Admin und Verkäufer können für alle abhaken). ' +
      'Übrige Drops kann jedes Party-Mitglied mit „Nehme ich“ übernehmen – wer zuerst kommt, zahlt den Partypreis. ' +
      'Mit „Verkauf & Rest“ ist Schluss.',
    verkauf: 'Übrige Drops verkaufen (Erlös eintragen) oder nützlichen Rest gratis und zufällig an die Teilnehmer verteilen – jeder Eintrag geht komplett an eine Person. ' +
      'Der Rest wird mit der Auszahlung ausgehändigt.',
    auszahlung: 'Kasse und Verkäufe werden ausgezahlt und Rest-Items ausgehändigt. Admin oder Verkäufer haken pro Teilnehmer „Ausgezahlt“ und die Ausgabe ab.',
    beendet: `Run beendet${run.finished_at ? ' am ' + date(run.finished_at) : ''}.`,
  };

  let suggestBox = null;
  if (suggestions.length) {
    const picked = new Set(suggestions.map((s) => s.item_id));
    const addBtn = h('button', {
      class: 'primary',
      onclick: action(async () => {
        if (!picked.size) return;
        await q(sb.from('party_trash').insert([...picked].map((item_id) => ({ party_id: run.party_id, item_id }))));
        toast(`${picked.size} Item(s) auf die Müll-Liste gesetzt`);
        rerender();
      }),
    }, `Auf Müll-Liste setzen (${picked.size})`);
    suggestBox = h('div', { class: 'panel', style: 'margin:14px 0;border-color:var(--accent)' },
      // Kopfzeile mit Knopf bleibt beim Scrollen stehen, solange der Block sichtbar ist
      h('div', { class: 'row spread sticky-head' }, h('strong', {}, 'Vorschlag für die Müll-Liste'), addBtn),
      h('p', { class: 'muted small', style: 'margin:4px 0 8px' },
        'Diese Items wurden in den letzten 10 Runs der Party jedes Mal an NPC verkauft (mindestens in 2 Runs).'),
      h('ul', { class: 'list' }, suggestions.map((sug) => {
        const box = h('input', { type: 'checkbox' });
        box.checked = true;
        box.addEventListener('change', () => {
          box.checked ? picked.add(sug.item_id) : picked.delete(sug.item_id);
          addBtn.textContent = `Auf Müll-Liste setzen (${picked.size})`;
          addBtn.disabled = !picked.size;
        });
        return h('li', {},
          h('label', { class: 'row', style: 'flex-wrap:nowrap' }, box, icon(sug.icon), sug.name),
          h('span', { class: 'muted small', style: 'margin-left:auto' },
            `${sug.runs} Runs · ${sug.occurrences}× an NPC · NPC ${zeny(npcSell(sug.npc_price))}`));
      })),
    );
  }

  // ----- Verbrauchsmaterialien pro Teilnehmer -----
  let consumptionBox = null;
  const consumptionEditable = ['offen', 'muell', 'abholung', 'verkauf'].includes(status);
  if (consumptionEditable || consumption.length) {
    consumables.sort(byCategory((c) => c.items?.type, (c) => c.items?.name, (c) => c.item_id));
    const nameOf = (itemId) => consumables.find((c) => c.item_id === itemId)?.items?.name ?? `#${itemId}`;
    const noPrice = new Set(consumables.filter((c) => c.price == null).map((c) => c.item_id));
    const costLabel = (c) => (noPrice.has(c.item_id) ? h('span', { class: 'badge warn' }, 'Preis fehlt') : zeny(c.amount * c.price));
    const canEditFor = (uid) => consumptionEditable && (uid === me.id || isSeller);
    const writeAmount = async (uid, itemId, amount) => {
      const existing = consumption.find((c) => c.user_id === uid && c.item_id === itemId);
      if (!amount) {
        if (existing) await q(sb.from('run_consumption').delete().eq('run_id', id).eq('user_id', uid).eq('item_id', itemId));
      } else if (existing) {
        await q(sb.from('run_consumption').update({ amount }).eq('run_id', id).eq('user_id', uid).eq('item_id', itemId));
      } else {
        await q(sb.from('run_consumption').insert({ run_id: id, user_id: uid, item_id: itemId, amount }));
      }
    };
    const setAmount = async (uid, itemId, amount) => { await writeAmount(uid, itemId, amount); rerender(); };
    // Sets nur, wenn alle enthaltenen Items auf der Preisliste stehen
    const listed = new Set(consumables.map((c) => c.item_id));
    const usableSets = consumableSets.filter((st) => st.item_ids.every((itemId) => listed.has(itemId)));
    const card = (p) => {
      const mine = consumption.filter((c) => c.user_id === p.user_id)
        .sort((a, b) => nameOf(a.item_id).localeCompare(nameOf(b.item_id)));
      const sum = mine.reduce((s, c) => s + c.amount * c.price, 0);
      const editable = canEditFor(p.user_id);
      // Vorgeblendet: Materialien aus früheren Runs, noch ohne Menge (erst mit Menge > 0 gespeichert)
      const listed = new Set(consumables.map((c) => c.item_id));
      const usual = editable ? [...(usualUse.get(p.user_id) ?? [])]
        .filter((itemId) => listed.has(itemId) && !mine.some((m) => m.item_id === itemId))
        .sort((a, b) => nameOf(a).localeCompare(nameOf(b))) : [];
      const usualLines = usual.map((itemId) => {
        const inp = h('input', { type: 'number', min: 0, value: '', placeholder: '–', class: 'amount-input' });
        inp.addEventListener('change', action(async () => {
          const n = Math.max(0, Math.floor(Number(inp.value) || 0));
          if (n) await setAmount(p.user_id, itemId, n);
        }));
        inp.addEventListener('keydown', (e) => e.key === 'Enter' && inp.blur());
        return h('li', { class: 'small usual', title: 'In früheren Runs verbraucht – Menge eintragen' }, numberStepper(inp), nameOf(itemId),
          h('span', { class: 'muted', style: 'margin-left:auto' }, 'bisher üblich'));
      });
      const lines = mine.map((c) => {
        if (!editable) {
          return h('li', { class: 'small' }, `${zenyFmt.format(c.amount)}× ${nameOf(c.item_id)}`,
            h('span', { class: 'muted', style: 'margin-left:auto' }, costLabel(c)));
        }
        const inp = h('input', { type: 'number', min: 0, value: c.amount, class: 'amount-input' });
        const save = action(() => setAmount(p.user_id, c.item_id, Math.max(0, Math.floor(Number(inp.value) || 0))));
        inp.addEventListener('change', save);
        return h('li', { class: 'small' }, numberStepper(inp), nameOf(c.item_id),
          h('span', { class: 'muted', style: 'margin-left:auto' }, costLabel(c)),
          h('button', { class: 'link small', title: 'Entfernen', onclick: action(() => setAmount(p.user_id, c.item_id, 0)) }, '✕'));
      });
      let adder = null;
      // „+ Material“: Dialog mit allen Materialien der Preisliste, die in der Karte noch fehlen, plus Sets
      const free = consumables.filter((c) => !mine.some((m) => m.item_id === c.item_id) && !usual.includes(c.item_id));
      if (editable) {
        const priceOf = (itemId) => consumables.find((c) => c.item_id === itemId)?.price ?? 0;
        const inCard = new Set([...mine.map((m) => m.item_id), ...usual]);
        const add = action(async () => {
          const fields = [
            ...(usableSets.length ? [{ type: 'heading', label: 'Sets (je 1 Stück pro Set)' }] : []),
            ...usableSets.map((st) => ({ type: 'number', name: `set${st.id}`, label: st.name,
              hint: `${st.item_ids.map(nameOf).join(' + ')} · ${zeny(st.item_ids.reduce((sum, itemId) => sum + priceOf(itemId), 0))}` })),
            ...(free.length ? [{ type: 'heading', label: 'Einzeln' }] : []),
            ...free.map((c) => ({ type: 'number', name: `i${c.item_id}`, label: c.items?.name ?? `#${c.item_id}`,
              hint: c.price == null ? 'Preis fehlt' : zeny(c.price) })),
            // Material, das noch nicht auf der Preisliste steht: wird ohne Preis aufgenommen
            { type: 'heading', label: 'Anderes Material (noch nicht auf der Preisliste)' },
            { type: 'itemsearch', name: 'neu', exclude: inCard },
            { type: 'number', name: 'neuAmount', label: 'Menge für das ausgewählte Material' },
          ];
          const r = await dialog({
            title: `Verbrauch von ${p.profiles.display_name}`,
            text: 'Menge bei allem eintragen, was verbraucht wurde. Leere Felder werden ignoriert.',
            fields,
            buttons: [{ label: 'Hinzufügen', value: 'ok', primary: true }],
          });
          if (!r) return;
          const amountOf = (key) => Math.max(0, Math.floor(Number(r.values[key]) || 0));
          // erst Einzelmaterialien, dann Sets (die addieren auf bestehende Mengen)
          const total = new Map();
          for (const c of free) if (amountOf(`i${c.item_id}`)) total.set(c.item_id, amountOf(`i${c.item_id}`));
          for (const st of usableSets) {
            const n = amountOf(`set${st.id}`);
            if (!n) continue;
            for (const itemId of st.item_ids) {
              const existing = consumption.find((c) => c.user_id === p.user_id && c.item_id === itemId)?.amount ?? 0;
              total.set(itemId, (total.get(itemId) ?? existing) + n);
            }
          }
          const neu = r.values.neu;
          if (neu && amountOf('neuAmount')) {
            if (!consumables.some((c) => c.item_id === neu.item_id)) {
              await q(sb.from('party_consumables').insert({ party_id: run.party_id, item_id: neu.item_id }));
              toast(`${neu.name} in die Preisliste aufgenommen – Preis legt ein Admin fest`);
            }
            total.set(neu.item_id, (total.get(neu.item_id) ?? 0) + amountOf('neuAmount'));
          } else if (neu) {
            toast(`Für ${neu.name} fehlt die Menge`, true);
          }
          for (const [itemId, n] of total) await writeAmount(p.user_id, itemId, n);
          if (total.size) rerender();
        });
        adder = h('button', { class: 'small', style: 'margin-top:6px', onclick: add }, '+ Material');
      }
      return h('div', { class: 'panel', style: p.user_id === me.id ? 'border-color:var(--accent)' : '' },
        h('div', { class: 'row spread' }, h('strong', {}, p.profiles.display_name), h('span', { class: 'muted small' }, zeny(sum))),
        mine.length || usualLines.length ? h('ul', { class: 'list' }, lines, usualLines)
          : h('p', { class: 'muted small', style: 'margin:4px 0' }, 'Nichts eingetragen.'),
        adder);
    };
    const totalUsed = consumption.reduce((s, c) => s + c.amount * c.price, 0);
    consumptionBox = h('div', {},
      h('h2', {}, `Verbrauch (${zeny(totalUsed)})`),
      h('p', { class: 'muted small' }, consumptionEditable
        ? 'Was jeder während des Runs verbraucht hat – wird in der Abrechnung aus der Kasse erstattet. ' +
          'Jeder trägt für sich ein, Admins und Verkäufer für alle. Ab der Auszahlung fest.'
        : 'Verbrauch ist ab der Auszahlung fest.'),
      h('div', { class: 'cards consumption-cards' }, [...participants]
        .sort((a, b) => (a.user_id === me.id ? -1 : b.user_id === me.id ? 1 : 0))
        .map(card)));
  }

  const sections = open
    ? [participantBox, importBox, consumptionBox, summary]
    : status === 'beendet'
      ? [suggestBox, summary, consumptionBox, pickupBox]
      : status === 'auszahlung'
        ? [summary, consumptionBox, pickupBox]
      : [pickupBox, restBar, consumptionBox, summary];

  return h('div', {},
    h('p', { class: 'small' }, h('a', { href: `#/party/${run.party_id}` }, '← ' + run.parties.name)),
    h('div', { class: 'row spread' },
      h('div', {},
        h('h1', {}, run.title, statusBadge(status),
          canManage ? h('button', {
            class: 'link small', title: 'Run umbenennen',
            onclick: action(async () => {
              const t = await textBox('Run umbenennen', null, run.title);
              if (!t || !t.trim() || t.trim() === run.title) return;
              await q(sb.from('runs').update({ title: t.trim() }).eq('id', id));
              rerender();
            }),
          }, '✎') : null),
        h('div', { class: 'muted small' },
          `${drops.length} Drops · Marktwert ≈ ${zeny(total)}` +
          (trashSold.length ? ` · Müll verkauft: ${zeny(trashSum)} (${trashSold.length})` : '') +
          ` · Partypreis ${pct} % · ${participants.length} Teilnehmer`
          + (run.rolled_at ? ` · gewürfelt ${date(run.rolled_at)}` : '')),
      ),
      h('div', { class: 'row' },
        canManage ? h('button', {
          class: 'small danger',
          onclick: action(async () => {
            if (!await confirmBox('Run löschen', `Run „${run.title}“ mit allem Loot endgültig löschen? Das lässt sich nicht rückgängig machen.`, 'Endgültig löschen', true)) return;
            await q(sb.from('runs').delete().eq('id', id));
            location.hash = `#/party/${run.party_id}`;
          }),
        }, 'Run löschen') : null,
        phaseButtons,
      ),
    ),
    stepper(status, drops.length > 0),
    h('p', { class: 'muted small' }, hints[status], trashPhase ? trashCount : null),
    sections,
    drops.length ? h('h2', {}, 'Loot') : null,
    // Filterzeile bleibt beim Scrollen durch die Loot-Liste oben stehen
    drops.length ? h('div', { class: 'row sticky-filter' }, filter,
      h('label', { class: 'row small muted' }, onlyMine, 'nur wo ich Interessent bin'),
      h('label', { class: 'row small muted' }, withoutRecipients, 'nur ohne Empfänger/Interessenten'),
      trashPhase ? h('label', { class: 'row small muted' }, onlyTrash, 'nur Müll anzeigen') : null,
      !trashPhase && soldTrashCount ? h('label', { class: 'row small muted' }, hideTrash, `Müll ausblenden (${soldTrashCount})`) : null)
      : null,
    table,
  );
}

// ---------- Einladung ----------

async function viewInvite(token) {
  setPendingInvite(null);
  const [info] = await q(sb.rpc('invite_info', { p_token: token }));
  if (!info) {
    return h('div', { class: 'center stack' },
      h('h1', {}, 'Einladung ungültig'),
      h('p', { class: 'muted' }, 'Dieser Einladungslink ist abgelaufen oder wurde widerrufen. Frag nach einem neuen Link.'),
      h('a', { href: '#/' }, 'Zu meinen Partys'));
  }
  if (info.already_member) {
    return h('div', { class: 'center stack' },
      h('h1', {}, info.party_name),
      h('p', { class: 'muted' }, 'Du bist schon Mitglied dieser Party.'),
      h('a', { href: `#/party/${info.party_id}` }, 'Zur Party'));
  }
  return h('div', { class: 'center stack' },
    h('p', { class: 'muted' }, 'Du wurdest eingeladen in die Party'),
    h('h1', {}, info.party_name),
    h('button', {
      class: 'primary',
      onclick: action(async () => {
        const partyId = await q(sb.rpc('join_party', { p_token: token }));
        toast(`Willkommen in ${info.party_name}!`);
        location.hash = `#/party/${partyId}`;
      }),
    }, 'Party beitreten'),
    h('p', { class: 'muted small' }, `Link gültig bis ${date(info.expires_at)}`));
}

// ---------- Wunschliste ----------

async function viewWishlist() {
  const list = await q(sb.from('wishlist').select('item_id, created_at, items(name, icon, slots, npc_price)')
    .order('created_at', { ascending: false }));
  const prices = list.length
    ? await q(sb.from('item_prices').select('item_id, sell_min, sell_median, buy_max').in('item_id', list.map((w) => w.item_id)))
    : [];
  const priceBy = new Map(prices.map((p) => [p.item_id, p]));
  const have = new Set(list.map((w) => w.item_id));

  const search = h('input', { type: 'search', placeholder: 'Item suchen (Name oder ID)' });
  const results = h('ul', { class: 'list' });
  search.addEventListener('input', debounce(async () => {
    const term = search.value.trim();
    if (term.length < 2 && !/^\d+$/.test(term)) return results.replaceChildren();
    try {
      let query = sb.from('items').select('item_id, name, icon, slots').limit(20);
      query = /^\d+$/.test(term) ? query.eq('item_id', Number(term)) : query.ilike('name', `%${term}%`).order('name');
      const found = await q(query);
      results.replaceChildren(...found.map((it) => h('li', {},
        icon(it.icon),
        h('span', {}, it.name + (it.slots ? ` [${it.slots}]` : '')),
        h('span', { class: 'muted small' }, `#${it.item_id}`),
        have.has(it.item_id)
          ? h('span', { class: 'badge good', style: 'margin-left:auto' }, 'auf der Liste')
          : h('button', {
              class: 'small', style: 'margin-left:auto',
              onclick: action(async () => {
                await q(sb.from('wishlist').insert({ item_id: it.item_id }));
                toast(`${it.name} hinzugefügt`);
                rerender();
              }),
            }, 'Hinzufügen'),
      )));
      if (!found.length) results.append(h('li', { class: 'muted small' }, 'Nichts gefunden.'));
    } catch (e) { toast(e.message, true); }
  }, 300));

  return h('div', {},
    h('h1', {}, 'Meine Wunschliste'),
    h('p', { class: 'muted small' },
      'Items auf deiner Wunschliste werden in allen deinen Partys automatisch als Interesse eingetragen, ' +
      'sobald sie in einem offenen Run auftauchen.'),
    h('div', { class: 'panel stack' }, search, results),
    h('h2', {}, `Auf der Liste (${list.length})`),
    list.length
      ? h('div', { class: 'table-wrap' }, h('table', {},
          h('thead', {}, h('tr', {},
            h('th', {}), h('th', {}, 'Item'), h('th', { class: 'num' }, 'Verkauf ab'),
            h('th', { class: 'num' }, 'Median'), h('th', { class: 'num' }, 'Ankauf bis'),
            h('th', { class: 'num', title: '½ NPC-Preis + 24 % Overcharge' }, 'NPC'), h('th', {}),
          )),
          h('tbody', {}, list.map((w) => {
            const p = priceBy.get(w.item_id);
            return h('tr', {},
              h('td', {}, icon(w.items?.icon)),
              h('td', {}, (w.items?.name ?? `#${w.item_id}`) + (w.items?.slots ? ` [${w.items.slots}]` : '')),
              h('td', { class: 'num' }, zeny(p?.sell_min)),
              h('td', { class: 'num' }, zeny(p?.sell_median)),
              h('td', { class: 'num' }, zeny(p?.buy_max)),
              h('td', { class: 'num' }, zeny(npcSell(w.items?.npc_price))),
              h('td', {}, h('button', {
                class: 'small danger',
                onclick: action(async () => {
                  await q(sb.from('wishlist').delete().eq('item_id', w.item_id).eq('user_id', me.id));
                  rerender();
                }),
              }, 'Entfernen')),
            );
          })),
        ))
      : h('p', { class: 'muted' }, 'Noch leer.'),
  );
}

// ---------- Start ----------

sb.auth.onAuthStateChange((event, session) => {
  const changed = (session?.user?.id ?? null) !== (me?.id ?? null);
  me = session?.user ?? null;
  // ?code=... nach dem Login aus der Adresse entfernen
  if (location.search) history.replaceState(null, '', location.pathname + location.hash);
  // außerhalb des Callbacks rendern – Supabase-Aufrufe darin können sonst blockieren
  if (changed || event === 'INITIAL_SESSION') setTimeout(route);
});

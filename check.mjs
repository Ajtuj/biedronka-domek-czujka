// Sprawdza dostępność produktu w home.biedronka.pl i – gdy pojawi się wymagana
// liczba sztuk – dodaje je do koszyka gościa oraz wysyła powiadomienie.
// Node 20+, bez zależności.
//
// Zmienne środowiskowe:
//   CART_COOKIE       ciasteczko koszyka z Twojej przeglądarki: "dwanonymous_xxx=wartość"
//                     (bez niego skrypt tylko powiadamia)
//   NTFY_TOPIC        temat w ntfy.sh do powiadomień push (opcjonalnie)
//   PRODUCT_ID        domyślnie domek Palplay Maayan
//   QUANTITY          ile sztuk musi być dostępnych i trafić do koszyka (domyślnie 2)
//   LOOP_SECONDS      jak długo powtarzać sprawdzanie w jednym uruchomieniu (0 = raz)
//   INTERVAL_SECONDS  odstęp między sprawdzeniami w pętli (domyślnie 60)

import { appendFileSync } from 'node:fs';

const BASE = 'https://home.biedronka.pl';
const CTRL = `${BASE}/on/demandware.store/Sites-Biedronka-PL-Site/pl_PL/`;
const PID = process.env.PRODUCT_ID || '000000000000529797';
const QTY = Number(process.env.QUANTITY || 2);
const PRODUCT_URL =
  process.env.PRODUCT_URL ||
  `${BASE}/palplay-domek-ogrodowy-dla-dzieci-palplay-maayan-140-x-111-x-115-cm-trzykolorowy-${PID}.html`;
const NTFY_TOPIC = (process.env.NTFY_TOPIC || '').trim();
const LOOP_SECONDS = Number(process.env.LOOP_SECONDS || 0);
const INTERVAL_SECONDS = Math.max(20, Number(process.env.INTERVAL_SECONDS || 60));
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

// Z CART_COOKIE bierzemy tylko parę dwanonymous_…=…, więc można wkleić całe document.cookie.
const cookieMatch = (process.env.CART_COOKIE || '').match(/(dwanonymous_[0-9a-f]+)=([^;\s"']+)/i);
const cartCookie = cookieMatch ? { name: cookieMatch[1], value: cookieMatch[2] } : null;

const log = (msg) => console.log(`[${new Date().toISOString()}] ${msg}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Nowa sesja sklepu: trwałe ciasteczko koszyka + ciasteczka sesyjne z odpowiedzi. */
function newSession() {
  const jar = new Map();
  if (cartCookie) jar.set(cartCookie.name, cartCookie.value);
  return {
    jar,
    cookieRejected: false,
    async fetch(url, init = {}) {
      const headers = {
        'User-Agent': UA,
        'Accept-Language': 'pl-PL,pl;q=0.9',
        Referer: PRODUCT_URL,
        ...(init.headers || {}),
      };
      if (jar.size) headers.Cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
      const res = await fetch(url, { ...init, headers, signal: AbortSignal.timeout(30_000) });
      for (const line of res.headers.getSetCookie()) {
        const pair = line.split(';')[0];
        const eq = pair.indexOf('=');
        if (eq < 1) continue;
        const name = pair.slice(0, eq).trim();
        const value = pair.slice(eq + 1).trim();
        // Sklep nadał inne ciasteczko koszyka = nasze jest nieważne. Trzymamy się swojego.
        if (cartCookie && name.startsWith('dwanonymous_')) {
          if (name !== cartCookie.name || value !== cartCookie.value) this.cookieRejected = true;
          continue;
        }
        jar.set(name, value);
      }
      return res;
    },
  };
}

async function getAvailability(session) {
  const res = await session.fetch(
    `${CTRL}Product-GetAvailability?pid=${PID}&Quantity=${QTY}`,
    { headers: { Accept: 'application/json' } },
  );
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`Dostępność: HTTP ${res.status}, odpowiedź nie jest JSON-em (blokada?): ${text.slice(0, 120)}`);
  }
  const ats = Number(data.ats);
  if (!Number.isFinite(ats)) throw new Error(`Dostępność: brak pola "ats": ${text.slice(0, 200)}`);
  return { ats, status: data.status, forSale: data.availableForSale !== false };
}

/** Liczba sztuk produktu w koszyku, odczytana z HTML mini-koszyka. null = nie udało się odczytać. */
function qtyInCart(html) {
  const m = html.match(/data-cart-synerise="([^"]*)"/);
  if (!m) return /header-button--cart|minicart/.test(html) ? 0 : null;
  try {
    const cart = JSON.parse(m[1].replaceAll('&quot;', '"').replaceAll('&amp;', '&'));
    return (cart.products || []).filter((p) => p.sku === PID).reduce((s, p) => s + Number(p.quantity || 0), 0);
  } catch {
    return null;
  }
}

async function readCart(session) {
  const res = await session.fetch(`${CTRL}Cart-MiniCart`);
  const qty = qtyInCart(await res.text());
  if (!res.ok || qty === null) throw new Error(`Koszyk: nie udało się odczytać (HTTP ${res.status})`);
  return qty;
}

async function addToCart(session, quantity) {
  const res = await session.fetch(`${CTRL}Cart-AddProduct?format=ajax`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'X-Requested-With': 'XMLHttpRequest',
      Origin: BASE,
    },
    body: new URLSearchParams({ cartAction: 'add', pid: PID, Quantity: String(quantity) }),
  });
  const qty = qtyInCart(await res.text());
  if (!res.ok || qty === null) throw new Error(`Koszyk: dodanie nie powiodło się (HTTP ${res.status})`);
  return qty;
}

async function notify(title, message, { urgent = true, click = PRODUCT_URL } = {}) {
  log(`POWIADOMIENIE: ${title} – ${message}`);
  if (!NTFY_TOPIC) return;
  try {
    const res = await fetch('https://ntfy.sh/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        topic: NTFY_TOPIC,
        title,
        message,
        click,
        priority: urgent ? 5 : 3,
        tags: [urgent ? 'rotating_light' : 'warning'],
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) log(`ntfy: HTTP ${res.status}`);
  } catch (e) {
    log(`ntfy: ${e.message}`);
  }
}

/**
 * Jedno sprawdzenie. Zwraca:
 *   'none'      – brak wymaganej liczby sztuk
 *   'done'      – sztuki są w koszyku (albo brak ciasteczka i wysłano samo powiadomienie)
 *   'not-added' – produkt jest, ale nie udało się go włożyć do koszyka
 */
async function checkOnce() {
  const session = newSession();
  const { ats, status, forSale } = await getAvailability(session);
  log(`dostępne sztuki: ${ats} (status ${status}), potrzebne: ${QTY}`);
  if (ats < QTY || !forSale) return 'none';

  if (!cartCookie) {
    await notify('Domek dostępny w Biedronce!', `Dostępne sztuki: ${ats}. Brak CART_COOKIE – dodaj do koszyka ręcznie.`, {
      click: PRODUCT_URL,
    });
    return 'done';
  }

  try {
    let inCart = await readCart(session);
    if (inCart < QTY) inCart = await addToCart(session, QTY - inCart);
    if (session.cookieRejected) {
      throw new Error('sklep odrzucił CART_COOKIE (wygasło albo jest błędne) – koszyk nie trafi do Twojej przeglądarki');
    }
    if (inCart < QTY) throw new Error(`w koszyku jest ${inCart} zamiast ${QTY} szt.`);
    await notify('Domek jest w koszyku!', `${inCart} szt. czeka w koszyku w Chrome na komputerze (dostępne: ${ats}). Zapłać, zanim zniknie. Z telefonu: kliknij i dodaj ręcznie.`);
    return 'done';
  } catch (e) {
    await notify('Domek dostępny, ale NIE dodany do koszyka', `Dostępne sztuki: ${ats}. Dodaj ręcznie. Powód: ${e.message}`, {
      click: PRODUCT_URL,
    });
    return 'not-added';
  }
}

async function main() {
  if (!cartCookie) log('UWAGA: brak CART_COOKIE – skrypt tylko powiadomi, nie doda do koszyka.');
  const deadline = Date.now() + LOOP_SECONDS * 1000;
  let ok = 0;
  let failed = 0;
  let notifiedNotAdded = false;

  for (;;) {
    try {
      const result = notifiedNotAdded ? await retryQuietly() : await checkOnce();
      ok++;
      if (result === 'done') {
        if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'done=true\n');
        return;
      }
      if (result === 'not-added') notifiedNotAdded = true;
    } catch (e) {
      failed++;
      log(`BŁĄD: ${e.message}`);
    }
    if (Date.now() + INTERVAL_SECONDS * 1000 > deadline) break;
    await sleep(INTERVAL_SECONDS * 1000);
  }

  // Ani jedno sprawdzenie się nie udało – niech uruchomienie będzie widoczne jako nieudane.
  if (ok === 0 && failed > 0) process.exitCode = 1;
}

/** Po nieudanym dodaniu próbujemy dalej w tej samej pętli, ale bez kolejnych alarmów. */
async function retryQuietly() {
  const session = newSession();
  const { ats, forSale } = await getAvailability(session);
  if (ats < QTY || !forSale) return 'none';
  let inCart = await readCart(session);
  if (inCart < QTY) inCart = await addToCart(session, QTY - inCart);
  if (inCart < QTY || session.cookieRejected) return 'none';
  await notify('Domek jest w koszyku!', `${inCart} szt. czeka w koszyku w Chrome na komputerze (dostępne: ${ats}). Zapłać, zanim zniknie. Z telefonu: kliknij i dodaj ręcznie.`);
  return 'done';
}

await main();

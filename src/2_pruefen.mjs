/**
 * Prüft Websites automatisch auf Barrieren (axe-core, WCAG 2.1 A und AA).
 *
 * Aufruf: KONTAKT=https://ihre-website.de/ node src/2_pruefen.mjs daten/schulen.csv ergebnisse/lauf.jsonl [--parallel 3] [--belege ORDNER]
 *
 * Je Website: Startseite am Desktop, Startseite mobil und eine Unterseite aus dem Menü.
 * - Teilen sich Schulen eine Website, wird sie nur einmal geprüft
 * - robots.txt wird beachtet, nie zwei Aufrufe gleichzeitig auf demselben Host, Pause zwischen den Aufrufen
 * - Ein abgebrochener Lauf macht beim nächsten Start dort weiter, wo er aufgehört hat
 * - Nicht erreichbare Websites bekommen am Ende einen zweiten Versuch, Sperren (401, 403, 429) werden respektiert
 * - keine Klicks, keine Formulare, keine Cookies über den Lauf hinaus, keine Umgehung von Sperren
 * - gespeichert werden nur Zählwerte je Regel, keine Inhalte und keine personenbezogenen Daten
 *   (--belege speichert Bildschirmfotos und Fundstellen zur Kontrolle, nur für den eigenen Rechner)
 */
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import puppeteer from "puppeteer-core";
import robotsParser from "robots-parser";

const require = createRequire(import.meta.url);
const AXE = readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");
const AXE_VERSION = require("axe-core/package.json").version;
const KENNUNG = "Schulstudie-Barrierefreiheit";
const KONTAKT = process.env.KONTAKT; // Adresse, unter der man Sie erreicht, steht in jedem Aufruf
if (!/^https?:\/\/.+|.+@.+/.test(KONTAKT || "")) {
  console.error("Bitte KONTAKT setzen, zum Beispiel: KONTAKT=https://ihre-website.de/ node src/2_pruefen.mjs …");
  process.exit(1);
}
const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const DESKTOP = { width: 1280, height: 1024 };
const MOBIL = { width: 375, height: 812, isMobile: true, hasTouch: true };
const PAUSE = 3000;
const ZEIT = 45000;
const GRENZE = 240000; // je Website insgesamt, danach wird der Browser beendet

const [ein, aus, ...rest] = process.argv.slice(2);
const option = (name) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : null);
const belege = option("--belege");
const PARALLEL = Number(option("--parallel") || 1);
if (belege) mkdirSync(belege, { recursive: true });
const warte = (ms) => new Promise((r) => setTimeout(r, ms));

function csv(text) {
  const zeilen = text.trim().split(/\r?\n/).map((zeile) => {
    const felder = [""];
    let zitat = false;
    for (const c of zeile) {
      if (c === '"') zitat = !zitat;
      else if (c === "," && !zitat) felder.push("");
      else felder[felder.length - 1] += c;
    }
    return felder;
  });
  const kopf = zeilen.shift();
  return zeilen.map((z) => Object.fromEntries(kopf.map((k, i) => [k, z[i] ?? ""])));
}

async function robots(url, ua) {
  const r = new URL("/robots.txt", url).href;
  try {
    const a = await fetch(r, { headers: { "user-agent": ua }, signal: AbortSignal.timeout(20000) });
    if (a.status >= 500) return { status: a.status, darf: () => false };
    const typ = a.headers.get("content-type") || "";
    const p = robotsParser(r, a.ok && !typ.includes("html") ? await a.text() : "");
    return { status: a.status, darf: (u) => p.isAllowed(u, KENNUNG) !== false };
  } catch (e) {
    return { status: 0, fehler: String(e.cause?.code || e.name), darf: () => true };
  }
}

async function pruefeSeite(browser, url, viewport, ua, beleg) {
  const page = await browser.newPage();
  const o = { url };
  try {
    await page.setUserAgent({ userAgent: ua });
    await page.setExtraHTTPHeaders({ "accept-language": "de-DE,de;q=0.9" });
    await page.setViewport(viewport);
    page.on("dialog", (d) => d.dismiss().catch(() => {}));
    let antwort;
    try {
      antwort = await page.goto(url, { waitUntil: "networkidle2", timeout: ZEIT });
    } catch (e) {
      if (e.name !== "TimeoutError") throw e;
      o.nicht_ruhig = true; // Seite lädt dauernd nach, geprüft wird der sichtbare Stand
    }
    await warte(2000);
    // Chrome zeigt bei Problemen eigene Warnseiten, die dürfen nicht mitgemessen werden
    if (!/^https?:/.test(page.url())) throw new Error(`Warnseite von Chrome statt der Website (${page.url().slice(0, 40)})`);
    o.http = antwort?.status() ?? null;
    o.ziel = page.url();
    Object.assign(o, await page.evaluate(() => {
      const t = (document.body?.innerText || "").trim();
      const erkl = [...document.querySelectorAll("a[href]")].filter((a) => /barriere/i.test(a.textContent + " " + a.getAttribute("href")));
      return { titel: document.title.slice(0, 120), sprache: document.documentElement.lang || "", textlaenge: t.length,
        elemente: document.querySelectorAll("*").length, cms: document.querySelector("meta[name=generator i]")?.content?.slice(0, 60) || "",
        link_barrierefreiheit: erkl.length > 0, frames: document.querySelectorAll("frame,iframe").length };
    }));
    if (o.http && o.http >= 400) return o;
    const messe = (welt) => welt.evaluate((tags) => axe.run(document, { runOnly: { type: "tag", values: tags }, iframes: false, resultTypes: ["violations", "incomplete"] }), TAGS);
    let welt = page;
    let r;
    try {
      await welt.evaluate(AXE);
      r = await messe(welt);
    } catch (e) {
      // Alte Skripte (z. B. MooTools) überschreiben Browserfunktionen, die axe braucht. Dann in getrennter Umgebung messen.
      if (!/instanceof/.test(e.message)) throw e;
      welt = page.mainFrame().isolatedRealm();
      await welt.evaluate(AXE);
      r = await messe(welt);
      o.getrennte_umgebung = true;
    }
    o.verstoesse = r.violations.map((v) => ({ regel: v.id, schwere: v.impact, wcag: v.tags.filter((t) => /^wcag\d{3,}$/.test(t)), anzahl: v.nodes.length }));
    o.unklar = r.incomplete.map((v) => ({ regel: v.id, anzahl: v.nodes.length }));
    o.bestanden = r.passes.map((v) => v.id);
    // Cookie-Fenster und Pop-ups verdecken oft die Seite, Kontraste sind dann nicht messbar.
    // Deshalb zweite Messung auf derselben geladenen Seite, bei der diese Ebenen nur ausgeblendet sind (kein Klick).
    o.ebenen = await page.evaluate(() => {
      const flaeche = innerWidth * innerHeight;
      let n = 0;
      const alle = [];
      const sammle = (wurzel, wirt) => {
        for (const e of wurzel.querySelectorAll("*")) {
          alle.push([e, wirt || e]);
          if (e.shadowRoot) sammle(e.shadowRoot, wirt || e);
        }
      };
      sammle(document.body);
      for (const [e, ziel] of alle) {
        if (ziel.hasAttribute("data-studie-ebene")) continue;
        const s = getComputedStyle(e);
        if (s.position !== "fixed" && !(e.matches("dialog[open], [aria-modal=true]"))) continue;
        if (s.display === "none" || s.visibility === "hidden" || Number(s.opacity) === 0) continue;
        const b = e.getBoundingClientRect();
        const sichtbar = Math.max(0, Math.min(b.right, innerWidth) - Math.max(b.left, 0)) * Math.max(0, Math.min(b.bottom, innerHeight) - Math.max(b.top, 0));
        const wort = /cookie|consent|datenschutz|privatsph|einwillig|usercentrics/i.test([e.id, e.getAttribute("class"), ziel.id, (e.innerText || "").slice(0, 400)].join(" "));
        if (e.querySelector("main, nav, header") || !(wort || sichtbar > flaeche * 0.3)) continue;
        ziel.setAttribute("data-studie-ebene", "");
        n++;
      }
      return n;
    });
    if (o.ebenen) {
      if (beleg) await page.screenshot({ path: `${beleg}-mit-ebene.png` });
      await page.addStyleTag({ content: "[data-studie-ebene]{display:none!important}" });
      await warte(300);
      const r2 = await messe(welt);
      o.ohne_ebene = { verstoesse: r2.violations.map((v) => ({ regel: v.id, schwere: v.impact, anzahl: v.nodes.length })), unklar: r2.incomplete.map((v) => ({ regel: v.id, anzahl: v.nodes.length })) };
    }
    if (beleg) {
      await page.screenshot({ path: `${beleg}.png` });
      writeFileSync(`${beleg}.json`, JSON.stringify(r.violations.map((v) => ({ regel: v.id, hilfe: v.help, stellen: v.nodes.slice(0, 4).map((n) => ({ ziel: n.target, html: n.html.slice(0, 300), grund: n.failureSummary?.slice(0, 400) })) })), null, 1));
    }
  } catch (e) {
    o.fehler = String(e.message).split("\n")[0].slice(0, 160);
  } finally {
    if (!o.fehler && viewport === DESKTOP) {
      // Unterseite: erster Menüpunkt auf derselben Website, der weder Startseite noch Datei ist
      o.unterseite = await page.evaluate(() => {
        const start = location.href.split("#")[0].replace(/\/(index\.\w+)?$/, "");
        for (const a of document.querySelectorAll("nav a[href], [role=navigation] a[href], header a[href], #menu a[href], .menu a[href], a[href]")) {
          if (!/^https?:$/.test(a.protocol) || a.host !== location.host) continue;
          const u = a.href.split("#")[0];
          if (u.replace(/\/(index\.\w+)?$/, "") === start || new URL(u).pathname.replace(/\/$/, "") === "" && !new URL(u).search) continue;
          if (/[?;&](lang|focus|frame|page)=/i.test(u) || new URL(u).pathname.replace(/\/(index\.\w+)?$/, "") === location.pathname.replace(/\/(index\.\w+)?$/, "")) continue; // gleiche Seite
          if (/^\/[a-z]{2}(-[a-z]{2})?\/?$/i.test(new URL(u).pathname)) continue; // Sprachfassung
          if (/\.(pdf|docx?|xlsx?|jpe?g|png|zip|ics|mp4)$/i.test(new URL(u).pathname) || /login|logout|wp-admin|impressum|datenschutz/i.test(u)) continue;
          return u;
        }
        return null;
      }).catch(() => null);
    }
    await page.close().catch(() => {});
  }
  return o;
}

/** Gleiche Website trotz http/https, www und Schrägstrich am Ende */
function schluessel(url) {
  const u = new URL(url);
  return u.hostname.replace(/^www\./, "") + u.pathname.replace(/\/$/, "") + u.search;
}

/** Andere Schreibweisen derselben Adresse, falls die eingetragene technisch nicht antwortet */
function varianten(url) {
  const u = new URL(url);
  const host = u.hostname.startsWith("www.") ? u.hostname.slice(4) : `www.${u.hostname}`;
  const rest = u.pathname + u.search;
  const anders = u.protocol === "https:" ? "http:" : "https:";
  return [`${anders}//${u.hostname}${rest}`, `${u.protocol}//${host}${rest}`, `${anders}//${host}${rest}`];
}

async function pruefeWebsite(website, url) {
  const profil = mkdtempSync(join(tmpdir(), "schulstudie-"));
  const z = { website, geprueft: url, zeit: new Date().toISOString(), axe: AXE_VERSION };
  let browser;
  let uhr;
  try {
    browser = await puppeteer.launch({ executablePath: process.env.CHROME || "/usr/bin/google-chrome", headless: true, pipe: true, userDataDir: profil,
      downloadBehavior: { policy: "deny" }, args: ["--disable-gpu", "--no-first-run", "--disable-extensions", "--disable-dev-shm-usage", "--disable-background-networking", "--mute-audio", "--lang=de-DE",
        // Viele Schulseiten haben kein HTTPS. Chrome würde sie sonst durch eine eigene Warnseite ersetzen.
        "--disable-features=HttpsUpgrades,HttpsFirstBalancedMode,HttpsFirstBalancedModeAutoEnable"] });
    uhr = setTimeout(() => { z.abgebrochen = true; browser.process()?.kill("SIGKILL"); }, GRENZE);
    z.browser = await browser.version();
    const ua = (await browser.userAgent()).replace("HeadlessChrome", "Chrome") + ` ${KENNUNG}/1.0 (automatischer Test; +${KONTAKT})`;
    const rb = await robots(url, ua);
    z.robots = { status: rb.status, fehler: rb.fehler };
    if (!rb.darf(url)) z.uebersprungen = "robots.txt";
    else {
      const b = belege ? join(belege, schluessel(website).replace(/[^a-z0-9.-]/gi, "_")) : null;
      z.start = await pruefeSeite(browser, url, DESKTOP, ua, b && `${b}-start`);
      if (z.start.verstoesse) {
        await warte(PAUSE);
        z.mobil = await pruefeSeite(browser, url, MOBIL, ua, b && `${b}-mobil`);
        if (z.start.unterseite && rb.darf(z.start.unterseite)) {
          await warte(PAUSE);
          z.unter = await pruefeSeite(browser, z.start.unterseite, DESKTOP, ua, b && `${b}-unter`);
          delete z.unter.unterseite;
        }
      }
    }
  } catch (e) {
    z.fehler = String(e.message).split("\n")[0].slice(0, 160);
  } finally {
    clearTimeout(uhr);
    await Promise.race([browser?.close().catch(() => {}), warte(10000)]);
    browser?.process()?.kill("SIGKILL");
    try { rmSync(profil, { recursive: true, force: true, maxRetries: 3 }); } catch { /* liegt nur im Temp-Ordner */ }
  }
  return z;
}

const gelungen = (z) => Boolean(z.start?.verstoesse);
const gesperrt = (z) => Boolean(z.uebersprungen) || [401, 403, 429].includes(z.start?.http);

function melde(z, nr, von) {
  const k = (x) => (x?.verstoesse ? `${x.verstoesse.length} Regeln` : x?.fehler || x?.http || "-");
  console.log(`${new Date().toISOString().slice(11, 19)} ${nr}/${von} V${z.versuch} ${z.geprueft} | start ${k(z.start)} | mobil ${k(z.mobil)} | unter ${k(z.unter)} ${z.uebersprungen || z.fehler || ""}`);
}

/** Arbeitet die Liste mit PARALLEL Browsern ab, auf demselben Host immer nur einer. */
async function durchlauf(liste, versuch, pruefe) {
  const offen = [...liste];
  const aktiv = new Set();
  let nr = 0;
  const hostVon = (w) => new URL(w.website).hostname.replace(/^www\./, "");
  await Promise.all(Array.from({ length: PARALLEL }, async () => {
    while (offen.length) {
      const i = offen.findIndex((w) => !aktiv.has(hostVon(w)));
      if (i < 0) { await warte(1000); continue; }
      const [w] = offen.splice(i, 1);
      aktiv.add(hostVon(w));
      const z = { ...(await pruefe(w)), schulnummern: w.schulnummern, versuch };
      appendFileSync(aus, JSON.stringify(z) + "\n");
      melde(z, ++nr, liste.length);
      await warte(PAUSE);
      aktiv.delete(hostVon(w));
    }
  }));
}

const websites = new Map();
for (const s of csv(readFileSync(ein, "utf8"))) {
  if (s.status !== "ok") continue;
  const k = schluessel(s.website);
  if (!websites.has(k)) websites.set(k, { website: s.website, schulnummern: [] });
  websites.get(k).schulnummern.push(s.schulnummer);
}
const lies = () => (existsSync(aus) ? readFileSync(aus, "utf8").split("\n").filter(Boolean).map((z) => JSON.parse(z)) : []);

const erst = new Set(lies().map((z) => schluessel(z.website)));
const alle = [...websites.values()];
const rest1 = alle.filter((w) => !erst.has(schluessel(w.website)));
console.log(`${alle.length} Websites, davon ${rest1.length} noch offen, ${PARALLEL} gleichzeitig`);
await durchlauf(rest1, 1, (w) => pruefeWebsite(w.website, w.website));

const stand = lies();
const gut = new Set(stand.filter((z) => gelungen(z) || gesperrt(z) || z.versuch === 2).map((z) => schluessel(z.website)));
const rest2 = alle.filter((w) => !gut.has(schluessel(w.website)));
console.log(`Zweiter Versuch für ${rest2.length} Websites`);
await durchlauf(rest2, 2, async (w) => {
  let z = await pruefeWebsite(w.website, w.website);
  const erster = z.start?.fehler || z.fehler || z.start?.http || null;
  // Andere Schreibweise nur bei technischen Fehlern der eingetragenen Adresse, nicht bei Sperren
  for (const v of z.start?.fehler?.startsWith("net::ERR") ? varianten(w.website) : []) {
    await warte(PAUSE);
    const y = await pruefeWebsite(w.website, v);
    if (gelungen(y)) { z = { ...y, eingetragene_adresse_fehler: erster }; break; }
  }
  return z;
});
const ende = lies();
console.log(`FERTIG: ${new Set(ende.filter(gelungen).map((z) => schluessel(z.website))).size} von ${alle.length} Websites geprüft`);

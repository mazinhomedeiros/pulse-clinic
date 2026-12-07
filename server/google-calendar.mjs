import crypto from "node:crypto";
import express from "express";
import { hashSecret, makeToken } from "./db.mjs";
import {
  createActiveClinicMiddleware,
  createRequireAuth,
  hasAccess,
} from "./auth.mjs";
import { decryptSecret, encryptSecret } from "./secrets.mjs";
import { audit, origemPublica } from "./security.mjs";
import { safeFetch } from "./net-guard.mjs";

const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_CAL_API = "https://www.googleapis.com/calendar/v3";
const BUSY_CACHE_TTL_MS = 90_000;

const tokenCache = new Map(); // client_email -> { accessToken, expiresAtMs }
const busyCache = new Map(); // clinicId -> { fetchedAt, rangeStartMs, rangeEndMs, intervals }

function nowIso() {
  return new Date().toISOString();
}

function base64url(input) {
  return Buffer.from(input).toString("base64url");
}

export function ensureGoogleCalendarSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS google_calendar_config (
      clinic_id TEXT PRIMARY KEY REFERENCES clinics(id) ON DELETE CASCADE,
      enabled INTEGER NOT NULL DEFAULT 0,
      mode TEXT NOT NULL DEFAULT 'service_account',
      calendar_id TEXT NOT NULL DEFAULT '',
      service_account_email TEXT NOT NULL DEFAULT '',
      service_account_json_enc TEXT NOT NULL DEFAULT '',
      ical_import_url_enc TEXT NOT NULL DEFAULT '',
      ical_feed_token_hash TEXT NOT NULL DEFAULT '',
      ical_feed_token_enc TEXT NOT NULL DEFAULT '',
      block_external_busy INTEGER NOT NULL DEFAULT 1,
      push_appointments INTEGER NOT NULL DEFAULT 1,
      last_sync_at TEXT DEFAULT NULL,
      last_error TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );
  `);

  const aptCols = new Set(db.prepare("PRAGMA table_info(appointments)").all().map((c) => c.name));
  if (!aptCols.has("google_event_id")) {
    db.exec("ALTER TABLE appointments ADD COLUMN google_event_id TEXT NOT NULL DEFAULT ''");
  }
}

export function clearBusyCache(clinicId) {
  if (clinicId) busyCache.delete(clinicId);
  else busyCache.clear();
}

/**
 * Gera e faz cache de um access_token OAuth2 usando Service Account JSON (JWT RS256 puro em node:crypto).
 */
export async function getGoogleAccessToken(sa) {
  if (!sa?.client_email || !sa?.private_key) {
    throw new Error("Credencial da Service Account incompleta (faltam client_email ou private_key).");
  }
  const cached = tokenCache.get(sa.client_email);
  if (cached && cached.expiresAtMs > Date.now() + 60_000) {
    return cached.accessToken;
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const tokenUri = sa.token_uri || GOOGLE_TOKEN_URL;
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = base64url(
    JSON.stringify({
      iss: sa.client_email,
      scope: "https://www.googleapis.com/auth/calendar",
      aud: tokenUri,
      iat: nowSec,
      exp: nowSec + 3600,
    }),
  );
  const unsigned = `${header}.${claim}`;
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(unsigned);
  signer.end();
  const signature = signer.sign(sa.private_key).toString("base64url");
  const assertion = `${unsigned}.${signature}`;

  const body = new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
    assertion,
  }).toString();

  const res = await fetch(tokenUri, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
    signal: AbortSignal.timeout(12_000),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.access_token) {
    throw new Error(json.error_description || json.error || `Falha ao autenticar no Google (${res.status}).`);
  }

  const expiresIn = Math.max(300, Number(json.expires_in || 3600));
  tokenCache.set(sa.client_email, {
    accessToken: json.access_token,
    expiresAtMs: Date.now() + (expiresIn - 120) * 1000,
  });
  return json.access_token;
}

function parseServiceAccount(rawEnc) {
  const plain = decryptSecret(rawEnc);
  if (!plain) return null;
  try {
    const obj = JSON.parse(plain);
    if (obj?.client_email && obj?.private_key) return obj;
  } catch {
    // invalido
  }
  return null;
}

function parseIcsDateToMs(rawValue, isEndDateOnly = false) {
  const v = String(rawValue || "").trim();
  // YYYYMMDD (evento de dia inteiro)
  const dateOnly = v.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (dateOnly) {
    const [, y, m, d] = dateOnly;
    // Interpreta no fuso -03:00 (America/Sao_Paulo)
    const ms = Date.parse(`${y}-${m}-${d}T00:00:00-03:00`);
    return isEndDateOnly ? ms : ms;
  }
  // YYYYMMDDTHHMMSSZ ou YYYYMMDDTHHMMSS
  const dt = v.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/);
  if (dt) {
    const [, y, m, d, hh, mm, ss, z] = dt;
    if (z === "Z") return Date.parse(`${y}-${m}-${d}T${hh}:${mm}:${ss}Z`);
    return Date.parse(`${y}-${m}-${d}T${hh}:${mm}:${ss}-03:00`);
  }
  return NaN;
}

/**
 * Faz parse simples de eventos VEVENT de um feed .ics para extrair intervalos ocupados.
 */
export function parseIcsBusyRanges(icsText, rangeStartMs, rangeEndMs) {
  // Desdobra linhas dobradas RFC 5545 (\r\n seguido de espaco ou tab)
  const unfolded = String(icsText || "").replace(/\r?\n[ \t]/g, "");
  const lines = unfolded.split(/\r?\n/);
  const intervals = [];
  let inEvent = false;
  let ev = {};

  for (const line of lines) {
    if (line === "BEGIN:VEVENT") {
      inEvent = true;
      ev = {};
      continue;
    }
    if (line === "END:VEVENT") {
      inEvent = false;
      const cancelled = String(ev.status || "").toUpperCase() === "CANCELLED";
      const transparent = String(ev.transp || "").toUpperCase() === "TRANSPARENT";
      if (!cancelled && !transparent && ev.start) {
        const startMs = parseIcsDateToMs(ev.start, false);
        let endMs = ev.end ? parseIcsDateToMs(ev.end, true) : startMs + 60 * 60 * 1000;
        if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
          if (startMs < rangeEndMs && endMs > rangeStartMs) {
            intervals.push({ startMs, endMs });
          }
        }
      }
      continue;
    }
    if (!inEvent) continue;
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const keyPart = line.slice(0, colon).toUpperCase();
    const val = line.slice(colon + 1).trim();
    const baseKey = keyPart.split(";")[0];
    if (baseKey === "DTSTART") ev.start = val;
    else if (baseKey === "DTEND") ev.end = val;
    else if (baseKey === "STATUS") ev.status = val;
    else if (baseKey === "TRANSP") ev.transp = val;
  }
  return intervals;
}

function getConfigRow(db, clinicId) {
  ensureGoogleCalendarSchema(db);
  return db.prepare("SELECT * FROM google_calendar_config WHERE clinic_id = ? LIMIT 1").get(clinicId);
}

function recordSyncStatus(db, clinicId, errorMsg = "") {
  try {
    db.prepare(
      "UPDATE google_calendar_config SET last_sync_at = ?, last_error = ?, updated_at = ? WHERE clinic_id = ?",
    ).run(nowIso(), String(errorMsg || "").slice(0, 400), nowIso(), clinicId);
  } catch {
    // ignora
  }
}

/**
 * Busca intervalos ocupados externos na Google Agenda da clínica (com cache de 90s).
 * Nunca derruba a agenda caso o Google esteja indisponível.
 */
export async function fetchExternalBusyIntervals(db, clinicId, rangeStartIso, rangeEndIso, { bypassCache = false } = {}) {
  const cfg = getConfigRow(db, clinicId);
  if (!cfg || !cfg.enabled || !cfg.block_external_busy) return [];

  const reqStartMs = Date.parse(rangeStartIso);
  const reqEndMs = Date.parse(rangeEndIso);
  if (!Number.isFinite(reqStartMs) || !Number.isFinite(reqEndMs)) return [];

  const cached = busyCache.get(clinicId);
  if (
    !bypassCache &&
    cached &&
    Date.now() - cached.fetchedAt < BUSY_CACHE_TTL_MS &&
    cached.rangeStartMs <= reqStartMs &&
    cached.rangeEndMs >= reqEndMs
  ) {
    return cached.intervals;
  }

  // Busca com folga de 1 dia antes e 14 dias à frente para aproveitar cache entre consultas
  const fetchStartMs = Math.min(reqStartMs, Date.now() - 3600_000);
  const fetchEndMs = Math.max(reqEndMs, fetchStartMs + 14 * 86_400_000);

  try {
    let intervals = [];
    if (cfg.mode === "service_account") {
      const sa = parseServiceAccount(cfg.service_account_json_enc);
      const calendarId = String(cfg.calendar_id || "").trim();
      if (!sa || !calendarId) return [];
      const token = await getGoogleAccessToken(sa);
      const res = await fetch(`${GOOGLE_CAL_API}/freeBusy`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          timeMin: new Date(fetchStartMs).toISOString(),
          timeMax: new Date(fetchEndMs).toISOString(),
          timeZone: "America/Sao_Paulo",
          items: [{ id: calendarId }],
        }),
        signal: AbortSignal.timeout(10_000),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json?.error?.message || `Google freeBusy retornou HTTP ${res.status}`);
      }
      const calEntry = json?.calendars?.[calendarId];
      if (calEntry?.errors?.length) {
        throw new Error(`Google Calendar erro: ${calEntry.errors.map((e) => e.reason).join(", ")}`);
      }
      intervals = (calEntry?.busy || [])
        .map((b) => ({ startMs: Date.parse(b.start), endMs: Date.parse(b.end) }))
        .filter((b) => Number.isFinite(b.startMs) && Number.isFinite(b.endMs) && b.endMs > b.startMs);
    } else if (cfg.mode === "ical") {
      const icalUrl = decryptSecret(cfg.ical_import_url_enc);
      if (!icalUrl) return [];
      const { res } = await safeFetch(icalUrl, { timeoutMs: 10_000, maxBytes: 4 * 1024 * 1024 });
      if (!res.ok) throw new Error(`Feed iCal retornou HTTP ${res.status}`);
      const text = await res.text();
      intervals = parseIcsBusyRanges(text, fetchStartMs, fetchEndMs);
    }

    busyCache.set(clinicId, {
      fetchedAt: Date.now(),
      rangeStartMs: fetchStartMs,
      rangeEndMs: fetchEndMs,
      intervals,
    });
    recordSyncStatus(db, clinicId, "");
    return intervals;
  } catch (err) {
    recordSyncStatus(db, clinicId, err?.message || "Erro ao consultar Google Agenda.");
    return cached?.intervals || [];
  }
}

/**
 * Envia/atualiza/remove um agendamento do Pulso diretamente na Google Agenda (modo Service Account).
 */
export async function syncAppointmentToGoogle(db, clinicId, appointmentId) {
  const cfg = getConfigRow(db, clinicId);
  if (!cfg || !cfg.enabled || cfg.mode !== "service_account" || !cfg.push_appointments) {
    return { skipped: true };
  }
  const sa = parseServiceAccount(cfg.service_account_json_enc);
  const calendarId = String(cfg.calendar_id || "").trim();
  if (!sa || !calendarId) return { skipped: true };

  const apt = db
    .prepare(`
      SELECT a.*, p.name AS patient_name, p.phone AS patient_phone,
             s.name AS service_name, pr.name AS professional_name, c.name AS clinic_name
      FROM appointments a
      JOIN clinics c ON c.id = a.clinic_id
      LEFT JOIN patients p ON p.id = a.patient_id
      LEFT JOIN services s ON s.id = a.service_id
      LEFT JOIN professionals pr ON pr.id = a.professional_id
      WHERE a.id = ? AND a.clinic_id = ?
      LIMIT 1
    `)
    .get(appointmentId, clinicId);

  if (!apt) return { skipped: true };

  try {
    const token = await getGoogleAccessToken(sa);
    const encCalId = encodeURIComponent(calendarId);
    const existingEventId = String(apt.google_event_id || "").trim();

    if (apt.status === "cancelled" || apt.status === "no_show") {
      if (existingEventId) {
        await fetch(`${GOOGLE_CAL_API}/calendars/${encCalId}/events/${encodeURIComponent(existingEventId)}`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(10_000),
        });
        db.prepare("UPDATE appointments SET google_event_id = '' WHERE id = ?").run(apt.id);
        clearBusyCache(clinicId);
      }
      recordSyncStatus(db, clinicId, "");
      return { ok: true, action: "deleted" };
    }

    const serviceLabel = apt.service_name || apt.title || "Consulta";
    const who = apt.kind === "block" ? apt.title || "Bloqueio" : apt.patient_name || "Paciente";
    const baseUrl = origemPublica(db);
    const descLines = [
      `Clínica: ${apt.clinic_name}`,
      apt.kind === "block" ? "Tipo: Bloqueio de agenda" : `Paciente: ${who}`,
      apt.patient_phone ? `Telefone/WhatsApp: ${apt.patient_phone}` : "",
      `Procedimento: ${serviceLabel}`,
      apt.professional_name ? `Profissional: ${apt.professional_name}` : "",
      `Status: ${apt.status}`,
      apt.notes ? `Observações: ${apt.notes}` : "",
      apt.confirm_token ? `Link do paciente: ${baseUrl}/confirmar/${apt.confirm_token}` : "",
    ].filter(Boolean);

    const payload = {
      summary: apt.kind === "block" ? `[Bloqueio] ${who}` : `${serviceLabel} — ${who}`,
      description: descLines.join("\n"),
      start: { dateTime: apt.starts_at, timeZone: "America/Sao_Paulo" },
      end: { dateTime: apt.ends_at, timeZone: "America/Sao_Paulo" },
      extendedProperties: {
        private: { pulsoAppointmentId: apt.id, pulsoClinicId: clinicId },
      },
    };

    let res;
    if (existingEventId) {
      res = await fetch(`${GOOGLE_CAL_API}/calendars/${encCalId}/events/${encodeURIComponent(existingEventId)}`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10_000),
      });
      if (res.status === 404 || res.status === 410) {
        res = null; // recria abaixo
      }
    }

    if (!res) {
      res = await fetch(`${GOOGLE_CAL_API}/calendars/${encCalId}/events`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10_000),
      });
    }

    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(json?.error?.message || `Google Events retornou HTTP ${res.status}`);
    }
    if (json.id && json.id !== existingEventId) {
      db.prepare("UPDATE appointments SET google_event_id = ? WHERE id = ?").run(String(json.id), apt.id);
    }
    clearBusyCache(clinicId);
    recordSyncStatus(db, clinicId, "");
    return { ok: true, eventId: json.id || existingEventId };
  } catch (err) {
    recordSyncStatus(db, clinicId, err?.message || "Erro ao sincronizar evento com Google Agenda.");
    return { ok: false, error: err?.message || "Erro ao sincronizar." };
  }
}

/** Dispara sincronização em segundo plano sem travar a resposta HTTP. */
export function scheduleGoogleSync(db, clinicId, appointmentId) {
  syncAppointmentToGoogle(db, clinicId, appointmentId).catch(() => {});
}

function escapeIcs(text) {
  return String(text || "")
    .replace(/\\/g, "\\\\")
    .replace(/\r?\n/g, "\\n")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;");
}

function toIcsUtc(isoStr) {
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return "";
  return d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

/** Gera feed iCalendar (.ics) com os próximos 60 dias de agendamentos da clínica. */
export function buildClinicIcsFeed(db, clinic) {
  const fromIso = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const toIso = new Date(Date.now() + 60 * 86_400_000).toISOString();
  const rows = db
    .prepare(`
      SELECT a.*, p.name AS patient_name, p.phone AS patient_phone,
             s.name AS service_name, pr.name AS professional_name
      FROM appointments a
      LEFT JOIN patients p ON p.id = a.patient_id
      LEFT JOIN services s ON s.id = a.service_id
      LEFT JOIN professionals pr ON pr.id = a.professional_id
      WHERE a.clinic_id = ?
        AND a.starts_at >= ?
        AND a.starts_at <= ?
        AND a.status NOT IN ('cancelled', 'no_show')
      ORDER BY a.starts_at ASC
      LIMIT 400
    `)
    .all(clinic.id, fromIso, toIso);

  const stamp = toIcsUtc(new Date().toISOString());
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Pulso//Agenda Clinica//PT-BR",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escapeIcs(clinic.name)}`,
    "X-WR-TIMEZONE:America/Sao_Paulo",
  ];

  for (const a of rows) {
    const startUtc = toIcsUtc(a.starts_at);
    const endUtc = toIcsUtc(a.ends_at);
    if (!startUtc || !endUtc) continue;
    const summary = a.kind === "block"
      ? `[Bloqueio] ${a.title || "Horário bloqueado"}`
      : `${a.service_name || a.title || "Consulta"} — ${a.patient_name || "Paciente"}`;
    const desc = [
      a.patient_phone ? `WhatsApp: ${a.patient_phone}` : "",
      a.professional_name ? `Profissional: ${a.professional_name}` : "",
      `Status: ${a.status}`,
    ].filter(Boolean).join(" | ");

    lines.push(
      "BEGIN:VEVENT",
      `UID:${a.id}@pulso.clinic`,
      `DTSTAMP:${stamp}`,
      `DTSTART:${startUtc}`,
      `DTEND:${endUtc}`,
      `SUMMARY:${escapeIcs(summary)}`,
      `DESCRIPTION:${escapeIcs(desc)}`,
      "STATUS:CONFIRMED",
      "END:VEVENT",
    );
  }

  lines.push("END:VCALENDAR", "");
  return lines.join("\r\n");
}

function ensureFeedToken(db, clinicId) {
  let row = getConfigRow(db, clinicId);
  if (row?.ical_feed_token_enc && row?.ical_feed_token_hash) {
    const plain = decryptSecret(row.ical_feed_token_enc);
    if (plain) return plain;
  }
  const token = makeToken(24);
  const hash = hashSecret(token);
  const enc = encryptSecret(token);
  const ts = nowIso();
  if (row) {
    db.prepare(
      "UPDATE google_calendar_config SET ical_feed_token_hash = ?, ical_feed_token_enc = ?, updated_at = ? WHERE clinic_id = ?",
    ).run(hash, enc, ts, clinicId);
  } else {
    db.prepare(`
      INSERT INTO google_calendar_config (
        clinic_id, enabled, mode, ical_feed_token_hash, ical_feed_token_enc, updated_at
      ) VALUES (?, 0, 'service_account', ?, ?, ?)
    `).run(clinicId, hash, enc, ts);
  }
  return token;
}

export function createGoogleCalendarAdminRouter(db) {
  ensureGoogleCalendarSchema(db);
  const router = express.Router();
  router.use(createRequireAuth(db), createActiveClinicMiddleware(db));

  router.use((req, res, next) => {
    if (!hasAccess(req, "gestao")) {
      return res.status(403).json({ error: "Apenas a gestão configura a integração com Google Agenda.", code: "ROLE_FORBIDDEN" });
    }
    return next();
  });

  function formatConfig(req) {
    const clinic = req.clinic;
    const token = ensureFeedToken(db, clinic.id);
    const row = getConfigRow(db, clinic.id);
    const baseUrl = origemPublica(db);
    return {
      enabled: Boolean(row?.enabled),
      mode: row?.mode || "service_account",
      calendarId: row?.calendar_id || "",
      serviceAccountEmail: row?.service_account_email || "",
      hasServiceAccount: Boolean(row?.service_account_json_enc),
      hasIcalImportUrl: Boolean(row?.ical_import_url_enc),
      blockExternalBusy: row ? Boolean(row.block_external_busy) : true,
      pushAppointments: row ? Boolean(row.push_appointments) : true,
      lastSyncAt: row?.last_sync_at || null,
      lastError: row?.last_error || "",
      icalFeedUrl: `${baseUrl}/api/public/calendar/${encodeURIComponent(clinic.slug)}.ics?k=${encodeURIComponent(token)}`,
    };
  }

  router.get("/", (req, res) => {
    return res.json(formatConfig(req));
  });

  router.put("/", (req, res) => {
    const clinicId = req.clinic.id;
    const b = req.body || {};
    ensureFeedToken(db, clinicId);
    const current = getConfigRow(db, clinicId);

    const enabled = b.enabled !== undefined ? (b.enabled ? 1 : 0) : Number(current?.enabled || 0);
    const mode = ["service_account", "ical"].includes(String(b.mode || ""))
      ? String(b.mode)
      : current?.mode || "service_account";
    const calendarId = b.calendarId !== undefined ? String(b.calendarId || "").trim().slice(0, 200) : current?.calendar_id || "";
    const blockExternalBusy = b.blockExternalBusy !== undefined ? (b.blockExternalBusy ? 1 : 0) : Number(current?.block_external_busy ?? 1);
    const pushAppointments = b.pushAppointments !== undefined ? (b.pushAppointments ? 1 : 0) : Number(current?.push_appointments ?? 1);

    let saEmail = current?.service_account_email || "";
    let saEnc = current?.service_account_json_enc || "";
    if (b.clearServiceAccount) {
      saEmail = "";
      saEnc = "";
    } else if (typeof b.serviceAccountJson === "string" && b.serviceAccountJson.trim()) {
      let parsed;
      try {
        parsed = JSON.parse(b.serviceAccountJson.trim());
      } catch {
        return res.status(400).json({ error: "O JSON da Service Account não é válido.", code: "INVALID_JSON" });
      }
      if (!parsed.client_email || !parsed.private_key || !String(parsed.private_key).includes("BEGIN PRIVATE KEY")) {
        return res.status(400).json({
          error: "O JSON precisa conter client_email e private_key de uma Service Account do Google Cloud.",
          code: "INVALID_SERVICE_ACCOUNT",
        });
      }
      saEmail = String(parsed.client_email).trim();
      saEnc = encryptSecret(JSON.stringify({
        client_email: saEmail,
        private_key: parsed.private_key,
        token_uri: parsed.token_uri || GOOGLE_TOKEN_URL,
      }));
    }

    let icalEnc = current?.ical_import_url_enc || "";
    if (b.clearIcalImportUrl) {
      icalEnc = "";
    } else if (typeof b.icalImportUrl === "string" && b.icalImportUrl.trim()) {
      const urlStr = b.icalImportUrl.trim();
      if (!/^https?:\/\//i.test(urlStr)) {
        return res.status(400).json({ error: "Informe uma URL https:// válida para o feed iCal.", code: "INVALID_URL" });
      }
      icalEnc = encryptSecret(urlStr);
    }

    db.prepare(`
      UPDATE google_calendar_config
      SET enabled = ?,
          mode = ?,
          calendar_id = ?,
          service_account_email = ?,
          service_account_json_enc = ?,
          ical_import_url_enc = ?,
          block_external_busy = ?,
          push_appointments = ?,
          last_error = '',
          updated_at = ?
      WHERE clinic_id = ?
    `).run(enabled, mode, calendarId, saEmail, saEnc, icalEnc, blockExternalBusy, pushAppointments, nowIso(), clinicId);

    clearBusyCache(clinicId);
    audit(db, req, "google_calendar.config_updated", { meta: { enabled: Boolean(enabled), mode, calendarId } });
    return res.json(formatConfig(req));
  });

  router.post("/test", async (req, res) => {
    const clinicId = req.clinic.id;
    const cfg = getConfigRow(db, clinicId);
    if (!cfg) return res.status(400).json({ error: "Salve a configuração antes de testar.", code: "NOT_CONFIGURED" });

    try {
      const startIso = new Date().toISOString();
      const endIso = new Date(Date.now() + 7 * 86_400_000).toISOString();

      if (cfg.mode === "service_account") {
        const sa = parseServiceAccount(cfg.service_account_json_enc);
        const calendarId = String(cfg.calendar_id || "").trim();
        if (!sa) return res.status(400).json({ error: "Envie o JSON da Service Account antes de testar.", code: "MISSING_CREDENTIALS" });
        if (!calendarId) return res.status(400).json({ error: "Informe o ID da agenda (ex.: e-mail do Google Agenda).", code: "MISSING_CALENDAR_ID" });

        const token = await getGoogleAccessToken(sa);
        const calRes = await fetch(`${GOOGLE_CAL_API}/calendars/${encodeURIComponent(calendarId)}`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(10_000),
        });
        const calJson = await calRes.json().catch(() => ({}));
        if (!calRes.ok) {
          throw new Error(
            calRes.status === 404
              ? `Agenda "${calendarId}" não encontrada ou ainda não foi compartilhada com ${sa.client_email}.`
              : calJson?.error?.message || `Google retornou HTTP ${calRes.status}.`,
          );
        }
        const fbRes = await fetch(`${GOOGLE_CAL_API}/freeBusy`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            timeMin: startIso,
            timeMax: endIso,
            timeZone: "America/Sao_Paulo",
            items: [{ id: calendarId }],
          }),
          signal: AbortSignal.timeout(10_000),
        });
        const fbJson = await fbRes.json().catch(() => ({}));
        const busyCount = (fbJson?.calendars?.[calendarId]?.busy || []).length;
        recordSyncStatus(db, clinicId, "");
        clearBusyCache(clinicId);
        return res.json({
          ok: true,
          calendarSummary: calJson.summary || calendarId,
          timeZone: calJson.timeZone || "America/Sao_Paulo",
          busyCountNext7Days: busyCount,
        });
      }

      const icalUrl = decryptSecret(cfg.ical_import_url_enc);
      if (!icalUrl) return res.status(400).json({ error: "Informe a URL secreta do feed iCal.", code: "MISSING_URL" });
      const { res: r } = await safeFetch(icalUrl, { timeoutMs: 10_000, maxBytes: 4 * 1024 * 1024 });
      if (!r.ok) throw new Error(`Feed iCal retornou HTTP ${r.status}`);
      const txt = await r.text();
      if (!txt.includes("BEGIN:VCALENDAR")) throw new Error("A URL informada não retornou um arquivo iCalendar (.ics) válido.");
      const busy = parseIcsBusyRanges(txt, Date.parse(startIso), Date.parse(endIso));
      recordSyncStatus(db, clinicId, "");
      clearBusyCache(clinicId);
      return res.json({ ok: true, calendarSummary: "Feed iCal externo", busyCountNext7Days: busy.length });
    } catch (err) {
      recordSyncStatus(db, clinicId, err?.message || "Falha no teste.");
      return res.status(400).json({ error: err?.message || "Falha ao conectar com a Google Agenda.", code: "GOOGLE_TEST_FAILED" });
    }
  });

  router.post("/sync-now", async (req, res) => {
    const clinicId = req.clinic.id;
    clearBusyCache(clinicId);
    const cfg = getConfigRow(db, clinicId);
    if (!cfg || !cfg.enabled) {
      return res.status(400).json({ error: "Ative a integração antes de sincronizar.", code: "NOT_ENABLED" });
    }
    const fromIso = new Date(Date.now() - 3600_000).toISOString();
    const toIso = new Date(Date.now() + 60 * 86_400_000).toISOString();
    const busy = await fetchExternalBusyIntervals(db, clinicId, fromIso, toIso, { bypassCache: true });

    let pushed = 0;
    let errors = 0;
    if (cfg.mode === "service_account" && cfg.push_appointments) {
      const upcoming = db
        .prepare(`
          SELECT id FROM appointments
          WHERE clinic_id = ? AND starts_at >= ? AND starts_at <= ? AND status NOT IN ('cancelled', 'no_show')
          ORDER BY starts_at ASC LIMIT 100
        `)
        .all(clinicId, fromIso, toIso);
      for (const a of upcoming) {
        const r = await syncAppointmentToGoogle(db, clinicId, a.id);
        if (r.ok) pushed += 1;
        else if (!r.skipped) errors += 1;
      }
    }
    audit(db, req, "google_calendar.sync_now", { meta: { pushed, errors, externalBusy: busy.length } });
    return res.json({ ok: true, pushed, errors, externalBusy: busy.length });
  });

  router.post("/rotate-feed-token", (req, res) => {
    const clinicId = req.clinic.id;
    const token = makeToken(24);
    db.prepare(
      "UPDATE google_calendar_config SET ical_feed_token_hash = ?, ical_feed_token_enc = ?, updated_at = ? WHERE clinic_id = ?",
    ).run(hashSecret(token), encryptSecret(token), nowIso(), clinicId);
    audit(db, req, "google_calendar.feed_rotated", {});
    return res.json(formatConfig(req));
  });

  return router;
}

export function createPublicCalendarFeedRouter(db) {
  ensureGoogleCalendarSchema(db);
  const router = express.Router();

  router.get("/:slug.ics", (req, res) => {
    const slug = String(req.params.slug || "").trim();
    const key = String(req.query.k || "").trim();
    if (!slug || !key) return res.status(403).type("text/plain").send("Acesso negado.");

    const clinic = db.prepare("SELECT * FROM clinics WHERE slug = ? LIMIT 1").get(slug);
    if (!clinic) return res.status(404).type("text/plain").send("Clínica não encontrada.");

    const cfg = getConfigRow(db, clinic.id);
    if (!cfg?.ical_feed_token_hash) return res.status(403).type("text/plain").send("Feed não configurado.");

    const expected = Buffer.from(cfg.ical_feed_token_hash, "hex");
    const given = Buffer.from(hashSecret(key), "hex");
    if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) {
      return res.status(403).type("text/plain").send("Chave inválida.");
    }

    const ics = buildClinicIcsFeed(db, clinic);
    res.setHeader("Content-Type", "text/calendar; charset=utf-8");
    res.setHeader("Content-Disposition", `inline; filename="${clinic.slug}.ics"`);
    res.setHeader("Cache-Control", "private, max-age=60");
    return res.send(ics);
  });

  return router;
}

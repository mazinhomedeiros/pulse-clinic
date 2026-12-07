import express from "express";
import { makeId } from "./db.mjs";
import {
  createActiveClinicMiddleware,
  createRequireAuth,
  hasAccess,
  hasClinicalAccess,
} from "./auth.mjs";
import { audit } from "./security.mjs";

export const ESTOQUE_CATEGORIES = [
  "Toxina Botulínica",
  "Preenchedor",
  "Bioestimulador",
  "Laser / Insumo",
  "Cirúrgico",
  "Medicamento / Colírio",
  "Descartável",
  "Outro",
];

export const ESTOQUE_UNITS = ["un", "U", "ml", "frasco", "seringa", "ampola", "cx", "kit"];

function nowIso() {
  return new Date().toISOString();
}

function todayYmd() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function cleanText(v, max = 180) {
  return String(v ?? "").trim().slice(0, max);
}

function cleanDate(v) {
  const s = String(v ?? "").trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : "";
}

function daysBetween(ymdA, ymdB) {
  if (!ymdA || !ymdB) return null;
  const a = Date.parse(`${ymdA}T12:00:00Z`);
  const b = Date.parse(`${ymdB}T12:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((b - a) / 86_400_000);
}

export function ensureEstoqueSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS inventory_items (
      id TEXT PRIMARY KEY,
      clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'Cosmiatria',
      unit TEXT NOT NULL DEFAULT 'un',
      brand TEXT NOT NULL DEFAULT '',
      anvisa_reg TEXT NOT NULL DEFAULT '',
      min_qty REAL NOT NULL DEFAULT 0,
      unit_cost_cents INTEGER NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS inventory_batches (
      id TEXT PRIMARY KEY,
      clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      item_id TEXT NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
      lot_number TEXT NOT NULL,
      expires_at TEXT NOT NULL DEFAULT '',
      qty_initial REAL NOT NULL DEFAULT 0,
      qty_available REAL NOT NULL DEFAULT 0,
      unit_cost_cents INTEGER NOT NULL DEFAULT 0,
      supplier TEXT NOT NULL DEFAULT '',
      received_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS inventory_movements (
      id TEXT PRIMARY KEY,
      clinic_id TEXT NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      item_id TEXT NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
      batch_id TEXT DEFAULT NULL REFERENCES inventory_batches(id) ON DELETE SET NULL,
      kind TEXT NOT NULL,
      qty REAL NOT NULL,
      lot_number TEXT NOT NULL DEFAULT '',
      expires_at TEXT NOT NULL DEFAULT '',
      patient_id TEXT DEFAULT NULL REFERENCES patients(id) ON DELETE SET NULL,
      appointment_id TEXT DEFAULT NULL REFERENCES appointments(id) ON DELETE SET NULL,
      clinical_note_id TEXT DEFAULT NULL,
      application_area TEXT NOT NULL DEFAULT '',
      reason TEXT NOT NULL DEFAULT '',
      unit_cost_cents INTEGER NOT NULL DEFAULT 0,
      created_by_user TEXT NOT NULL DEFAULT '',
      created_by_name TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_inv_items_clinic ON inventory_items (clinic_id, active);
    CREATE INDEX IF NOT EXISTS idx_inv_batches_item ON inventory_batches (clinic_id, item_id, expires_at);
    CREATE INDEX IF NOT EXISTS idx_inv_mov_clinic ON inventory_movements (clinic_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_inv_mov_patient ON inventory_movements (clinic_id, patient_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_inv_mov_appt ON inventory_movements (clinic_id, appointment_id);
  `);
}

function batchExpiryStatus(expiresAt, today) {
  if (!expiresAt) return { expiryStatus: "sem_validade", daysToExpire: null };
  const days = daysBetween(today, expiresAt);
  if (days == null) return { expiryStatus: "sem_validade", daysToExpire: null };
  if (days < 0) return { expiryStatus: "vencido", daysToExpire: days };
  if (days <= 60) return { expiryStatus: "vencendo", daysToExpire: days };
  return { expiryStatus: "valido", daysToExpire: days };
}

function formatBatch(row, today) {
  const exp = batchExpiryStatus(row.expires_at, today);
  return {
    id: row.id,
    itemId: row.item_id,
    lotNumber: row.lot_number,
    expiresAt: row.expires_at || "",
    qtyInitial: Number(row.qty_initial || 0),
    qtyAvailable: Number(row.qty_available || 0),
    unitCostCents: Number(row.unit_cost_cents || 0),
    supplier: row.supplier || "",
    receivedAt: row.received_at,
    createdAt: row.created_at,
    ...exp,
  };
}

function formatMovement(row) {
  return {
    id: row.id,
    itemId: row.item_id,
    itemName: row.item_name || "",
    itemUnit: row.item_unit || "un",
    itemBrand: row.item_brand || "",
    itemCategory: row.item_category || "",
    batchId: row.batch_id || null,
    kind: row.kind,
    qty: Number(row.qty || 0),
    lotNumber: row.lot_number || "",
    expiresAt: row.expires_at || "",
    patientId: row.patient_id || null,
    patientName: row.patient_name || "",
    appointmentId: row.appointment_id || null,
    appointmentStartsAt: row.appointment_starts_at || null,
    clinicalNoteId: row.clinical_note_id || null,
    applicationArea: row.application_area || "",
    reason: row.reason || "",
    unitCostCents: Number(row.unit_cost_cents || 0),
    createdBy: row.created_by_name || "",
    createdAt: row.created_at,
  };
}

export function createEstoqueRouter(db) {
  ensureEstoqueSchema(db);
  const router = express.Router();
  router.use(createRequireAuth(db), createActiveClinicMiddleware(db));

  const requireClinical = (req, res, next) => {
    if (!hasClinicalAccess(req)) {
      return res.status(403).json({
        error: "O controle de estoque clínico é restrito à equipe clínica e à gestão.",
        code: "ROLE_FORBIDDEN",
      });
    }
    return next();
  };
  router.use(requireClinical);

  // GET /api/admin/estoque — catálogo com lotes (FEFO) e resumo de alertas
  router.get("/", (req, res) => {
    const clinicId = req.clinic.id;
    const includeInactive = req.query.includeInactive === "1";
    const today = todayYmd();

    const itemRows = db
      .prepare(`
        SELECT * FROM inventory_items
        WHERE clinic_id = ? ${includeInactive ? "" : "AND active = 1"}
        ORDER BY active DESC, name ASC
      `)
      .all(clinicId);

    const batchRows = db
      .prepare(`
        SELECT * FROM inventory_batches
        WHERE clinic_id = ?
        ORDER BY CASE WHEN expires_at = '' THEN '9999-12-31' ELSE expires_at END ASC, created_at ASC
      `)
      .all(clinicId);

    const batchesByItem = new Map();
    for (const b of batchRows) {
      if (!batchesByItem.has(b.item_id)) batchesByItem.set(b.item_id, []);
      batchesByItem.get(b.item_id).push(formatBatch(b, today));
    }

    let lowStockCount = 0;
    let outOfStockCount = 0;
    let expiringSoonCount = 0;
    let expiredCount = 0;
    let totalValueCents = 0;

    const items = itemRows.map((it) => {
      const allBatches = batchesByItem.get(it.id) || [];
      const activeBatches = allBatches.filter((b) => b.qtyAvailable > 0);
      const validBatches = activeBatches.filter((b) => b.expiryStatus !== "vencido");
      const qtyAvailable = Number(activeBatches.reduce((s, b) => s + b.qtyAvailable, 0).toFixed(4));
      const qtyUsable = Number(validBatches.reduce((s, b) => s + b.qtyAvailable, 0).toFixed(4));
      const minQty = Number(it.min_qty || 0);
      const hasExpired = activeBatches.some((b) => b.expiryStatus === "vencido");
      const hasExpiringSoon = activeBatches.some((b) => b.expiryStatus === "vencendo");

      for (const b of activeBatches) {
        if (b.expiryStatus === "vencido") expiredCount += 1;
        else if (b.expiryStatus === "vencendo") expiringSoonCount += 1;
        const unitCost = b.unitCostCents || Number(it.unit_cost_cents || 0);
        totalValueCents += Math.round(b.qtyAvailable * unitCost);
      }

      let stockStatus = "ok";
      if (qtyUsable <= 0) {
        stockStatus = "zerado";
        if (it.active) outOfStockCount += 1;
      } else if (minQty > 0 && qtyUsable <= minQty) {
        stockStatus = "baixo";
        if (it.active) lowStockCount += 1;
      }

      const nextExpiry = activeBatches.find((b) => b.expiresAt)?.expiresAt || "";

      return {
        id: it.id,
        name: it.name,
        category: it.category,
        unit: it.unit,
        brand: it.brand || "",
        anvisaReg: it.anvisa_reg || "",
        minQty,
        unitCostCents: Number(it.unit_cost_cents || 0),
        notes: it.notes || "",
        active: Boolean(it.active),
        qtyAvailable,
        qtyUsable,
        stockStatus,
        hasExpired,
        hasExpiringSoon,
        nextExpiry,
        batches: allBatches,
        activeBatches,
        createdAt: it.created_at,
        updatedAt: it.updated_at,
      };
    });

    return res.json({
      categories: ESTOQUE_CATEGORIES,
      units: ESTOQUE_UNITS,
      summary: {
        totalItems: items.filter((i) => i.active).length,
        lowStockCount,
        outOfStockCount,
        expiringSoonCount,
        expiredCount,
        totalValueCents,
      },
      items,
    });
  });

  // POST /api/admin/estoque/itens — cria produto (e opcionalmente lote inicial)
  router.post("/itens", (req, res) => {
    const clinicId = req.clinic.id;
    const b = req.body || {};
    const name = cleanText(b.name, 140);
    if (name.length < 2) {
      return res.status(400).json({ error: "Informe o nome do produto ou insumo.", code: "INVALID_NAME" });
    }
    const category = cleanText(b.category || "Outro", 60) || "Outro";
    const unit = cleanText(b.unit || "un", 24) || "un";
    const brand = cleanText(b.brand, 80);
    const anvisaReg = cleanText(b.anvisaReg, 60);
    const minQty = Math.max(0, Number(b.minQty || 0) || 0);
    const unitCostCents = Math.max(0, Math.round(Number(b.unitCostCents || 0) || 0));
    const notes = cleanText(b.notes, 500);

    const initQty = Number(b.initialQty || 0);
    const initLot = cleanText(b.initialLotNumber, 80);
    const initExpiry = cleanDate(b.initialExpiresAt);
    const initSupplier = cleanText(b.initialSupplier, 120);

    const id = makeId("inv");
    const ts = nowIso();

    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare(`
        INSERT INTO inventory_items (
          id, clinic_id, name, category, unit, brand, anvisa_reg, min_qty, unit_cost_cents, notes, active, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
      `).run(id, clinicId, name, category, unit, brand, anvisaReg, minQty, unitCostCents, notes, ts, ts);

      let batchId = null;
      if (Number.isFinite(initQty) && initQty > 0) {
        batchId = makeId("lot");
        const lotNumber = initLot || `LOTE-${todayYmd().replace(/-/g, "")}`;
        db.prepare(`
          INSERT INTO inventory_batches (
            id, clinic_id, item_id, lot_number, expires_at, qty_initial, qty_available, unit_cost_cents, supplier, received_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(batchId, clinicId, id, lotNumber, initExpiry, initQty, initQty, unitCostCents, initSupplier, todayYmd(), ts, ts);

        db.prepare(`
          INSERT INTO inventory_movements (
            id, clinic_id, item_id, batch_id, kind, qty, lot_number, expires_at,
            reason, unit_cost_cents, created_by_user, created_by_name, created_at
          ) VALUES (?, ?, ?, ?, 'in', ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          makeId("mov"), clinicId, id, batchId, initQty, lotNumber, initExpiry,
          "Estoque inicial", unitCostCents, req.user.id, req.user.name || req.user.email, ts,
        );
      }

      db.exec("COMMIT");
      audit(db, req, "estoque.item_created", { meta: { itemId: id, name, initQty } });
      return res.status(201).json({ ok: true, id, batchId });
    } catch (err) {
      db.exec("ROLLBACK");
      return res.status(500).json({ error: err?.message || "Erro ao cadastrar produto.", code: "DB_ERROR" });
    }
  });

  // PATCH /api/admin/estoque/itens/:id — edita produto
  router.patch("/itens/:id", (req, res) => {
    const clinicId = req.clinic.id;
    const existing = db.prepare("SELECT * FROM inventory_items WHERE id = ? AND clinic_id = ?").get(req.params.id, clinicId);
    if (!existing) return res.status(404).json({ error: "Produto não encontrado.", code: "NOT_FOUND" });

    const b = req.body || {};
    const name = b.name !== undefined ? cleanText(b.name, 140) : existing.name;
    if (name.length < 2) return res.status(400).json({ error: "Nome inválido.", code: "INVALID_NAME" });

    db.prepare(`
      UPDATE inventory_items
      SET name = ?,
          category = ?,
          unit = ?,
          brand = ?,
          anvisa_reg = ?,
          min_qty = ?,
          unit_cost_cents = ?,
          notes = ?,
          active = ?,
          updated_at = ?
      WHERE id = ? AND clinic_id = ?
    `).run(
      name,
      b.category !== undefined ? cleanText(b.category, 60) || existing.category : existing.category,
      b.unit !== undefined ? cleanText(b.unit, 24) || existing.unit : existing.unit,
      b.brand !== undefined ? cleanText(b.brand, 80) : existing.brand,
      b.anvisaReg !== undefined ? cleanText(b.anvisaReg, 60) : existing.anvisa_reg,
      b.minQty !== undefined ? Math.max(0, Number(b.minQty || 0) || 0) : existing.min_qty,
      b.unitCostCents !== undefined ? Math.max(0, Math.round(Number(b.unitCostCents || 0) || 0)) : existing.unit_cost_cents,
      b.notes !== undefined ? cleanText(b.notes, 500) : existing.notes,
      b.active !== undefined ? (b.active ? 1 : 0) : existing.active,
      nowIso(),
      existing.id,
      clinicId,
    );
    audit(db, req, "estoque.item_updated", { meta: { itemId: existing.id } });
    return res.json({ ok: true });
  });

  // DELETE /api/admin/estoque/itens/:id — desativa se houver histórico, ou apaga
  router.delete("/itens/:id", (req, res) => {
    if (!hasAccess(req, "gestao")) {
      return res.status(403).json({ error: "Apenas a gestão pode remover itens do estoque.", code: "ROLE_FORBIDDEN" });
    }
    const clinicId = req.clinic.id;
    const existing = db.prepare("SELECT id, name FROM inventory_items WHERE id = ? AND clinic_id = ?").get(req.params.id, clinicId);
    if (!existing) return res.status(404).json({ error: "Produto não encontrado.", code: "NOT_FOUND" });

    const hasMov = db.prepare("SELECT 1 FROM inventory_movements WHERE item_id = ? AND clinic_id = ? LIMIT 1").get(existing.id, clinicId);
    if (hasMov) {
      db.prepare("UPDATE inventory_items SET active = 0, updated_at = ? WHERE id = ?").run(nowIso(), existing.id);
      audit(db, req, "estoque.item_archived", { meta: { itemId: existing.id } });
      return res.json({ ok: true, archived: true });
    }
    db.prepare("DELETE FROM inventory_items WHERE id = ? AND clinic_id = ?").run(existing.id, clinicId);
    audit(db, req, "estoque.item_deleted", { meta: { itemId: existing.id } });
    return res.json({ ok: true, deleted: true });
  });

  // POST /api/admin/estoque/itens/:id/lotes — entrada de lote com validade
  router.post("/itens/:id/lotes", (req, res) => {
    const clinicId = req.clinic.id;
    const item = db.prepare("SELECT * FROM inventory_items WHERE id = ? AND clinic_id = ?").get(req.params.id, clinicId);
    if (!item) return res.status(404).json({ error: "Produto não encontrado.", code: "NOT_FOUND" });

    const b = req.body || {};
    const lotNumber = cleanText(b.lotNumber, 80);
    if (!lotNumber) return res.status(400).json({ error: "Informe o número do lote.", code: "INVALID_LOT" });

    const qty = Number(b.qty);
    if (!Number.isFinite(qty) || qty <= 0) {
      return res.status(400).json({ error: "Informe uma quantidade maior que zero.", code: "INVALID_QTY" });
    }
    const expiresAt = cleanDate(b.expiresAt);
    const supplier = cleanText(b.supplier, 120);
    const reason = cleanText(b.reason || "Entrada de lote", 200);
    const unitCostCents = b.unitCostCents != null
      ? Math.max(0, Math.round(Number(b.unitCostCents) || 0))
      : Number(item.unit_cost_cents || 0);
    const receivedAt = cleanDate(b.receivedAt) || todayYmd();
    const ts = nowIso();

    db.exec("BEGIN IMMEDIATE");
    try {
      const sameBatch = db
        .prepare("SELECT * FROM inventory_batches WHERE clinic_id = ? AND item_id = ? AND lower(lot_number) = lower(?) AND expires_at = ? LIMIT 1")
        .get(clinicId, item.id, lotNumber, expiresAt);

      let batchId;
      if (sameBatch) {
        batchId = sameBatch.id;
        db.prepare(`
          UPDATE inventory_batches
          SET qty_initial = qty_initial + ?,
              qty_available = qty_available + ?,
              unit_cost_cents = CASE WHEN ? > 0 THEN ? ELSE unit_cost_cents END,
              supplier = CASE WHEN ? != '' THEN ? ELSE supplier END,
              updated_at = ?
          WHERE id = ?
        `).run(qty, qty, unitCostCents, unitCostCents, supplier, supplier, ts, batchId);
      } else {
        batchId = makeId("lot");
        db.prepare(`
          INSERT INTO inventory_batches (
            id, clinic_id, item_id, lot_number, expires_at, qty_initial, qty_available, unit_cost_cents, supplier, received_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(batchId, clinicId, item.id, lotNumber, expiresAt, qty, qty, unitCostCents, supplier, receivedAt, ts, ts);
      }

      const movId = makeId("mov");
      db.prepare(`
        INSERT INTO inventory_movements (
          id, clinic_id, item_id, batch_id, kind, qty, lot_number, expires_at,
          reason, unit_cost_cents, created_by_user, created_by_name, created_at
        ) VALUES (?, ?, ?, ?, 'in', ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(movId, clinicId, item.id, batchId, qty, lotNumber, expiresAt, reason, unitCostCents, req.user.id, req.user.name || req.user.email, ts);

      db.exec("COMMIT");
      audit(db, req, "estoque.batch_in", { meta: { itemId: item.id, batchId, lotNumber, qty } });
      return res.status(201).json({ ok: true, batchId, movementId: movId });
    } catch (err) {
      db.exec("ROLLBACK");
      return res.status(500).json({ error: err?.message || "Erro ao lançar entrada de lote.", code: "DB_ERROR" });
    }
  });

  // POST /api/admin/estoque/movimentacoes — saída/consumo (vinculável a paciente/atendimento), descarte ou ajuste
  router.post("/movimentacoes", (req, res) => {
    const clinicId = req.clinic.id;
    const b = req.body || {};
    const kind = String(b.kind || "out").trim();
    if (!["out", "discard", "adjust"].includes(kind)) {
      return res.status(400).json({ error: "Tipo inválido. Use out, discard ou adjust.", code: "INVALID_KIND" });
    }

    const item = db.prepare("SELECT * FROM inventory_items WHERE id = ? AND clinic_id = ?").get(String(b.itemId || ""), clinicId);
    if (!item) return res.status(404).json({ error: "Produto não encontrado.", code: "NOT_FOUND" });

    const qty = Number(b.qty);
    if (!Number.isFinite(qty) || (kind === "adjust" ? qty === 0 : qty <= 0)) {
      return res.status(400).json({ error: "Informe uma quantidade válida.", code: "INVALID_QTY" });
    }

    const patientId = b.patientId ? String(b.patientId).trim() : null;
    if (patientId) {
      const pat = db.prepare("SELECT id FROM patients WHERE id = ? AND clinic_id = ?").get(patientId, clinicId);
      if (!pat) return res.status(404).json({ error: "Paciente não encontrado nesta clínica.", code: "PATIENT_NOT_FOUND" });
    }

    const appointmentId = b.appointmentId ? String(b.appointmentId).trim() : null;
    if (appointmentId) {
      const apt = db.prepare("SELECT id FROM appointments WHERE id = ? AND clinic_id = ?").get(appointmentId, clinicId);
      if (!apt) return res.status(404).json({ error: "Atendimento não encontrado nesta clínica.", code: "APPOINTMENT_NOT_FOUND" });
    }

    const clinicalNoteId = b.clinicalNoteId ? String(b.clinicalNoteId).trim() : null;
    const applicationArea = cleanText(b.applicationArea, 140);
    const reason = cleanText(b.reason, 240);
    const allowExpired = Boolean(b.allowExpired) || kind === "discard";
    const today = todayYmd();
    const ts = nowIso();

    db.exec("BEGIN IMMEDIATE");
    try {
      let batch = null;
      if (b.batchId) {
        batch = db
          .prepare("SELECT * FROM inventory_batches WHERE id = ? AND item_id = ? AND clinic_id = ? LIMIT 1")
          .get(String(b.batchId), item.id, clinicId);
        if (!batch) {
          db.exec("ROLLBACK");
          return res.status(404).json({ error: "Lote não encontrado para este produto.", code: "BATCH_NOT_FOUND" });
        }
      } else {
        // FEFO automático: escolhe primeiro lote válido com saldo suficiente
        const candidates = db
          .prepare(`
            SELECT * FROM inventory_batches
            WHERE clinic_id = ? AND item_id = ? AND qty_available > 0
            ORDER BY CASE WHEN expires_at = '' THEN '9999-12-31' ELSE expires_at END ASC, created_at ASC
          `)
          .all(clinicId, item.id);
        batch = candidates.find((c) => {
          const exp = batchExpiryStatus(c.expires_at, today);
          if (!allowExpired && exp.expiryStatus === "vencido") return false;
          return kind === "adjust" ? true : Number(c.qty_available) >= qty;
        });
        if (!batch) {
          db.exec("ROLLBACK");
          return res.status(400).json({
            error: "Nenhum lote válido com saldo suficiente disponível para esta baixa.",
            code: "INSUFFICIENT_STOCK",
          });
        }
      }

      const exp = batchExpiryStatus(batch.expires_at, today);
      if (kind === "out" && !allowExpired && exp.expiryStatus === "vencido") {
        db.exec("ROLLBACK");
        return res.status(400).json({
          error: `Lote ${batch.lot_number} vencido em ${batch.expires_at}. Use descarte ou escolha outro lote válido.`,
          code: "EXPIRED_BATCH",
        });
      }

      const currentQty = Number(batch.qty_available || 0);
      const nextQty = kind === "adjust" ? Number((currentQty + qty).toFixed(4)) : Number((currentQty - qty).toFixed(4));
      if (nextQty < 0) {
        db.exec("ROLLBACK");
        return res.status(400).json({
          error: `Saldo insuficiente no lote ${batch.lot_number} (disponível: ${currentQty} ${item.unit}).`,
          code: "INSUFFICIENT_STOCK",
        });
      }

      db.prepare("UPDATE inventory_batches SET qty_available = ?, updated_at = ? WHERE id = ?").run(nextQty, ts, batch.id);

      const movId = makeId("mov");
      db.prepare(`
        INSERT INTO inventory_movements (
          id, clinic_id, item_id, batch_id, kind, qty, lot_number, expires_at,
          patient_id, appointment_id, clinical_note_id, application_area, reason,
          unit_cost_cents, created_by_user, created_by_name, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        movId,
        clinicId,
        item.id,
        batch.id,
        kind,
        qty,
        batch.lot_number,
        batch.expires_at || "",
        patientId,
        appointmentId,
        clinicalNoteId,
        applicationArea,
        reason || (patientId ? "Aplicação / uso em atendimento" : kind === "discard" ? "Descarte" : "Saída"),
        Number(batch.unit_cost_cents || item.unit_cost_cents || 0),
        req.user.id,
        req.user.name || req.user.email,
        ts,
      );

      db.exec("COMMIT");
      audit(db, req, "estoque.movement", { meta: { movId, itemId: item.id, batchId: batch.id, kind, qty, patientId, appointmentId } });

      const created = db
        .prepare(`
          SELECT m.*, i.name AS item_name, i.unit AS item_unit, i.brand AS item_brand, i.category AS item_category,
                 p.name AS patient_name, a.starts_at AS appointment_starts_at
          FROM inventory_movements m
          JOIN inventory_items i ON i.id = m.item_id
          LEFT JOIN patients p ON p.id = m.patient_id
          LEFT JOIN appointments a ON a.id = m.appointment_id
          WHERE m.id = ?
        `)
        .get(movId);

      return res.status(201).json({ ok: true, movement: formatMovement(created), remainingBatchQty: nextQty });
    } catch (err) {
      db.exec("ROLLBACK");
      return res.status(500).json({ error: err?.message || "Erro ao registrar movimentação.", code: "DB_ERROR" });
    }
  });

  // GET /api/admin/estoque/movimentacoes — histórico geral ou por paciente/atendimento/produto
  router.get("/movimentacoes", (req, res) => {
    const clinicId = req.clinic.id;
    const where = ["m.clinic_id = ?"];
    const params = [clinicId];

    if (req.query.itemId) {
      where.push("m.item_id = ?");
      params.push(String(req.query.itemId));
    }
    if (req.query.patientId) {
      where.push("m.patient_id = ?");
      params.push(String(req.query.patientId));
    }
    if (req.query.appointmentId) {
      where.push("m.appointment_id = ?");
      params.push(String(req.query.appointmentId));
    }
    if (req.query.kind && ["in", "out", "discard", "adjust"].includes(String(req.query.kind))) {
      where.push("m.kind = ?");
      params.push(String(req.query.kind));
    }

    const limit = Math.min(300, Math.max(10, Number(req.query.limit || 100) || 100));
    const rows = db
      .prepare(`
        SELECT m.*, i.name AS item_name, i.unit AS item_unit, i.brand AS item_brand, i.category AS item_category,
               p.name AS patient_name, a.starts_at AS appointment_starts_at
        FROM inventory_movements m
        JOIN inventory_items i ON i.id = m.item_id
        LEFT JOIN patients p ON p.id = m.patient_id
        LEFT JOIN appointments a ON a.id = m.appointment_id
        WHERE ${where.join(" AND ")}
        ORDER BY m.created_at DESC
        LIMIT ?
      `)
      .all(...params, limit);

    return res.json({ movements: rows.map(formatMovement) });
  });

  // DELETE /api/admin/estoque/movimentacoes/:id — estorna movimentação devolvendo/ajustando saldo do lote
  router.delete("/movimentacoes/:id", (req, res) => {
    const clinicId = req.clinic.id;
    const mov = db.prepare("SELECT * FROM inventory_movements WHERE id = ? AND clinic_id = ?").get(req.params.id, clinicId);
    if (!mov) return res.status(404).json({ error: "Movimentação não encontrada.", code: "NOT_FOUND" });

    if (mov.created_by_user !== req.user.id && !hasAccess(req, "gestao")) {
      return res.status(403).json({ error: "Só quem lançou ou a gestão pode estornar este registro.", code: "ROLE_FORBIDDEN" });
    }

    db.exec("BEGIN IMMEDIATE");
    try {
      if (mov.batch_id) {
        const batch = db.prepare("SELECT * FROM inventory_batches WHERE id = ? AND clinic_id = ?").get(mov.batch_id, clinicId);
        if (batch) {
          const curr = Number(batch.qty_available || 0);
          let restored = curr;
          if (mov.kind === "out" || mov.kind === "discard") restored = Number((curr + Number(mov.qty)).toFixed(4));
          else if (mov.kind === "in") restored = Number((curr - Number(mov.qty)).toFixed(4));
          else if (mov.kind === "adjust") restored = Number((curr - Number(mov.qty)).toFixed(4));
          if (restored < 0) {
            db.exec("ROLLBACK");
            return res.status(409).json({
              error: "Não é possível estornar esta entrada pois parte do lote já foi consumida.",
              code: "BATCH_ALREADY_CONSUMED",
            });
          }
          db.prepare("UPDATE inventory_batches SET qty_available = ?, updated_at = ? WHERE id = ?").run(restored, nowIso(), batch.id);
        }
      }
      db.prepare("DELETE FROM inventory_movements WHERE id = ? AND clinic_id = ?").run(mov.id, clinicId);
      db.exec("COMMIT");
      audit(db, req, "estoque.movement_reverted", { meta: { movId: mov.id, itemId: mov.item_id, kind: mov.kind, qty: mov.qty } });
      return res.json({ ok: true });
    } catch (err) {
      db.exec("ROLLBACK");
      return res.status(500).json({ error: err?.message || "Erro ao estornar movimentação.", code: "DB_ERROR" });
    }
  });

  return router;
}

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, Package, Plus, RotateCcw } from "lucide-react";
import {
  api,
  formatDateBr,
  type EstoqueItem,
  type EstoqueMovement,
} from "../lib/api";
import "../styles/estoque.css";

interface AppointmentBrief {
  id: string;
  startsAt: string;
  serviceTitle?: string;
}

export const PacienteInsumosPanel: React.FC<{
  patientId: string;
  appointmentId?: string | null;
  appointments?: AppointmentBrief[];
}> = ({ patientId, appointmentId = null, appointments = [] }) => {
  const [items, setItems] = useState<EstoqueItem[]>([]);
  const [history, setHistory] = useState<EstoqueMovement[]>([]);
  const [selectedItemId, setSelectedItemId] = useState("");
  const [selectedBatchId, setSelectedBatchId] = useState("");
  const [selectedApptId, setSelectedApptId] = useState(appointmentId || "");
  const [qty, setQty] = useState("");
  const [area, setArea] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const [cat, mov] = await Promise.all([
        api.estoque.list(),
        api.estoque.listMovements({ patientId, limit: 100 }),
      ]);
      setItems(cat.items || []);
      setHistory(mov.movements || []);
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : "Erro ao carregar insumos." });
    }
  }, [patientId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (appointmentId) setSelectedApptId(appointmentId);
  }, [appointmentId]);

  const usableItems = useMemo(
    () => items.filter((it) => it.active && it.activeBatches.some((b) => b.expiryStatus !== "vencido")),
    [items],
  );

  const selectedItem = useMemo(
    () => usableItems.find((i) => i.id === selectedItemId) || null,
    [usableItems, selectedItemId],
  );

  const validBatches = useMemo(
    () => (selectedItem ? selectedItem.activeBatches.filter((b) => b.expiryStatus !== "vencido") : []),
    [selectedItem],
  );

  useEffect(() => {
    if (validBatches.length > 0 && !validBatches.some((b) => b.id === selectedBatchId)) {
      setSelectedBatchId(validBatches[0].id);
    } else if (validBatches.length === 0) {
      setSelectedBatchId("");
    }
  }, [validBatches, selectedBatchId]);

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    if (!selectedItem || !selectedBatchId) {
      return setMsg({ ok: false, text: "Selecione um produto e um lote válido." });
    }
    const q = Number(qty.replace(",", "."));
    if (!Number.isFinite(q) || q <= 0) {
      return setMsg({ ok: false, text: "Informe a quantidade aplicada." });
    }
    setBusy(true);
    try {
      await api.estoque.addMovement({
        itemId: selectedItem.id,
        batchId: selectedBatchId,
        kind: "out",
        qty: q,
        patientId,
        appointmentId: selectedApptId || null,
        applicationArea: area.trim(),
        reason: reason.trim() || "Aplicação registrada no prontuário",
      });
      setQty("");
      setArea("");
      setReason("");
      setMsg({ ok: true, text: `Baixa registrada (${q} ${selectedItem.unit}) e lote vinculado ao prontuário.` });
      await load();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : "Erro ao registrar uso." });
    } finally {
      setBusy(false);
    }
  };

  const handleRevert = async (movId: string) => {
    if (!window.confirm("Estornar este lançamento e devolver a quantidade ao lote?")) return;
    setBusy(true);
    try {
      await api.estoque.revertMovement(movId);
      setMsg({ ok: true, text: "Lançamento estornado e saldo devolvido ao estoque." });
      await load();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : "Não foi possível estornar." });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pin-wrap">
      {msg && (
        <div className={`est-notice ${msg.ok ? "ok" : "err"}`} role="status">
          {msg.ok ? <CheckCircle2 size={15} /> : <AlertTriangle size={15} />}
          <span>{msg.text}</span>
        </div>
      )}

      <form className="pin-form" onSubmit={(e) => void handleRegister(e)}>
        <strong style={{ fontSize: 14, display: "flex", alignItems: "center", gap: 6 }}>
          <Package size={15} /> Registrar insumo / lote usado neste paciente
        </strong>

        {usableItems.length === 0 ? (
          <small style={{ color: "var(--tinta-3)" }}>
            Nenhum produto com lote válido em estoque. Cadastre os insumos e lotes na aba <strong>Estoque</strong> do menu lateral.
          </small>
        ) : (
          <>
            <div className="est-form-grid">
              <label className="est-field">
                <span>Produto / Insumo *</span>
                <select
                  className="input"
                  value={selectedItemId}
                  onChange={(e) => setSelectedItemId(e.target.value)}
                  required
                >
                  <option value="">Escolha o produto…</option>
                  {usableItems.map((it) => (
                    <option key={it.id} value={it.id}>
                      {it.name} {it.brand ? `(${it.brand})` : ""} — {it.qtyUsable} {it.unit}
                    </option>
                  ))}
                </select>
              </label>

              <label className="est-field">
                <span>Lote &amp; Validade (FEFO) *</span>
                <select
                  className="input"
                  value={selectedBatchId}
                  onChange={(e) => setSelectedBatchId(e.target.value)}
                  disabled={!selectedItem}
                  required
                >
                  {!selectedItem && <option value="">Selecione o produto primeiro</option>}
                  {validBatches.map((b) => (
                    <option key={b.id} value={b.id}>
                      Lote {b.lotNumber} · Disp: {b.qtyAvailable} {selectedItem?.unit}
                      {b.expiresAt ? ` · Val. ${formatDateBr(b.expiresAt)}` : ""}
                    </option>
                  ))}
                </select>
              </label>

              <label className="est-field">
                <span>Quantidade ({selectedItem?.unit || "un"}) *</span>
                <input
                  className="input"
                  type="number"
                  step="any"
                  min="0.01"
                  placeholder={selectedItem?.unit === "U" ? "Ex.: 40" : "Ex.: 1"}
                  value={qty}
                  onChange={(e) => setQty(e.target.value)}
                  required
                />
              </label>

              <label className="est-field">
                <span>Região / Área aplicada</span>
                <input
                  className="input"
                  placeholder="Ex.: Glabela + Frontal + Periorbital"
                  value={area}
                  onChange={(e) => setArea(e.target.value)}
                />
              </label>

              {appointments.length > 0 && (
                <label className="est-field">
                  <span>Vincular ao atendimento</span>
                  <select
                    className="input"
                    value={selectedApptId}
                    onChange={(e) => setSelectedApptId(e.target.value)}
                  >
                    <option value="">Sem atendimento específico</option>
                    {appointments.slice(0, 15).map((a) => (
                      <option key={a.id} value={a.id}>
                        {formatDateBr(a.startsAt)} {a.startsAt.slice(11, 16)} · {a.serviceTitle || "Consulta"}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              <label className="est-field">
                <span>Observação clínica (opcional)</span>
                <input
                  className="input"
                  placeholder="Diluição, plano, intercorrência..."
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </label>
            </div>

            <div>
              <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
                <Plus size={14} /> {busy ? "Registrando…" : "Registrar e baixar do estoque"}
              </button>
            </div>
          </>
        )}
      </form>

      <div>
        <strong style={{ fontSize: 13.5, display: "block", marginBottom: 8 }}>
          Rastreabilidade de lotes aplicados ({history.length})
        </strong>
        {history.length === 0 ? (
          <p className="panel-sub">Nenhum insumo/lote registrado para este paciente ainda.</p>
        ) : (
          <div className="pin-list">
            {history.map((m) => (
              <div className="pin-row" key={m.id}>
                <div className="pin-row-main">
                  <strong>
                    {m.itemName} · {m.qty} {m.itemUnit}
                  </strong>
                  <small>
                    Lote <strong>{m.lotNumber || "—"}</strong>
                    {m.expiresAt ? ` · Validade ${formatDateBr(m.expiresAt)}` : ""}
                    {m.itemBrand ? ` · ${m.itemBrand}` : ""}
                  </small>
                  {(m.applicationArea || m.reason) && (
                    <small style={{ color: "var(--tinta-2)" }}>
                      {[m.applicationArea, m.reason].filter(Boolean).join(" — ")}
                    </small>
                  )}
                  <small>
                    {formatDateBr(m.createdAt)} · {m.createdBy || "Equipe"}
                    {m.appointmentStartsAt ? ` · Atendimento de ${formatDateBr(m.appointmentStartsAt)}` : ""}
                  </small>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  title="Estornar lançamento"
                  disabled={busy}
                  onClick={() => void handleRevert(m.id)}
                >
                  <RotateCcw size={13} /> Estornar
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

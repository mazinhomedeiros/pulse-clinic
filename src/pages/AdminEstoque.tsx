import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowDownCircle,
  ArrowUpCircle,
  CheckCircle2,
  Package,
  Plus,
  RotateCcw,
  Search,
  Trash2,
} from "lucide-react";
import {
  api,
  formatCurrency,
  formatDateBr,
  type AdminContextResponse,
  type EstoqueBatch,
  type EstoqueCatalogResponse,
  type EstoqueItem,
  type EstoqueMovement,
} from "../lib/api";
import "../styles/estoque.css";

function expiryBadge(b: EstoqueBatch): { cls: string; text: string } {
  if (b.expiryStatus === "vencido") return { cls: "err", text: `Vencido (${formatDateBr(b.expiresAt)})` };
  if (b.expiryStatus === "vencendo") return { cls: "warn", text: `Vence em ${b.daysToExpire}d (${formatDateBr(b.expiresAt)})` };
  if (b.expiresAt) return { cls: "ok", text: `Val. ${formatDateBr(b.expiresAt)}` };
  return { cls: "muted", text: "Sem validade" };
}

function kindLabel(kind: EstoqueMovement["kind"]): { cls: string; text: string } {
  if (kind === "in") return { cls: "ok", text: "Entrada" };
  if (kind === "out") return { cls: "muted", text: "Consumo / Saída" };
  if (kind === "discard") return { cls: "err", text: "Descarte" };
  return { cls: "warn", text: "Ajuste" };
}

export const AdminEstoque: React.FC<{ context: AdminContextResponse; canManage?: boolean }> = ({
  context,
  canManage = false,
}) => {
  const clinicId = context.clinic?.id;
  const [catalog, setCatalog] = useState<EstoqueCatalogResponse | null>(null);
  const [movements, setMovements] = useState<EstoqueMovement[]>([]);
  const [tab, setTab] = useState<"produtos" | "historico">("produtos");
  const [query, setQuery] = useState("");
  const [catFilter, setCatFilter] = useState("all");
  const [alertFilter, setAlertFilter] = useState<"all" | "baixo" | "validade">("all");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  // Novo produto
  const [newOpen, setNewOpen] = useState(false);
  const [newItem, setNewItem] = useState({
    name: "",
    category: "Toxina Botulínica",
    unit: "U",
    brand: "",
    anvisaReg: "",
    minQty: "10",
    unitCostReais: "",
    notes: "",
    initialQty: "",
    initialLotNumber: "",
    initialExpiresAt: "",
    initialSupplier: "",
  });

  // Entrada de lote em produto existente
  const [batchModalItem, setBatchModalItem] = useState<EstoqueItem | null>(null);
  const [batchForm, setBatchForm] = useState({
    lotNumber: "",
    qty: "",
    expiresAt: "",
    supplier: "",
    unitCostReais: "",
    reason: "",
  });

  // Saída / descarte avulso
  const [outModalItem, setOutModalItem] = useState<EstoqueItem | null>(null);
  const [outForm, setOutForm] = useState({
    batchId: "",
    kind: "out" as "out" | "discard" | "adjust",
    qty: "",
    reason: "",
  });

  const flash = useCallback((ok: boolean, text: string) => {
    setNotice({ ok, text });
    window.setTimeout(() => setNotice((n) => (n?.text === text ? null : n)), 5000);
  }, []);

  const load = useCallback(async () => {
    try {
      const [cat, mov] = await Promise.all([api.estoque.list(), api.estoque.listMovements({ limit: 150 })]);
      setCatalog(cat);
      setMovements(mov.movements || []);
    } catch (err) {
      flash(false, err instanceof Error ? err.message : "Erro ao carregar estoque.");
    }
  }, [flash]);

  useEffect(() => {
    void load();
  }, [load, clinicId]);

  const filteredItems = useMemo(() => {
    const items = catalog?.items || [];
    const q = query.trim().toLowerCase();
    return items.filter((it) => {
      if (catFilter !== "all" && it.category !== catFilter) return false;
      if (alertFilter === "baixo" && it.stockStatus === "ok") return false;
      if (alertFilter === "validade" && !it.hasExpired && !it.hasExpiringSoon) return false;
      if (!q) return true;
      const hay = `${it.name} ${it.brand} ${it.category} ${it.anvisaReg} ${it.batches.map((b) => b.lotNumber).join(" ")}`.toLowerCase();
      return hay.includes(q);
    });
  }, [catalog, query, catFilter, alertFilter]);

  const handleCreateItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newItem.name.trim().length < 2) return flash(false, "Informe o nome do produto.");
    setBusy(true);
    try {
      const costCents = Math.round((Number(newItem.unitCostReais.replace(",", ".")) || 0) * 100);
      await api.estoque.createItem({
        name: newItem.name.trim(),
        category: newItem.category,
        unit: newItem.unit,
        brand: newItem.brand.trim(),
        anvisaReg: newItem.anvisaReg.trim(),
        minQty: Number(newItem.minQty.replace(",", ".")) || 0,
        unitCostCents: costCents,
        notes: newItem.notes.trim(),
        initialQty: Number(newItem.initialQty.replace(",", ".")) || 0,
        initialLotNumber: newItem.initialLotNumber.trim(),
        initialExpiresAt: newItem.initialExpiresAt,
        initialSupplier: newItem.initialSupplier.trim(),
      });
      setNewOpen(false);
      setNewItem({
        name: "",
        category: "Toxina Botulínica",
        unit: "U",
        brand: "",
        anvisaReg: "",
        minQty: "10",
        unitCostReais: "",
        notes: "",
        initialQty: "",
        initialLotNumber: "",
        initialExpiresAt: "",
        initialSupplier: "",
      });
      flash(true, "Produto cadastrado no estoque.");
      await load();
    } catch (err) {
      flash(false, err instanceof Error ? err.message : "Não foi possível cadastrar.");
    } finally {
      setBusy(false);
    }
  };

  const handleAddBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!batchModalItem) return;
    const qty = Number(batchForm.qty.replace(",", "."));
    if (!batchForm.lotNumber.trim() || !Number.isFinite(qty) || qty <= 0) {
      return flash(false, "Informe o número do lote e a quantidade.");
    }
    setBusy(true);
    try {
      const costCents = batchForm.unitCostReais.trim()
        ? Math.round((Number(batchForm.unitCostReais.replace(",", ".")) || 0) * 100)
        : undefined;
      await api.estoque.addBatch(batchModalItem.id, {
        lotNumber: batchForm.lotNumber.trim(),
        qty,
        expiresAt: batchForm.expiresAt,
        supplier: batchForm.supplier.trim(),
        unitCostCents: costCents,
        reason: batchForm.reason.trim() || "Entrada de lote",
      });
      setBatchModalItem(null);
      setBatchForm({ lotNumber: "", qty: "", expiresAt: "", supplier: "", unitCostReais: "", reason: "" });
      flash(true, "Entrada de lote registrada.");
      await load();
    } catch (err) {
      flash(false, err instanceof Error ? err.message : "Erro ao registrar entrada.");
    } finally {
      setBusy(false);
    }
  };

  const handleMovement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!outModalItem) return;
    const qty = Number(outForm.qty.replace(",", "."));
    if (!Number.isFinite(qty) || qty === 0) return flash(false, "Informe a quantidade.");
    setBusy(true);
    try {
      await api.estoque.addMovement({
        itemId: outModalItem.id,
        batchId: outForm.batchId || null,
        kind: outForm.kind,
        qty,
        reason: outForm.reason.trim(),
      });
      setOutModalItem(null);
      setOutForm({ batchId: "", kind: "out", qty: "", reason: "" });
      flash(true, "Movimentação registrada.");
      await load();
    } catch (err) {
      flash(false, err instanceof Error ? err.message : "Erro ao registrar saída.");
    } finally {
      setBusy(false);
    }
  };

  const handleRevert = async (movId: string) => {
    if (!window.confirm("Estornar esta movimentação e ajustar o saldo do lote?")) return;
    setBusy(true);
    try {
      await api.estoque.revertMovement(movId);
      flash(true, "Movimentação estornada e saldo recalculado.");
      await load();
    } catch (err) {
      flash(false, err instanceof Error ? err.message : "Não foi possível estornar.");
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteItem = async (item: EstoqueItem) => {
    if (!window.confirm(`Remover "${item.name}" do estoque ativo? (Itens com histórico são apenas arquivados.)`)) return;
    setBusy(true);
    try {
      await api.estoque.deleteItem(item.id);
      flash(true, "Produto removido do estoque ativo.");
      await load();
    } catch (err) {
      flash(false, err instanceof Error ? err.message : "Erro ao remover produto.");
    } finally {
      setBusy(false);
    }
  };

  const sum = catalog?.summary;

  return (
    <div className="est-wrap">
      <div className="est-head">
        <div>
          <p className="page-eyebrow">Controle de insumos e rastreabilidade</p>
          <h1 className="page-title">Estoque &amp; Lotes</h1>
          <p className="panel-sub">
            Gerencie toxinas, preenchedores, bioestimuladores e insumos com controle por lote/validade (FEFO) e vínculo direto no prontuário do paciente.
          </p>
        </div>
        <button type="button" className="btn btn-primary" onClick={() => setNewOpen((v) => !v)}>
          <Plus size={16} /> Novo produto
        </button>
      </div>

      {notice && (
        <div className={`est-notice ${notice.ok ? "ok" : "err"}`} role="status">
          {notice.ok ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}
          <span>{notice.text}</span>
        </div>
      )}

      {sum && (
        <div className="est-kpis">
          <div className="est-kpi">
            <span className="est-kpi-label">Produtos ativos</span>
            <strong className="est-kpi-val">{sum.totalItems}</strong>
            <small>Valor estimado: {formatCurrency(sum.totalValueCents)}</small>
          </div>
          <div className={`est-kpi${sum.lowStockCount + sum.outOfStockCount > 0 ? " is-warn" : " is-ok"}`}>
            <span className="est-kpi-label">Estoque baixo / zerado</span>
            <strong className="est-kpi-val">{sum.lowStockCount + sum.outOfStockCount}</strong>
            <small>{sum.outOfStockCount} zerado(s) · {sum.lowStockCount} no mínimo</small>
          </div>
          <div className={`est-kpi${sum.expiringSoonCount > 0 ? " is-warn" : " is-ok"}`}>
            <span className="est-kpi-label">Lotes vencendo (60 dias)</span>
            <strong className="est-kpi-val">{sum.expiringSoonCount}</strong>
            <small>Priorizados automaticamente (FEFO)</small>
          </div>
          <div className={`est-kpi${sum.expiredCount > 0 ? " is-err" : " is-ok"}`}>
            <span className="est-kpi-label">Lotes vencidos com saldo</span>
            <strong className="est-kpi-val">{sum.expiredCount}</strong>
            <small>Bloqueados para aplicação clínica</small>
          </div>
        </div>
      )}

      {newOpen && (
        <form className="est-panel-form" onSubmit={(e) => void handleCreateItem(e)}>
          <h3 style={{ margin: 0 }}>Cadastrar produto / insumo</h3>
          <div className="est-form-grid">
            <label className="est-field">
              <span>Nome do produto *</span>
              <input
                className="input"
                placeholder="Ex.: Toxina Botulínica Botox 100U"
                value={newItem.name}
                onChange={(e) => setNewItem({ ...newItem, name: e.target.value })}
                required
              />
            </label>
            <label className="est-field">
              <span>Categoria</span>
              <select
                className="input"
                value={newItem.category}
                onChange={(e) => setNewItem({ ...newItem, category: e.target.value })}
              >
                {(catalog?.categories || ["Toxina Botulínica", "Preenchedor", "Bioestimulador", "Outro"]).map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </label>
            <label className="est-field">
              <span>Marca / Fabricante</span>
              <input
                className="input"
                placeholder="Ex.: Allergan, Galderma, Merz..."
                value={newItem.brand}
                onChange={(e) => setNewItem({ ...newItem, brand: e.target.value })}
              />
            </label>
            <label className="est-field">
              <span>Unidade de controle</span>
              <select
                className="input"
                value={newItem.unit}
                onChange={(e) => setNewItem({ ...newItem, unit: e.target.value })}
              >
                {(catalog?.units || ["U", "un", "ml", "seringa", "frasco"]).map((u) => (
                  <option key={u} value={u}>{u}</option>
                ))}
              </select>
            </label>
            <label className="est-field">
              <span>Estoque mínimo (alerta)</span>
              <input
                className="input"
                type="number"
                step="any"
                min="0"
                value={newItem.minQty}
                onChange={(e) => setNewItem({ ...newItem, minQty: e.target.value })}
              />
            </label>
            <label className="est-field">
              <span>Registro ANVISA (opcional)</span>
              <input
                className="input"
                placeholder="Ex.: 101470045"
                value={newItem.anvisaReg}
                onChange={(e) => setNewItem({ ...newItem, anvisaReg: e.target.value })}
              />
            </label>
            <label className="est-field">
              <span>Custo unitário (R$, opcional)</span>
              <input
                className="input"
                placeholder="Ex.: 18,50"
                value={newItem.unitCostReais}
                onChange={(e) => setNewItem({ ...newItem, unitCostReais: e.target.value })}
              />
            </label>
            <label className="est-field">
              <span>Observações</span>
              <input
                className="input"
                placeholder="Armazenamento, diluição padrão..."
                value={newItem.notes}
                onChange={(e) => setNewItem({ ...newItem, notes: e.target.value })}
              />
            </label>
          </div>

          <strong style={{ fontSize: 13, color: "var(--tinta-2)", marginTop: 4 }}>
            Lote inicial (opcional — pode lançar depois)
          </strong>
          <div className="est-form-grid">
            <label className="est-field">
              <span>Quantidade inicial ({newItem.unit})</span>
              <input
                className="input"
                type="number"
                step="any"
                min="0"
                placeholder="Ex.: 100"
                value={newItem.initialQty}
                onChange={(e) => setNewItem({ ...newItem, initialQty: e.target.value })}
              />
            </label>
            <label className="est-field">
              <span>Número do lote</span>
              <input
                className="input"
                placeholder="Ex.: C88412A"
                value={newItem.initialLotNumber}
                onChange={(e) => setNewItem({ ...newItem, initialLotNumber: e.target.value })}
              />
            </label>
            <label className="est-field">
              <span>Validade</span>
              <input
                className="input"
                type="date"
                value={newItem.initialExpiresAt}
                onChange={(e) => setNewItem({ ...newItem, initialExpiresAt: e.target.value })}
              />
            </label>
            <label className="est-field">
              <span>Fornecedor</span>
              <input
                className="input"
                placeholder="Distribuidora..."
                value={newItem.initialSupplier}
                onChange={(e) => setNewItem({ ...newItem, initialSupplier: e.target.value })}
              />
            </label>
          </div>

          <div style={{ display: "flex", gap: 8 }}>
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
              {busy ? "Salvando…" : "Salvar produto"}
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setNewOpen(false)}>
              Cancelar
            </button>
          </div>
        </form>
      )}

      {batchModalItem && (
        <form className="est-panel-form" onSubmit={(e) => void handleAddBatch(e)}>
          <h3 style={{ margin: 0 }}>
            <ArrowDownCircle size={16} style={{ verticalAlign: "middle", marginRight: 6 }} />
            Entrada de lote — {batchModalItem.name}
          </h3>
          <div className="est-form-grid">
            <label className="est-field">
              <span>Número do lote *</span>
              <input
                className="input"
                placeholder="Ex.: L2026-09B"
                value={batchForm.lotNumber}
                onChange={(e) => setBatchForm({ ...batchForm, lotNumber: e.target.value })}
                required
              />
            </label>
            <label className="est-field">
              <span>Quantidade ({batchModalItem.unit}) *</span>
              <input
                className="input"
                type="number"
                step="any"
                min="0.01"
                value={batchForm.qty}
                onChange={(e) => setBatchForm({ ...batchForm, qty: e.target.value })}
                required
              />
            </label>
            <label className="est-field">
              <span>Data de validade</span>
              <input
                className="input"
                type="date"
                value={batchForm.expiresAt}
                onChange={(e) => setBatchForm({ ...batchForm, expiresAt: e.target.value })}
              />
            </label>
            <label className="est-field">
              <span>Fornecedor</span>
              <input
                className="input"
                placeholder="Nome do fornecedor / NF"
                value={batchForm.supplier}
                onChange={(e) => setBatchForm({ ...batchForm, supplier: e.target.value })}
              />
            </label>
            <label className="est-field">
              <span>Custo unitário (R$, opcional)</span>
              <input
                className="input"
                placeholder="Deixe vazio para usar o padrão"
                value={batchForm.unitCostReais}
                onChange={(e) => setBatchForm({ ...batchForm, unitCostReais: e.target.value })}
              />
            </label>
            <label className="est-field">
              <span>Observação / NF</span>
              <input
                className="input"
                placeholder="Ex.: NF 4521"
                value={batchForm.reason}
                onChange={(e) => setBatchForm({ ...batchForm, reason: e.target.value })}
              />
            </label>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
              Confirmar entrada
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setBatchModalItem(null)}>
              Cancelar
            </button>
          </div>
        </form>
      )}

      {outModalItem && (
        <form className="est-panel-form" onSubmit={(e) => void handleMovement(e)}>
          <h3 style={{ margin: 0 }}>
            <ArrowUpCircle size={16} style={{ verticalAlign: "middle", marginRight: 6 }} />
            Baixa / Descarte — {outModalItem.name}
          </h3>
          <div className="est-form-grid">
            <label className="est-field">
              <span>Tipo</span>
              <select
                className="input"
                value={outForm.kind}
                onChange={(e) => setOutForm({ ...outForm, kind: e.target.value as "out" | "discard" | "adjust" })}
              >
                <option value="out">Saída / consumo interno</option>
                <option value="discard">Descarte (vencido / avaria)</option>
                <option value="adjust">Ajuste de inventário (+ ou -)</option>
              </select>
            </label>
            <label className="est-field">
              <span>Lote</span>
              <select
                className="input"
                value={outForm.batchId}
                onChange={(e) => setOutForm({ ...outForm, batchId: e.target.value })}
              >
                <option value="">Automático (FEFO — vence primeiro)</option>
                {outModalItem.activeBatches.map((b) => (
                  <option key={b.id} value={b.id}>
                    Lote {b.lotNumber} · Saldo: {b.qtyAvailable} {outModalItem.unit}
                    {b.expiresAt ? ` · Val. ${formatDateBr(b.expiresAt)}` : ""}
                    {b.expiryStatus === "vencido" ? " [VENCIDO]" : ""}
                  </option>
                ))}
              </select>
            </label>
            <label className="est-field">
              <span>Quantidade ({outModalItem.unit}) *</span>
              <input
                className="input"
                type="number"
                step="any"
                value={outForm.qty}
                onChange={(e) => setOutForm({ ...outForm, qty: e.target.value })}
                required
              />
            </label>
            <label className="est-field">
              <span>Motivo / observação</span>
              <input
                className="input"
                placeholder="Ex.: Uso em procedimento, lote vencido..."
                value={outForm.reason}
                onChange={(e) => setOutForm({ ...outForm, reason: e.target.value })}
              />
            </label>
          </div>
          <small style={{ color: "var(--tinta-3)" }}>
            Dica: para vincular o lote diretamente ao prontuário de um paciente, abra a ficha do paciente e use a aba <strong>Insumos / Lotes</strong>.
          </small>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
              Confirmar baixa
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setOutModalItem(null)}>
              Cancelar
            </button>
          </div>
        </form>
      )}

      <div className="est-toolbar">
        <div className="est-tabs" role="tablist">
          <button
            type="button"
            className={`est-tab${tab === "produtos" ? " is-active" : ""}`}
            onClick={() => setTab("produtos")}
          >
            Produtos &amp; Lotes ({catalog?.items.length || 0})
          </button>
          <button
            type="button"
            className={`est-tab${tab === "historico" ? " is-active" : ""}`}
            onClick={() => setTab("historico")}
          >
            Histórico &amp; Rastreabilidade ({movements.length})
          </button>
        </div>

        {tab === "produtos" && (
          <div className="est-filters">
            <div style={{ position: "relative", minWidth: 220, flex: 1, maxWidth: 320 }}>
              <Search size={14} style={{ position: "absolute", left: 12, top: 12, color: "var(--tinta-3)" }} />
              <input
                className="input"
                style={{ paddingLeft: 34 }}
                placeholder="Buscar produto, marca ou lote…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <select className="input" style={{ width: "auto" }} value={catFilter} onChange={(e) => setCatFilter(e.target.value)}>
              <option value="all">Todas categorias</option>
              {(catalog?.categories || []).map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
            <select
              className="input"
              style={{ width: "auto" }}
              value={alertFilter}
              onChange={(e) => setAlertFilter(e.target.value as "all" | "baixo" | "validade")}
            >
              <option value="all">Todos os status</option>
              <option value="baixo">Só estoque baixo / zerado</option>
              <option value="validade">Só vencendo / vencidos</option>
            </select>
          </div>
        )}
      </div>

      {tab === "produtos" ? (
        <div className="est-list">
          {filteredItems.length === 0 ? (
            <div className="panel" style={{ padding: 28, textAlign: "center" }}>
              <Package size={28} style={{ margin: "0 auto 8px", opacity: 0.5 }} />
              <p className="panel-title">Nenhum produto cadastrado ainda</p>
              <p className="panel-sub">
                Clique em <strong>Novo produto</strong> para cadastrar Toxina Botulínica, Ácido Hialurônico, Bioestimuladores ou insumos cirúrgicos com lote e validade.
              </p>
            </div>
          ) : (
            filteredItems.map((it) => (
              <article className="est-card" key={it.id}>
                <div className="est-card-top">
                  <div>
                    <div className="est-card-title">
                      <h3>{it.name}</h3>
                      <span className="est-badge muted">{it.category}</span>
                      {it.stockStatus === "zerado" && <span className="est-badge err">Zerado</span>}
                      {it.stockStatus === "baixo" && <span className="est-badge warn">Estoque baixo</span>}
                      {it.stockStatus === "ok" && <span className="est-badge ok">{it.qtyUsable} {it.unit} válidos</span>}
                      {it.hasExpired && <span className="est-badge err">Lote vencido</span>}
                      {!it.hasExpired && it.hasExpiringSoon && <span className="est-badge warn">Vence em breve</span>}
                    </div>
                    <div className="est-meta">
                      {[
                        it.brand ? `Marca: ${it.brand}` : "",
                        it.anvisaReg ? `ANVISA: ${it.anvisaReg}` : "",
                        `Mínimo: ${it.minQty} ${it.unit}`,
                        it.unitCostCents > 0 ? `Custo: ${formatCurrency(it.unitCostCents)}/${it.unit}` : "",
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </div>
                  </div>
                  <div className="est-card-actions">
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => {
                        setBatchModalItem(it);
                        setOutModalItem(null);
                      }}
                    >
                      <ArrowDownCircle size={14} /> Entrada de lote
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={it.activeBatches.length === 0}
                      onClick={() => {
                        setOutModalItem(it);
                        setBatchModalItem(null);
                        setOutForm({ batchId: it.activeBatches[0]?.id || "", kind: "out", qty: "", reason: "" });
                      }}
                    >
                      <ArrowUpCircle size={14} /> Baixa / Descarte
                    </button>
                    {canManage && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        title="Remover produto"
                        onClick={() => void handleDeleteItem(it)}
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                </div>

                {it.activeBatches.length > 0 ? (
                  <div style={{ overflowX: "auto" }}>
                    <table className="est-batches">
                      <thead>
                        <tr>
                          <th>Lote</th>
                          <th>Validade</th>
                          <th>Saldo</th>
                          <th>Fornecedor</th>
                          <th>Recebido em</th>
                        </tr>
                      </thead>
                      <tbody>
                        {it.activeBatches.map((b) => {
                          const badge = expiryBadge(b);
                          return (
                            <tr key={b.id}>
                              <td><strong>{b.lotNumber}</strong></td>
                              <td><span className={`est-badge ${badge.cls}`}>{badge.text}</span></td>
                              <td><strong>{b.qtyAvailable}</strong> / {b.qtyInitial} {it.unit}</td>
                              <td>{b.supplier || "—"}</td>
                              <td>{formatDateBr(b.receivedAt)}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <small style={{ color: "var(--tinta-3)" }}>Sem lotes com saldo disponível. Clique em “Entrada de lote”.</small>
                )}
              </article>
            ))
          )}
        </div>
      ) : (
        <div className="panel" style={{ overflowX: "auto" }}>
          {movements.length === 0 ? (
            <p className="panel-sub" style={{ padding: 16 }}>Nenhuma movimentação registrada ainda.</p>
          ) : (
            <table className="est-batches">
              <thead>
                <tr>
                  <th>Data</th>
                  <th>Tipo</th>
                  <th>Produto</th>
                  <th>Lote / Validade</th>
                  <th>Qtd</th>
                  <th>Paciente / Área</th>
                  <th>Responsável</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {movements.map((m) => {
                  const kl = kindLabel(m.kind);
                  return (
                    <tr key={m.id}>
                      <td>{formatDateBr(m.createdAt)}</td>
                      <td><span className={`est-badge ${kl.cls}`}>{kl.text}</span></td>
                      <td>
                        <strong>{m.itemName}</strong>
                        {m.itemBrand ? <div style={{ fontSize: 11.5, color: "var(--tinta-3)" }}>{m.itemBrand}</div> : null}
                      </td>
                      <td>
                        <strong>{m.lotNumber || "—"}</strong>
                        {m.expiresAt ? <div style={{ fontSize: 11.5, color: "var(--tinta-3)" }}>Val. {formatDateBr(m.expiresAt)}</div> : null}
                      </td>
                      <td><strong>{m.qty} {m.itemUnit}</strong></td>
                      <td>
                        {m.patientName ? <strong>{m.patientName}</strong> : <span style={{ color: "var(--tinta-3)" }}>—</span>}
                        {m.applicationArea ? <div style={{ fontSize: 11.5, color: "var(--tinta-2)" }}>{m.applicationArea}</div> : null}
                        {m.reason ? <div style={{ fontSize: 11.5, color: "var(--tinta-3)" }}>{m.reason}</div> : null}
                      </td>
                      <td>{m.createdBy || "—"}</td>
                      <td>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          title="Estornar movimentação"
                          disabled={busy}
                          onClick={() => void handleRevert(m.id)}
                        >
                          <RotateCcw size={13} />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
};

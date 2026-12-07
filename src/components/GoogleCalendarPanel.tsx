import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CalendarSync,
  CheckCircle2,
  Copy,
  RefreshCw,
  Save,
  Trash2,
} from "lucide-react";
import { api, type GoogleCalendarConfig } from "../lib/api";
import "../styles/estoque.css";

export const GoogleCalendarPanel: React.FC = () => {
  const [cfg, setCfg] = useState<GoogleCalendarConfig | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [mode, setMode] = useState<"service_account" | "ical">("service_account");
  const [calendarId, setCalendarId] = useState("");
  const [saJson, setSaJson] = useState("");
  const [icalUrl, setIcalUrl] = useState("");
  const [blockBusy, setBlockBusy] = useState(true);
  const [pushAppts, setPushAppts] = useState(true);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await api.googleCalendar.get();
      setCfg(data);
      setEnabled(data.enabled);
      setMode(data.mode);
      setCalendarId(data.calendarId || "");
      setBlockBusy(data.blockExternalBusy);
      setPushAppts(data.pushAppointments);
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : "Erro ao carregar Google Agenda." });
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    try {
      const saved = await api.googleCalendar.save({
        enabled,
        mode,
        calendarId: calendarId.trim(),
        serviceAccountJson: saJson.trim() || undefined,
        icalImportUrl: icalUrl.trim() || undefined,
        blockExternalBusy: blockBusy,
        pushAppointments: pushAppts,
      });
      setCfg(saved);
      setSaJson("");
      setIcalUrl("");
      setFeedback({ ok: true, text: "Configuração do Google Agenda salva (credenciais cifradas com AES-256-GCM)." });
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : "Erro ao salvar." });
    } finally {
      setBusy(false);
    }
  };

  const handleTest = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const r = await api.googleCalendar.test();
      setFeedback({
        ok: true,
        text: `Conexão OK com "${r.calendarSummary}"! ${r.busyCountNext7Days} compromisso(s) ocupado(s) nos próximos 7 dias.`,
      });
      await load();
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : "Falha no teste." });
    } finally {
      setBusy(false);
    }
  };

  const handleSync = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const r = await api.googleCalendar.syncNow();
      setFeedback({
        ok: true,
        text: `Sincronizado! ${r.pushed} agendamento(s) enviado(s) ao Google · ${r.externalBusy} bloqueio(s) lido(s) do Google.`,
      });
      await load();
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : "Erro ao sincronizar." });
    } finally {
      setBusy(false);
    }
  };

  const copyText = async (val: string, label: string) => {
    try {
      await navigator.clipboard.writeText(val);
      setFeedback({ ok: true, text: `${label} copiado.` });
    } catch {
      setFeedback({ ok: false, text: "Não foi possível copiar automaticamente." });
    }
  };

  return (
    <div className="gcal-wrap">
      {feedback && (
        <div className={`est-notice ${feedback.ok ? "ok" : "err"}`} role="status">
          {feedback.ok ? <CheckCircle2 size={15} /> : <AlertTriangle size={15} />}
          <span>{feedback.text}</span>
        </div>
      )}

      {cfg?.lastError && (
        <div className="est-notice err">
          <AlertTriangle size={15} />
          <span>Último erro de sincronização: {cfg.lastError}</span>
        </div>
      )}

      <form className="gcal-wrap" onSubmit={(e) => void handleSave(e)}>
        <div className="gcal-toggles">
          <label className="gcal-toggle">
            <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
            <strong>Ativar integração com Google Agenda</strong>
          </label>
          <label className="gcal-toggle">
            <input type="checkbox" checked={blockBusy} onChange={(e) => setBlockBusy(e.target.checked)} />
            <span>Bloquear automaticamente no site (/agendar) os horários ocupados na Google Agenda</span>
          </label>
          {mode === "service_account" && (
            <label className="gcal-toggle">
              <input type="checkbox" checked={pushAppts} onChange={(e) => setPushAppts(e.target.checked)} />
              <span>Criar, atualizar e cancelar eventos em tempo real na Google Agenda ao agendar no Pulso</span>
            </label>
          )}
        </div>

        <label className="est-field">
          <span>Modo de integração</span>
          <select
            className="input"
            value={mode}
            onChange={(e) => setMode(e.target.value as "service_account" | "ical")}
          >
            <option value="service_account">Google Calendar API — Service Account (bidirecional em tempo real · recomendado)</option>
            <option value="ical">Feed iCal (.ics) — somente leitura dos bloqueios do Google (sem Google Cloud)</option>
          </select>
        </label>

        {mode === "service_account" ? (
          <>
            <div className="est-panel-form">
              <strong style={{ fontSize: 13 }}>Como conectar em 4 passos (1 única vez):</strong>
              <ol className="gcal-steps">
                <li>No Google Cloud Console, ative a <strong>Google Calendar API</strong> e crie uma <strong>Service Account</strong> (Conta de serviço) com uma chave <strong>JSON</strong>.</li>
                <li>Cole o conteúdo da chave JSON abaixo e salve — o Pulso exibe o e-mail da Service Account logo em seguida.</li>
                <li>Abra o <strong>Google Agenda</strong> da Dra. Fernanda → Configurações da agenda → <strong>Compartilhar com pessoas específicas</strong> → adicione o e-mail da Service Account com permissão <em>“Fazer alterações nos eventos”</em>.</li>
                <li>Informe abaixo o <strong>ID da agenda</strong> (normalmente o próprio e-mail do Google dela) e clique em <strong>Testar conexão</strong>.</li>
              </ol>
            </div>

            <label className="est-field">
              <span>ID da agenda no Google Calendar</span>
              <input
                className="input"
                placeholder="Ex.: drafernandamota@gmail.com"
                value={calendarId}
                onChange={(e) => setCalendarId(e.target.value)}
              />
            </label>

            {cfg?.hasServiceAccount && cfg.serviceAccountEmail && (
              <div className="gcal-feed-box">
                <span style={{ fontSize: 12.5, color: "var(--tinta-2)" }}>Service Account salva:</span>
                <code>{cfg.serviceAccountEmail}</code>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => void copyText(cfg.serviceAccountEmail, "E-mail da Service Account")}
                >
                  <Copy size={13} /> Copiar e-mail
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={async () => {
                    if (!window.confirm("Remover a credencial Service Account salva?")) return;
                    const next = await api.googleCalendar.save({ clearServiceAccount: true });
                    setCfg(next);
                    setFeedback({ ok: true, text: "Credencial removida." });
                  }}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            )}

            <label className="est-field">
              <span>{cfg?.hasServiceAccount ? "Substituir chave JSON da Service Account (opcional)" : "Chave JSON da Service Account *"}</span>
              <textarea
                className="textarea"
                rows={4}
                placeholder='Cole aqui o conteúdo do arquivo .json baixado do Google Cloud ({"type":"service_account",...})'
                value={saJson}
                onChange={(e) => setSaJson(e.target.value)}
              />
              <small>A chave privada é cifrada no banco (AES-256-GCM) e nunca volta para a tela.</small>
            </label>
          </>
        ) : (
          <label className="est-field">
            <span>
              {cfg?.hasIcalImportUrl
                ? "Substituir endereço secreto iCal do Google Agenda (já configurado)"
                : "Endereço secreto no formato iCal (Google Agenda → Configurações → Integrar agenda)"}
            </span>
            <input
              className="input"
              type="url"
              placeholder="https://calendar.google.com/calendar/ical/.../basic.ics"
              value={icalUrl}
              onChange={(e) => setIcalUrl(e.target.value)}
            />
            <small>No modo iCal, o Pulso bloqueia horários ocupados do Google no site, mas não cria eventos automaticamente no Google.</small>
          </label>
        )}

        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
            <Save size={14} /> {busy ? "Salvando…" : "Salvar configuração"}
          </button>
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void handleTest()}>
            <CalendarSync size={14} /> Testar conexão
          </button>
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy || !cfg?.enabled} onClick={() => void handleSync()}>
            <RefreshCw size={14} /> Sincronizar agora
          </button>
        </div>
      </form>

      {cfg?.icalFeedUrl && (
        <div className="est-field" style={{ marginTop: 4 }}>
          <span>Link de assinatura iCal do Pulso (para visualizar a agenda do Pulso no iPhone ou Google Agenda)</span>
          <div className="gcal-feed-box">
            <code>{cfg.icalFeedUrl}</code>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => void copyText(cfg.icalFeedUrl, "Link iCal")}
            >
              <Copy size={13} /> Copiar
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={busy}
              onClick={async () => {
                if (!window.confirm("Gerar nova chave secreta? O link anterior deixará de funcionar.")) return;
                setBusy(true);
                try {
                  const next = await api.googleCalendar.rotateFeedToken();
                  setCfg(next);
                  setFeedback({ ok: true, text: "Novo link iCal gerado." });
                } finally {
                  setBusy(false);
                }
              }}
            >
              <RefreshCw size={13} /> Girar chave
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

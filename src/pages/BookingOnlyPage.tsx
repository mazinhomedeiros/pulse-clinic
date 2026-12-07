import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowLeft, CalendarCheck, ExternalLink, MessageCircle } from "lucide-react";
import { api, type PublicClinicPayload } from "../lib/api";
import { BookingDrawer } from "../components/BookingDrawer";

function norm(s: string): string {
  return String(s || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export interface BookingOnlyPageProps {
  slug: string | null;
}

/**
 * Página enxuta de agendamento direto (/agendar ou /agendar?servico=blefaroplastia).
 * Pensada para ser vinculada a partir do site oficial da clínica (ex.: www.drafernandamota.com)
 * sem duplicar o site institucional.
 */
export const BookingOnlyPage: React.FC<BookingOnlyPageProps> = ({ slug }) => {
  const [data, setData] = useState<PublicClinicPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [drawerOpen, setDrawerOpen] = useState(true);

  const load = useCallback(() => {
    setLoading(true);
    setError("");
    api.pub
      .getClinic(slug)
      .then((res) => setData(res))
      .catch((err) => setError(err instanceof Error ? err.message : "Não foi possível carregar a agenda."))
      .finally(() => setLoading(false));
  }, [slug]);

  useEffect(() => {
    load();
  }, [load]);

  const queryParams = useMemo(() => {
    if (typeof window === "undefined") return { servico: "", profissional: "" };
    const q = new URLSearchParams(window.location.search);
    return {
      servico: String(q.get("servico") || q.get("service") || "").trim(),
      profissional: String(q.get("profissional") || q.get("professional") || "").trim(),
    };
  }, []);

  const initialServiceId = useMemo(() => {
    if (!data || !queryParams.servico) return null;
    const raw = queryParams.servico;
    const exact = data.services.find((s) => s.id === raw);
    if (exact) return exact.id;
    const needle = norm(raw);
    if (!needle) return null;
    const byName = data.services.find((s) => norm(s.name).includes(needle) || norm(s.category || "").includes(needle));
    return byName ? byName.id : null;
  }, [data, queryParams.servico]);

  const initialProfessionalId = useMemo(() => {
    if (!data || !queryParams.profissional) return null;
    const raw = queryParams.profissional;
    const exact = data.professionals.find((p) => p.id === raw);
    if (exact) return exact.id;
    const needle = norm(raw);
    const byName = data.professionals.find((p) => norm(p.name).includes(needle));
    return byName ? byName.id : null;
  }, [data, queryParams.profissional]);

  useEffect(() => {
    if (!data) return;
    document.title = `Agendamento · ${data.clinic.name}`;
  }, [data]);

  const siteUrl = data?.clinic?.externalSiteUrl || "https://www.drafernandamota.com";
  const palette = data?.clinic?.palette || "marfim";
  const whatsappDigits = String(data?.clinic?.whatsapp || data?.clinic?.phone || "").replace(/\D/g, "");
  const whatsappHref = whatsappDigits
    ? `https://wa.me/${whatsappDigits.startsWith("55") ? whatsappDigits : `55${whatsappDigits}`}`
    : "";

  if (loading) {
    return (
      <div className="cl portal-page" data-palette={palette}>
        <div className="portal-container" style={{ maxWidth: 560, margin: "80px auto", textAlign: "center" }}>
          <div className="panel">
            <p className="page-eyebrow">Agendamento online</p>
            <h1 className="page-title">Carregando horários disponíveis…</h1>
          </div>
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="cl portal-page" data-palette={palette}>
        <div className="portal-container" style={{ maxWidth: 560, margin: "80px auto", textAlign: "center" }}>
          <div className="panel">
            <p className="page-eyebrow">Agendamento indisponível</p>
            <h1 className="page-title">Não foi possível abrir a agenda agora.</h1>
            <p className="panel-sub">{error}</p>
            <a className="cl-cta" href={siteUrl} style={{ marginTop: 12 }}>
              <ArrowLeft size={16} /> Voltar ao site
            </a>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className="cl"
      data-palette={palette}
      style={{
        minHeight: "100dvh",
        display: "grid",
        placeItems: "center",
        padding: "32px 16px",
      }}
    >
      <div
        className="panel"
        style={{
          width: "min(560px, 100%)",
          textAlign: "center",
          padding: "36px 28px",
          gap: 18,
          alignItems: "center",
          background: "var(--cl-flutua-bg, #fff)",
          border: "1px solid var(--cl-borda)",
          borderRadius: 24,
        }}
      >
        {data.clinic.logoUrl && (
          <img
            src={data.clinic.logoUrl}
            alt={data.clinic.name}
            style={{ width: 56, height: 56, objectFit: "contain", borderRadius: 12 }}
          />
        )}
        <div>
          <p className="page-eyebrow" style={{ marginBottom: 6 }}>
            Agendamento online
          </p>
          <h1 style={{ fontSize: "clamp(26px, 4vw, 34px)", margin: 0 }}>{data.clinic.name}</h1>
          <p style={{ marginTop: 8, color: "var(--cl-tinta-2)", fontSize: 15 }}>
            {data.clinic.specialty}
          </p>
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", gap: 12, justifyContent: "center", marginTop: 6 }}>
          <button type="button" className="cl-cta" onClick={() => setDrawerOpen(true)}>
            <CalendarCheck size={18} />
            <span>Escolher horário</span>
          </button>
          {whatsappHref && (
            <a className="cl-sec" href={whatsappHref} target="_blank" rel="noopener noreferrer">
              <MessageCircle size={17} />
              <span>Falar no WhatsApp</span>
            </a>
          )}
        </div>

        <a
          href={siteUrl}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            marginTop: 8,
            fontSize: 13.5,
            color: "var(--cl-tinta-2)",
            textDecoration: "none",
          }}
        >
          <ExternalLink size={14} />
          <span>Voltar para {siteUrl.replace(/^https?:\/\//, "")}</span>
        </a>
      </div>

      <BookingDrawer
        open={drawerOpen}
        clinic={data.clinic}
        services={data.services}
        professionals={data.professionals}
        initialServiceId={initialServiceId}
        initialProfessionalId={initialProfessionalId}
        onClose={() => setDrawerOpen(false)}
        onBooked={() => {
          api.pub
            .getClinic(slug)
            .then((fresh) => setData(fresh))
            .catch(() => {});
        }}
      />
    </div>
  );
};

import { isDemoEnabled } from "./security.mjs";

const FERNANDA_HOURS = {
  0: { enabled: false, start: "08:00", end: "12:00", lunchStart: "", lunchEnd: "" },
  1: { enabled: true, start: "08:00", end: "18:00", lunchStart: "12:00", lunchEnd: "14:00" },
  2: { enabled: true, start: "08:00", end: "18:00", lunchStart: "12:00", lunchEnd: "14:00" },
  3: { enabled: true, start: "08:00", end: "18:00", lunchStart: "12:00", lunchEnd: "14:00" },
  4: { enabled: true, start: "08:00", end: "18:00", lunchStart: "12:00", lunchEnd: "14:00" },
  5: { enabled: true, start: "08:00", end: "18:00", lunchStart: "12:00", lunchEnd: "14:00" },
  6: { enabled: false, start: "08:00", end: "12:00", lunchStart: "", lunchEnd: "" },
};

/**
 * Provisiona de forma idempotente a clínica da Dra. Fernanda Mota
 * (dados e identidade visual de https://www.drafernandamota.com)
 * quando PULSO_CLINIC_PRESET=fernanda estiver ativo.
 *
 * Nunca sobrescreve alterações posteriores feitas no Estúdio do Site.
 */
export function ensureFernandaClinicPreset(db) {
  if (String(process.env.PULSO_CLINIC_PRESET || "").trim().toLowerCase() !== "fernanda") {
    return { applied: false };
  }

  const nowIso = new Date().toISOString();

  // Em produção (sem demo), remove as clínicas fictícias do seed inicial
  // para que o site público exiba exclusivamente a Dra. Fernanda Mota.
  if (!isDemoEnabled()) {
    for (const sampleId of ["cli_helena", "cli_odontoprime"]) {
      const exists = db.prepare("SELECT id FROM clinics WHERE id = ?").get(sampleId);
      if (exists) {
        db.prepare("UPDATE users SET default_clinic_id = NULL WHERE default_clinic_id = ?").run(sampleId);
        db.prepare("DELETE FROM clinics WHERE id = ?").run(sampleId);
      }
    }
  }

  const existing = db.prepare("SELECT id FROM clinics WHERE id = 'cli_fernanda' OR slug = 'dra-fernanda-mota' LIMIT 1").get();
  if (!existing) {
    db.prepare(`
      INSERT INTO clinics (
        id, slug, name, specialty, tagline, hero_headline, hero_subheadline,
        palette, primary_color, phone, whatsapp, email, address, city, state,
        maps_url, google_rating, google_reviews_count,
        pix_key, pix_key_type, pix_merchant_name, pix_merchant_city,
        deposit_policy, deposit_required, avg_ticket_cents,
        opening_hours_json, opening_hours_label, hero_image, logo_url,
        gallery_json, testimonials_json, faqs_json, tv_notice,
        is_demo, created_at, updated_at
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?,
        0, ?, ?
      )
    `).run(
      "cli_fernanda",
      "dra-fernanda-mota",
      "Dra. Fernanda Mota",
      "Oftalmologia · Plástica Ocular, Vias Lacrimais, Cosmiatria e Laser",
      "Excelência e naturalidade para o seu olhar · CRM-SE 5895 | RQE 6328",
      "Rejuvenescimento do olhar com naturalidade.",
      "Cuidado especializado para saúde, função e estética da região dos olhos — Fellowship em Plástica Ocular pela USP-SP e Cosmiatria pelo Instituto Lapidare.",
      "marfim",
      "#846f5e",
      "(11) 94362-3385",
      "5511943623385",
      "",
      "Hospital de Olhos de Sergipe · Hospital Neo Oftalmologia",
      "Aracaju",
      "SE",
      "https://www.drafernandamota.com/contato",
      0,
      0,
      "",
      "aleatoria",
      "DRA FERNANDA MOTA",
      "ARACAJU",
      "Agendamento direto pela agenda online ou com nossa secretária pelo WhatsApp (11) 94362-3385. Reagendamento simples pelo link de confirmação.",
      0,
      0,
      JSON.stringify(FERNANDA_HOURS),
      "Segunda a sexta, 8h às 18h · Aracaju/SE",
      "/clinica/fernanda/foto-fer.jpg",
      "/clinica/fernanda/logo-symbol.png",
      JSON.stringify([
        { url: "/clinica/fernanda/dra-fernanda-2.jpg", caption: "Plástica Ocular e Blefaroplastia com precisão e naturalidade" },
        { url: "/clinica/fernanda/foto-sobre.jpeg", caption: "Dra. Fernanda Mota · CRM-SE 5895 | RQE 6328" },
        { url: "/clinica/fernanda/dra-fernanda-1.jpg", caption: "Laser de CO2 Fracionado e Resurfacing Facial" },
        { url: "/clinica/fernanda/dra-fernanda-3.jpg", caption: "Cosmiatria facial e rejuvenescimento periorbital" },
        { url: "/clinica/fernanda/blefaro-eye.png", caption: "Cuidado especializado para saúde, função e estética do olhar" },
      ]),
      JSON.stringify([]),
      JSON.stringify([
        {
          q: "Onde a Dra. Fernanda Mota atende em Aracaju?",
          a: "Atendimentos em Aracaju/SE no Hospital de Olhos de Sergipe — (79) 3212-0800 — e no Hospital Neo Oftalmologia — (79) 3022-9200. Para procedimentos de cosmiatria, laser e informações diretas com a secretária, o WhatsApp é (11) 94362-3385.",
        },
        {
          q: "Por que realizar a Blefaroplastia com uma oftalmologista especialista em Plástica Ocular?",
          a: "A cirurgia de pálpebras é uma das mais delicadas da face. Como oftalmologista com Fellowship em Plástica Ocular e Vias Lacrimais pela USP-SP e membro da SBCPO, a Dra. Fernanda Mota une apuro estético à proteção indispensável da saúde ocular, da lubrificação e da função palpebral.",
        },
        {
          q: "Como funciona a Blefaroplastia com Laser de CO2 e Resurfacing Facial?",
          a: "O Laser de CO2 Fracionado estimula intensamente o colágeno para suavizar rugas finas, linhas periorbitais, cicatrizes e textura da pele. Também existe a opção de Blefaroplastia em centro cirúrgico com Laser de CO2 associada ao resurfacing facial com drug delivery imediato.",
        },
        {
          q: "Quais procedimentos de Cosmiatria são realizados?",
          a: "Toxina Botulínica (Botox), Preenchimento Facial e Periorbital, Bioestimuladores de Colágeno e Tecnologias a Laser — sempre com foco em realçar sua beleza autêntica sem alterar seus traços originais.",
        },
      ]),
      "Bem-vindo ao atendimento da Dra. Fernanda Mota · Oftalmologia, Plástica Ocular, Vias Lacrimais e Cosmiatria · CRM-SE 5895 | RQE 6328.",
      nowIso,
      nowIso,
    );

    db.prepare(`
      INSERT INTO professionals (
        id, clinic_id, name, role, registry, bio, avatar_url,
        room_name, commission_pct, slot_interval_min, schedule_json, active, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
    `).run(
      "prof_fernanda",
      "cli_fernanda",
      "Dra. Fernanda Mota",
      "Oftalmologista · Plástica Ocular, Vias Lacrimais e Cosmiatria",
      "CRM-SE 5895 · RQE 6328",
      "Residência Médica em Oftalmologia (Hospital de Olhos de Sergipe), Fellowship em Plástica Ocular e Vias Lacrimais pela USP-SP e especialização em Cosmiatria e Laser pelo Instituto Lapidare. Membro da SBCPO e do CBO. \"Meu objetivo é restaurar não apenas a função e a saúde do olhar, mas devolver a confiança através da naturalidade.\"",
      "/clinica/fernanda/foto-sobre.jpeg",
      "Aracaju/SE · HOS e Neo Oftalmologia",
      100,
      30,
      JSON.stringify(FERNANDA_HOURS),
      nowIso,
    );

    const services = [
      {
        id: "srv_fer_consulta",
        name: "Consulta em Plástica Ocular e Oftalmologia",
        category: "Avaliação Especializada",
        description:
          "Avaliação individualizada da saúde ocular, pálpebras e região periocular com planejamento funcional e estético personalizado.",
        duration: 45,
        sort: 1,
      },
      {
        id: "srv_fer_blefaro",
        name: "Blefaroplastia (Cirurgia de Pálpebras)",
        category: "Plástica Ocular",
        description:
          "Correção do excesso de pele e bolsas de gordura nas pálpebras superiores e inferiores, restaurando um olhar descansado e preservando a saúde ocular. Opção com Laser de CO2.",
        duration: 45,
        sort: 2,
      },
      {
        id: "srv_fer_vias",
        name: "Vias Lacrimais",
        category: "Oftalmologia",
        description:
          "Diagnóstico e tratamento cirúrgico ou clínico de obstruções das vias lacrimais que causam lacrimejamento excessivo (epífora), devolvendo o conforto ocular.",
        duration: 45,
        sort: 3,
      },
      {
        id: "srv_fer_laser",
        name: "Laser de CO2 Fracionado & Resurfacing Facial",
        category: "Cosmiatria e Laser",
        description:
          "Estímulo potente de colágeno para suavizar rugas finas, linhas periorbitais, cicatrizes e textura facial, com possibilidade de drug delivery imediato.",
        duration: 45,
        sort: 4,
      },
      {
        id: "srv_fer_botox",
        name: "Toxina Botulínica (Botox)",
        category: "Cosmiatria",
        description:
          "Suavização natural das rugas dinâmicas do terço superior da face e região dos olhos, mantendo sua expressão leve e autêntica.",
        duration: 30,
        sort: 5,
      },
      {
        id: "srv_fer_preenchimento",
        name: "Preenchimento Facial & Bioestimuladores",
        category: "Cosmiatria",
        description:
          "Rejuvenescimento periorbital e facial minimamente invasivo com ácido hialurônico e bioestimuladores de colágeno, respeitando seus traços naturais.",
        duration: 45,
        sort: 6,
      },
    ];

    const insSrv = db.prepare(`
      INSERT INTO services (
        id, clinic_id, name, category, description, duration_min,
        price_cents, deposit_cents, return_cycle_days, featured, active, sort_order, created_at
      ) VALUES (?, 'cli_fernanda', ?, ?, ?, ?, 0, 0, 180, 1, 1, ?, ?)
    `);
    for (const s of services) {
      insSrv.run(s.id, s.name, s.category, s.description, s.duration, s.sort, nowIso);
    }
  }

  // Garante que usuários já criados tenham acesso à clínica da Dra. Fernanda Mota.
  const users = db.prepare("SELECT id, default_clinic_id FROM users WHERE active = 1").all();
  for (const u of users) {
    db.prepare(
      "INSERT OR IGNORE INTO clinic_members (user_id, clinic_id, role, accesses, professional_id, created_at) VALUES (?, 'cli_fernanda', 'owner', 'gestao,profissional', 'prof_fernanda', ?)",
    ).run(u.id, nowIso);
    if (!u.default_clinic_id) {
      db.prepare("UPDATE users SET default_clinic_id = 'cli_fernanda' WHERE id = ?").run(u.id);
    }
  }

  return { applied: true, clinicId: "cli_fernanda" };
}

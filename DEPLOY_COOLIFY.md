# Deploy no Coolify — Pulso (Dra. Fernanda Mota)

- **Painel Coolify:** `http://72.60.4.240:8000/login` (credenciais salvas localmente em `.env.coolify`, fora do Git e do Docker)
- **Repositório GitHub:** `https://github.com/mazinhomedeiros/pulse-clinic`
- **Domínio principal da Dra. Fernanda Mota:** `https://drafernandamota.com` (hospeda o site institucional `nanda-site`)
- **Domínio do Pulso:** `https://clinica.drafernandamota.com`

## 1. Criação do recurso no Coolify

1. Acesse o Coolify e clique em **+ New Resource → Public Repository** (ou **GitHub App**, conforme configurado).
2. Informe o repositório `https://github.com/mazinhomedeiros/pulse-clinic` (branch `main`).
3. **Build Pack:** `Dockerfile` (já existe na raiz do projeto).
4. **Ports Exposes:** `4320`.
5. **Domains:** `https://clinica.drafernandamota.com` (aponte o DNS tipo `A` do subdomínio para o IP `72.60.4.240` antes de emitir o certificado SSL).
6. **Healthcheck:** já definido no `Dockerfile` (`GET /api/health` na porta `4320`).

## 2. Armazenamento Persistente (Obrigatório)

Em **Storages → + Add → Volume Mount** (use **Volume**, não Bind Mount, pois o container roda como `USER node`):

| Campo | Valor |
| --- | --- |
| Name | `pulso-data` |
| Destination Path | `/app/data` |

> Sem este volume, o banco SQLite (`pulso.sqlite`), a chave de criptografia (`.pulso-secret.key`), a sessão do WhatsApp, exames e mídias são perdidos a cada redeploy.

## 3. Variáveis de Ambiente no Coolify

Configure em **Environment Variables**:

```env
NODE_ENV=production
PORT=4320
HOST=0.0.0.0
PULSO_TRUST_PROXY=1
PULSO_PUBLIC_URL=https://clinica.drafernandamota.com
PULSO_DEMO=0
PULSO_SETUP_TOKEN=<gere-um-codigo-forte-aqui>
PULSO_CORS_ORIGIN=https://drafernandamota.com,https://www.drafernandamota.com
PULSO_CLINIC_PRESET=fernanda
PULSO_EXTERNAL_SITE_URL=https://www.drafernandamota.com
```

> Com `PULSO_EXTERNAL_SITE_URL=https://www.drafernandamota.com`, o endereço `https://clinica.drafernandamota.com/` redireciona direto para `/admin` e `/c/:slug` redireciona para o site oficial — sem duplicar o site institucional. Para vincular agendamentos a partir de `www.drafernandamota.com`, use:
> - Geral: `https://clinica.drafernandamota.com/agendar`
> - Por serviço específico: `https://clinica.drafernandamota.com/agendar?servico=blefaroplastia` (aceita o ID ou parte do nome do serviço, ex.: `botox`, `laser-co2`, `vias-lacrimais`, `preenchimento`, `consulta`).

> **`PULSO_TRUST_PROXY=1` é essencial no Coolify:** o Traefik fica na frente do container. Sem essa variável, o Express não reconhece HTTPS (`req.secure`), os cookies não recebem `Secure` e o limite de tentativas de login trata todos os acessos como o mesmo IP.
>
> **Quando encapsular com Cloudflare (proxy laranja):** altere `PULSO_TRUST_PROXY=2` (Cloudflare → Traefik → Pulso) e mantenha SSL/TLS em **Full (strict)** no Cloudflare.

## 4. Primeiro Acesso, Senha Forte e MFA (TOTP)

Após o deploy ficar `Healthy`:

1. Abra `https://clinica.drafernandamota.com/admin`.
2. Crie a conta administradora informando o valor de `PULSO_SETUP_TOKEN` (salvo no Coolify) e uma senha forte (mínimo 10 caracteres, recomendado 20+ caracteres aleatórios).
3. No menu **Meu perfil → Segurança e MFA**, clique em **Ativar MFA (Autenticador)**, escaneie o QR Code no Google Authenticator / Authy / 1Password, confirme o código de 6 dígitos e guarde os 8 códigos de recuperação.
   - Em caso de perda do celular e dos códigos de recuperação, é possível resetar o MFA direto no container:
     ```bash
     node scripts/usuario.mjs --email dra@drafernandamota.com --reset-mfa
     ```
4. Dados de referência extraídos do projeto `nanda-site`:
   - **Nome:** Dra. Fernanda Mota (`CRM-SE 5895 | RQE 6328`)
   - **Especialidade:** Oftalmologia · Plástica Ocular, Vias Lacrimais, Cosmiatria e Laser
   - **Cidade/UF:** Aracaju/SE
   - **WhatsApp (Secretária / Procedimentos):** `(11) 94362-3385`
   - **Locais de atendimento:** Hospital de Olhos de Sergipe · Hospital Neo Oftalmologia
   - **Instagram:** `@drafernandamota`
   - **Site:** `https://drafernandamota.com`

## 5. Execução Local

```powershell
npm ci
npm run build
npm start
```

- Site/agendamento local: `http://127.0.0.1:4320`
- Painel local: `http://127.0.0.1:4320/admin`
- Modo demonstração local: `http://127.0.0.1:4320/admin?demo`

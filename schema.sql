-- Schema is valid on both SQLite and PostgreSQL.
CREATE TABLE IF NOT EXISTS tenders (
  numero_controle_pncp TEXT PRIMARY KEY,
  source TEXT NOT NULL DEFAULT 'pncp',
  modalidade_id INTEGER,
  modalidade_nome TEXT,
  objeto TEXT,
  valor_estimado DOUBLE PRECISION,
  uf TEXT,
  municipio TEXT,
  orgao_nome TEXT,
  orgao_cnpj TEXT,
  data_encerramento_proposta TEXT,
  published_date TEXT,
  ano INTEGER,
  sequencial INTEGER,
  pncp_url TEXT,
  situacao TEXT,
  collected_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tenders_mod_pub
  ON tenders (modalidade_id, published_date);
CREATE INDEX IF NOT EXISTS idx_tenders_deadline
  ON tenders (data_encerramento_proposta);
CREATE INDEX IF NOT EXISTS idx_tenders_uf
  ON tenders (uf);

CREATE TABLE IF NOT EXISTS collect_stats (
  data_ref TEXT NOT NULL,
  modalidade_id INTEGER NOT NULL,
  modalidade_nome TEXT,
  total_registros_api INTEGER NOT NULL,
  stored_count INTEGER NOT NULL,
  pages INTEGER NOT NULL,
  collected_at TEXT NOT NULL,
  PRIMARY KEY (data_ref, modalidade_id)
);

CREATE TABLE IF NOT EXISTS tender_items (
  numero_controle_pncp TEXT NOT NULL,
  numero_item INTEGER NOT NULL,
  descricao TEXT,
  ncm_nbs_descricao TEXT,
  PRIMARY KEY (numero_controle_pncp, numero_item)
);

-- Uma linha por licitação cujos itens já foram buscados (inclusive com 0 itens).
CREATE TABLE IF NOT EXISTS tender_items_fetch (
  numero_controle_pncp TEXT PRIMARY KEY,
  item_count INTEGER NOT NULL,
  fetched_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS subscribers (
  id TEXT PRIMARY KEY,
  cnpj TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('teste', 'ativo', 'cancelado')),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS login_tokens (
  token_hash TEXT PRIMARY KEY,
  subscriber_id TEXT NOT NULL REFERENCES subscribers(id),
  expires_at TEXT NOT NULL,
  used_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_login_tokens_subscriber
  ON login_tokens (subscriber_id);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  subscriber_id TEXT NOT NULL REFERENCES subscribers(id),
  expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_subscriber
  ON sessions (subscriber_id);

CREATE TABLE IF NOT EXISTS subscriber_prefs (
  subscriber_id TEXT PRIMARY KEY REFERENCES subscribers(id),
  categorias TEXT NOT NULL DEFAULT '',
  ufs TEXT NOT NULL DEFAULT '',
  valor_min DOUBLE PRECISION,
  updated_at TEXT NOT NULL
);

-- Cobrança. Valores em centavos.
CREATE TABLE IF NOT EXISTS plans (
  id TEXT PRIMARY KEY,
  nome TEXT NOT NULL,
  valor_centavos INTEGER NOT NULL,
  intervalo TEXT NOT NULL CHECK (intervalo IN ('mes', 'ano')),
  bonus_pdf INTEGER NOT NULL DEFAULT 0
);
-- Preços provisórios; bonus_pdf é só marcador (PENDENTE: definir o bônus).
INSERT INTO plans (id, nome, valor_centavos, intervalo, bonus_pdf) VALUES
  ('mensal', 'Mensal', 2990, 'mes', 0),
  ('anual', 'Anual', 24900, 'ano', 1)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS subscriptions (
  id TEXT PRIMARY KEY,
  subscriber_id TEXT NOT NULL REFERENCES subscribers(id),
  plano TEXT NOT NULL REFERENCES plans(id),
  metodo TEXT NOT NULL CHECK (metodo IN ('pix', 'pix_automatico', 'cartao')),
  status TEXT NOT NULL CHECK (status IN ('pendente', 'ativa', 'em_atraso', 'cancelada', 'reembolsada')),
  provider TEXT NOT NULL,
  provider_id TEXT,
  current_period_start TEXT,
  current_period_end TEXT,
  cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_subscriptions_subscriber ON subscriptions (subscriber_id);
CREATE INDEX IF NOT EXISTS idx_subscriptions_provider ON subscriptions (provider, provider_id);

CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  subscription_id TEXT NOT NULL REFERENCES subscriptions(id),
  valor_centavos INTEGER NOT NULL,
  metodo TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pendente', 'pago', 'recusado', 'vencido', 'reembolsado')),
  due_date TEXT NOT NULL,
  paid_at TEXT,
  refunded_centavos INTEGER NOT NULL DEFAULT 0,
  provider_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_payments_subscription ON payments (subscription_id);
CREATE INDEX IF NOT EXISTS idx_payments_provider ON payments (provider_id);

CREATE TABLE IF NOT EXISTS webhook_events (
  provider TEXT NOT NULL,
  event_id TEXT NOT NULL,
  tipo TEXT NOT NULL,
  payload TEXT NOT NULL,
  processed_at TEXT,
  PRIMARY KEY (provider, event_id)
);

-- Avisos de renovação já gravados (não duplica se o billing:daily rodar duas vezes).
CREATE TABLE IF NOT EXISTS billing_notices (
  subscription_id TEXT NOT NULL REFERENCES subscriptions(id),
  period_end TEXT NOT NULL,
  sent_at TEXT NOT NULL,
  PRIMARY KEY (subscription_id, period_end)
);

-- Quem cancelou, quando, por qual canal e por quê (painel ou atendimento). Uma linha por cancelamento agendado.
CREATE TABLE IF NOT EXISTS cancellations (
  id TEXT PRIMARY KEY,
  subscription_id TEXT NOT NULL REFERENCES subscriptions(id),
  canal TEXT NOT NULL CHECK (canal IN ('painel', 'atendimento')),
  por TEXT NOT NULL,
  motivo TEXT,
  at TEXT NOT NULL
);

-- Lista de espera (fase beta gratuita por e-mail).
CREATE TABLE IF NOT EXISTS waitlist (
  id TEXT PRIMARY KEY,
  nome TEXT NOT NULL,
  email TEXT NOT NULL,
  whatsapp TEXT,
  cnpj TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'unsubscribed')) DEFAULT 'active',
  unsubscribe_token TEXT NOT NULL UNIQUE,
  consent_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  unsubscribed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_waitlist_email ON waitlist (email);
CREATE INDEX IF NOT EXISTS idx_waitlist_status ON waitlist (status);

-- Entregas diárias do beta (idempotência por destinatário + dia em Brasília).
CREATE TABLE IF NOT EXISTS beta_deliveries (
  email TEXT NOT NULL,
  cnpj TEXT NOT NULL,
  dia TEXT NOT NULL,
  mode TEXT NOT NULL,
  message_id TEXT,
  alerts_count INTEGER NOT NULL DEFAULT 0,
  sent_at TEXT NOT NULL,
  PRIMARY KEY (email, dia)
);
CREATE INDEX IF NOT EXISTS idx_beta_deliveries_dia ON beta_deliveries (dia);

-- Execuções do agendador interno (idempotência por job + dia em Brasília).
CREATE TABLE IF NOT EXISTS scheduler_runs (
  job TEXT NOT NULL,
  dia TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL CHECK (status IN ('running', 'ok', 'error')),
  resumo TEXT,
  PRIMARY KEY (job, dia)
);

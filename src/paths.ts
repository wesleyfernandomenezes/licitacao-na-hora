import path from 'node:path';

export const ROOT = path.join(import.meta.dirname, '..');
export const DATA = path.join(ROOT, 'data');
export const CACHE = path.join(DATA, 'cache');
export const DB_PATH = process.env.LNH_DB_PATH ?? process.env.DB_PATH ?? path.join(DATA, 'licitacoes.sqlite');
export const SCHEMA_PATH = path.join(ROOT, 'schema.sql');
export const MODALIDADES_PATH = path.join(DATA, 'modalidades.json');
export const CNAE_PATH = path.join(DATA, 'cnae-subclasses.json');
export const TERMS_PATH = path.join(DATA, 'cnae-terms.json');
export const OVERRIDES_PATH = path.join(DATA, 'overrides.json');
export const AMBIGUITY_PATH = path.join(DATA, 'unigram-ambiguity.json');
export const MAIL_OUTBOX = process.env.LNH_MAIL_OUTBOX ?? path.join(DATA, 'mail-outbox');

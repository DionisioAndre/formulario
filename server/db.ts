import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { DEFAULT_PERMISSIONS } from '../src/types/vistoria.ts';

const DATA_DIR = process.env.DATA_DIR?.trim()
  ? path.resolve(process.env.DATA_DIR.trim())
  : path.resolve(process.cwd(), 'data');
export const UPLOAD_DIR = path.resolve(DATA_DIR, 'uploads');
const DB_PATH = process.env.SQLITE_DB_PATH?.trim()
  ? path.resolve(process.env.SQLITE_DB_PATH.trim())
  : path.resolve(DATA_DIR, 'vistorias.sqlite');
const DB_PARENT_DIR = path.dirname(DB_PATH);

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}
if (!fs.existsSync(DB_PARENT_DIR)) {
  fs.mkdirSync(DB_PARENT_DIR, { recursive: true });
}
if (!fs.existsSync(UPLOAD_DIR)) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

export const db = new Database(DB_PATH);

db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');
db.pragma('busy_timeout = 5000');
db.pragma('foreign_keys = ON');

export function initDatabase() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      full_name TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin', 'tecnico', 'supervisor')),
      job_title TEXT NOT NULL DEFAULT '',
      department TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      photo_file_id TEXT NULL,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'inactive')),
      permissions_json TEXT NOT NULL,
      password_reset_requested INTEGER NOT NULL DEFAULT 0,
      password_reset_requested_at TEXT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS files (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      category TEXT NOT NULL CHECK (category IN ('avatar', 'signature', 'stamp', 'inspection_photo')),
      mime_type TEXT NOT NULL,
      original_name TEXT NOT NULL,
      storage_path TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS signatures (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      file_id TEXT NOT NULL REFERENCES files(id),
      source_type TEXT NOT NULL CHECK (source_type IN ('upload', 'canvas')),
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'suspended', 'revoked')),
      analysis_json TEXT NOT NULL,
      user_confirmed INTEGER NOT NULL DEFAULT 1,
      reviewed_by TEXT NULL,
      review_note TEXT NULL,
      reviewed_at TEXT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS stamps (
      id TEXT PRIMARY KEY,
      version INTEGER NOT NULL,
      entity_name TEXT NOT NULL,
      usage_scope TEXT NOT NULL,
      file_id TEXT NOT NULL REFERENCES files(id),
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'suspended', 'archived')),
      created_by TEXT NOT NULL,
      approved_by TEXT NULL,
      approved_at TEXT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS templates (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      title TEXT NOT NULL,
      condominium TEXT NOT NULL,
      description TEXT NOT NULL,
      sections_json TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS inspections (
      id TEXT PRIMARY KEY,
      inspection_number TEXT UNIQUE NOT NULL,
      template_id TEXT NOT NULL REFERENCES templates(id),
      condominium TEXT NOT NULL,
      house_number TEXT NOT NULL DEFAULT '',
      street TEXT NOT NULL DEFAULT '',
      inspection_date TEXT NOT NULL,
      technician_id TEXT NOT NULL REFERENCES users(id),
      technician_name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'rascunho' CHECK (status IN (
        'rascunho', 'em_preenchimento', 'submetida', 'em_analise',
        'devolvida', 'reapresentada', 'aprovada', 'rejeitada', 'arquivada'
      )),
      version INTEGER NOT NULL DEFAULT 1,
      parent_inspection_id TEXT NULL,
      data_json TEXT NOT NULL,
      signature_id TEXT NULL,
      manual_signature_file_id TEXT NULL,
      signature_applied_at TEXT NULL,
      stamp_id TEXT NULL,
      stamp_applied_at TEXT NULL,
      reviewer_id TEXT NULL,
      review_note TEXT NULL,
      submitted_at TEXT NULL,
      approved_at TEXT NULL,
      approved_by TEXT NULL,
      verification_code TEXT UNIQUE NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS inspection_photos (
      id TEXT PRIMARY KEY,
      inspection_id TEXT NOT NULL REFERENCES inspections(id) ON DELETE CASCADE,
      file_id TEXT NOT NULL REFERENCES files(id),
      category TEXT NOT NULL CHECK (category IN (
        'fachada_frontal', 'fachada_traseira', 'lateral_direita',
        'lateral_esquerda', 'condicoes_terreno', 'zonas_dificil_acesso', 'outros'
      )),
      caption TEXT NOT NULL DEFAULT '',
      captured_at TEXT NOT NULL,
      created_by TEXT NOT NULL,
      is_deleted INTEGER NOT NULL DEFAULT 0,
      deleted_at TEXT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS inspection_versions (
      id TEXT PRIMARY KEY,
      inspection_id TEXT NOT NULL REFERENCES inspections(id) ON DELETE CASCADE,
      version INTEGER NOT NULL,
      snapshot_json TEXT NOT NULL,
      change_reason TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      user_id TEXT NULL,
      user_name TEXT NOT NULL,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      details TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sync_mutations (
      mutation_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      action TEXT NOT NULL,
      response_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);

  // Seed default inspection template if none exists
  const existingTemplate = db.prepare('SELECT id FROM templates WHERE code = ?').get('FVT-KIZ-01');
  if (!existingTemplate) {
    const now = new Date().toISOString();
    const defaultSections = [
      { id: 'sec1', title: 'Secção 1 — Identificação do Imóvel', description: 'Dados de localização, data e técnico responsável.', isCore: true },
      { id: 'sec2', title: 'Secção 2 — Características da Residência', description: 'Tipologia, pisos, altura, fachadas e área de pintura.', isCore: true },
      { id: 'sec3', title: 'Secção 3 — Estado Actual da Pintura Exterior', description: 'Avaliação por elemento, problemas identificados e estado geral.', isCore: true },
      { id: 'sec4', title: 'Secção 4 — Condições de Acesso para Aplicação de Andaimes', description: 'Espaço, tipo de acesso, obstáculos e equipamentos.', isCore: true },
      { id: 'sec5', title: 'Secção 5 — Estado de Inclinação e Condições do Solo', description: 'Inclinação, superfície, estabilidade e drenagem.', isCore: true },
      { id: 'sec6', title: 'Secção 6 — Trabalhos Complementares Necessários', description: 'Preparação, lavagem, tratamento e protecção.', isCore: true },
      { id: 'sec7', title: 'Secção 7 — Condições de Segurança e Logística', description: 'Água, energia, estacionamento, armazenamento e riscos.', isCore: true },
      { id: 'sec8', title: 'Secção 8 — Observações Gerais do Técnico', description: 'Recomendações e detalhes técnicos complementares.', isCore: true },
      { id: 'sec9', title: 'Secção 9 — Conclusão da Vistoria', description: 'Parecer técnico final sobre início e preparativos.', isCore: true },
      { id: 'sec10', title: 'Secção 10 — Registo Fotográfico', description: 'Evidências fotográficas organizadas por fachada e zona.', isCore: true },
    ];
    db.prepare(`
      INSERT INTO templates (id, code, title, condominium, description, sections_json, is_active, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 1, 'system', ?)
    `).run(
      'tpl_kizomba_pintura_01',
      'FVT-KIZ-01',
      'FICHA DE VISTORIA TÉCNICA — TRABALHOS DE PINTURA EXTERIOR',
      'Condomínio Kizomba',
      'Modelo oficial para levantamento técnico prévio de trabalhos de pintura exterior no Condomínio Kizomba.',
      JSON.stringify(defaultSections),
      now
    );
  }
}

export function writeAuditLog(params: {
  userId: string | null;
  userName: string;
  action: string;
  entityType: string;
  entityId: string;
  details: string;
}) {
  db.prepare(`
    INSERT INTO audit_logs (id, user_id, user_name, action, entity_type, entity_id, details, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    crypto.randomUUID(),
    params.userId,
    params.userName,
    params.action,
    params.entityType,
    params.entityId,
    params.details,
    new Date().toISOString()
  );
}

export function createNotification(params: {
  userId: string;
  title: string;
  message: string;
  entityType: string;
  entityId: string;
}) {
  db.prepare(`
    INSERT INTO notifications (id, user_id, title, message, entity_type, entity_id, is_read, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 0, ?)
  `).run(
    crypto.randomUUID(),
    params.userId,
    params.title,
    params.message,
    params.entityType,
    params.entityId,
    new Date().toISOString()
  );
}

export function notifyAdminsAndSupervisors(params: {
  title: string;
  message: string;
  entityType: string;
  entityId: string;
  excludeUserId?: string;
}) {
  const rows = db.prepare(`SELECT id FROM users WHERE role IN ('admin', 'supervisor') AND status = 'active'`).all() as { id: string }[];
  for (const row of rows) {
    if (row.id !== params.excludeUserId) {
      createNotification({
        userId: row.id,
        title: params.title,
        message: params.message,
        entityType: params.entityType,
        entityId: params.entityId,
      });
    }
  }
}

export function getDefaultPermissionsForRole(role: 'admin' | 'tecnico' | 'supervisor') {
  return DEFAULT_PERMISSIONS[role];
}

export function closeDatabase() {
  try {
    db.pragma('wal_checkpoint(TRUNCATE)');
  } catch {
    // Ignore checkpoint errors during shutdown
  }
  try {
    db.close();
  } catch {
    // Ignore already closed errors
  }
}

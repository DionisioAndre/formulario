import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { NextFunction, Request, Response } from 'express';
import { db, UPLOAD_DIR } from './db.ts';
import type { UserPermissions, UserRecord, UserRole, UserStatus } from '../src/types/vistoria.ts';

export interface AuthenticatedRequest extends Request {
  user?: UserRecord;
  sessionTokenHash?: string;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, hashHex] = parts;
  if (!salt || !hashHex) return false;
  const derivedBuf = crypto.scryptSync(password, salt, 64);
  const storedBuf = Buffer.from(hashHex, 'hex');
  if (derivedBuf.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derivedBuf, storedBuf);
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function createSession(userId: string): { token: string; expiresAt: string } {
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashToken(token);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();

  db.prepare(`
    INSERT INTO sessions (token_hash, user_id, expires_at, created_at)
    VALUES (?, ?, ?, ?)
  `).run(tokenHash, userId, expiresAt, now.toISOString());

  return { token, expiresAt };
}

export function rowToUserRecord(row: any): UserRecord {
  return {
    id: row.id,
    full_name: row.full_name,
    email: row.email,
    role: row.role as UserRole,
    job_title: row.job_title,
    department: row.department,
    phone: row.phone,
    photo_file_id: row.photo_file_id ?? null,
    status: row.status as UserStatus,
    permissions: JSON.parse(row.permissions_json) as UserPermissions,
    password_reset_requested: Boolean(row.password_reset_requested),
    password_reset_requested_at: row.password_reset_requested_at ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Autenticação obrigatória.' });
    return;
  }
  const token = header.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ error: 'Token inválido.' });
    return;
  }

  const tokenHash = hashToken(token);
  const sessionRow = db
    .prepare('SELECT token_hash, user_id, expires_at FROM sessions WHERE token_hash = ?')
    .get(tokenHash) as { token_hash: string; user_id: string; expires_at: string } | undefined;

  if (!sessionRow) {
    res.status(401).json({ error: 'Sessão inválida ou expirada.' });
    return;
  }

  if (new Date(sessionRow.expires_at).getTime() < Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    res.status(401).json({ error: 'Sessão expirada. Inicie sessão novamente.' });
    return;
  }

  const userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(sessionRow.user_id) as any;
  if (!userRow || userRow.status !== 'active') {
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(sessionRow.user_id);
    res.status(403).json({ error: 'Conta suspensa ou desactivada.' });
    return;
  }

  req.user = rowToUserRecord(userRow);
  req.sessionTokenHash = tokenHash;
  next();
}

export function requireRole(roles: UserRole[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!req.user) {
      res.status(401).json({ error: 'Não autenticado.' });
      return;
    }
    if (!roles.includes(req.user.role)) {
      res.status(403).json({ error: 'Sem permissão para esta operação.' });
      return;
    }
    next();
  };
}

export function requirePermission(perm: keyof UserPermissions) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!req.user) {
      res.status(401).json({ error: 'Não autenticado.' });
      return;
    }
    if (req.user.role === 'admin' || req.user.permissions[perm]) {
      next();
      return;
    }
    res.status(403).json({ error: 'Permissão insuficiente para esta acção.' });
  };
}

const ALLOWED_IMAGE_MIME: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
};

export function saveBase64ImageFile(params: {
  dataUrl: string;
  ownerId: string;
  category: 'avatar' | 'signature' | 'stamp' | 'inspection_photo';
  originalName: string;
}): { fileId: string; mimeType: string; sizeBytes: number } {
  const match = /^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(params.dataUrl.trim());
  if (!match) {
    throw new Error('Formato de imagem inválido. Utilize PNG, JPEG ou WebP.');
  }

  const mimeType = match[1] === 'image/jpg' ? 'image/jpeg' : match[1];
  const ext = ALLOWED_IMAGE_MIME[mimeType];
  if (!ext) {
    throw new Error('Tipo de ficheiro não suportado.');
  }

  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.length === 0 || buffer.length > 10 * 1024 * 1024) {
    throw new Error('Tamanho da imagem inválido (máximo 10 MB).');
  }

  const fileId = crypto.randomUUID();
  const safeFilename = `${fileId}.${ext}`;
  const resolvedPath = path.resolve(UPLOAD_DIR, safeFilename);
  if (!resolvedPath.startsWith(UPLOAD_DIR + path.sep)) {
    throw new Error('Caminho de armazenamento inválido.');
  }

  fs.writeFileSync(resolvedPath, buffer);
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');

  db.prepare(`
    INSERT INTO files (id, owner_id, category, mime_type, original_name, storage_path, size_bytes, sha256, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    fileId,
    params.ownerId,
    params.category,
    mimeType,
    params.originalName.slice(0, 120),
    safeFilename,
    buffer.length,
    sha256,
    new Date().toISOString()
  );

  return { fileId, mimeType, sizeBytes: buffer.length };
}

export function resolveSafeFilePath(storageFilename: string): string | null {
  const baseName = path.basename(storageFilename);
  const resolved = path.resolve(UPLOAD_DIR, baseName);
  if (!resolved.startsWith(UPLOAD_DIR + path.sep)) {
    return null;
  }
  if (!fs.existsSync(resolved)) {
    return null;
  }
  return resolved;
}

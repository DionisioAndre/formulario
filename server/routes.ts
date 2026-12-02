import crypto from 'crypto';
import fs from 'fs';
import { Router, type Response } from 'express';
import {
  db,
  getDefaultPermissionsForRole,
  notifyAdminsAndSupervisors,
  createNotification,
  writeAuditLog,
} from './db.ts';
import {
  type AuthenticatedRequest,
  createSession,
  hashPassword,
  requireAuth,
  requirePermission,
  requireRole,
  resolveSafeFilePath,
  rowToUserRecord,
  saveBase64ImageFile,
  verifyPassword,
} from './auth.ts';
import type {
  InspectionFormData,
  InspectionRecord,
  InspectionStatus,
  PhotoCategory,
  SignatureAnalysis,
  UserPermissions,
  UserRole,
  UserStatus,
} from '../src/types/vistoria.ts';

export const apiRouter = Router();

function generateInspectionNumber(): string {
  const year = new Date().getFullYear();
  const row = db
    .prepare(`SELECT COUNT(*) as cnt FROM inspections WHERE inspection_number LIKE ?`)
    .get(`VST-${year}-%`) as { cnt: number };
  const seq = String((row?.cnt ?? 0) + 1).padStart(4, '0');
  return `VST-${year}-${seq}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
}

function hydrateInspection(row: any): InspectionRecord {
  const photos = db
    .prepare(`SELECT * FROM inspection_photos WHERE inspection_id = ? AND is_deleted = 0 ORDER BY created_at ASC`)
    .all(row.id) as any[];

  const versions = db
    .prepare(`
      SELECT v.*, u.full_name as created_by_name
      FROM inspection_versions v
      LEFT JOIN users u ON u.id = v.created_by
      WHERE v.inspection_id = ?
      ORDER BY v.version DESC, v.created_at DESC
    `)
    .all(row.id) as any[];

  const tpl = db.prepare(`SELECT title FROM templates WHERE id = ?`).get(row.template_id) as { title: string } | undefined;
  const sig = row.signature_id
    ? (db.prepare(`SELECT file_id FROM signatures WHERE id = ?`).get(row.signature_id) as { file_id: string } | undefined)
    : undefined;
  const stamp = row.stamp_id
    ? (db.prepare(`SELECT file_id, version, entity_name FROM stamps WHERE id = ?`).get(row.stamp_id) as
        | { file_id: string; version: number; entity_name: string }
        | undefined)
    : undefined;
  const reviewer = row.reviewer_id
    ? (db.prepare(`SELECT full_name FROM users WHERE id = ?`).get(row.reviewer_id) as { full_name: string } | undefined)
    : undefined;
  const approver = row.approved_by
    ? (db.prepare(`SELECT full_name FROM users WHERE id = ?`).get(row.approved_by) as { full_name: string } | undefined)
    : undefined;

  return {
    id: row.id,
    inspection_number: row.inspection_number,
    template_id: row.template_id,
    template_title: tpl?.title ?? 'FICHA DE VISTORIA TÉCNICA',
    condominium: row.condominium,
    house_number: row.house_number,
    street: row.street,
    inspection_date: row.inspection_date,
    technician_id: row.technician_id,
    technician_name: row.technician_name,
    status: row.status as InspectionStatus,
    version: row.version,
    parent_inspection_id: row.parent_inspection_id ?? null,
    data: JSON.parse(row.data_json) as InspectionFormData,
    signature_id: row.signature_id ?? null,
    signature_file_id: sig?.file_id ?? row.manual_signature_file_id ?? null,
    manual_signature_file_id: row.manual_signature_file_id ?? null,
    signature_applied_at: row.signature_applied_at ?? null,
    stamp_id: row.stamp_id ?? null,
    stamp_file_id: stamp?.file_id ?? null,
    stamp_version: stamp?.version ?? null,
    stamp_entity: stamp?.entity_name ?? null,
    stamp_applied_at: row.stamp_applied_at ?? null,
    reviewer_id: row.reviewer_id ?? null,
    reviewer_name: reviewer?.full_name ?? null,
    review_note: row.review_note ?? null,
    submitted_at: row.submitted_at ?? null,
    approved_at: row.approved_at ?? null,
    approved_by: row.approved_by ?? null,
    approved_by_name: approver?.full_name ?? null,
    verification_code: row.verification_code,
    photos: photos.map((p) => ({
      id: p.id,
      inspection_id: p.inspection_id,
      file_id: p.file_id,
      category: p.category as PhotoCategory,
      caption: p.caption,
      captured_at: p.captured_at,
      created_by: p.created_by,
      is_deleted: Boolean(p.is_deleted),
      created_at: p.created_at,
    })),
    versions: versions.map((v) => ({
      id: v.id,
      inspection_id: v.inspection_id,
      version: v.version,
      change_reason: v.change_reason,
      created_by: v.created_by,
      created_by_name: v.created_by_name ?? 'Sistema',
      created_at: v.created_at,
    })),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

// ---------------------------------------------------------------------------
// 1. AUTH & BOOTSTRAP
// ---------------------------------------------------------------------------

const rateBuckets = new Map<string, { count: number; resetAt: number }>();

function checkRateLimit(key: string, maxAttempts: number, windowMs: number): boolean {
  const now = Date.now();
  if (rateBuckets.size > 2000) {
    for (const [k, v] of rateBuckets.entries()) {
      if (v.resetAt <= now) rateBuckets.delete(k);
    }
  }
  const entry = rateBuckets.get(key);
  if (!entry || entry.resetAt <= now) {
    rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (entry.count >= maxAttempts) {
    return false;
  }
  entry.count += 1;
  return true;
}

function hasInitialAdmin(): boolean {
  const row = db.prepare(`SELECT COUNT(*) as cnt FROM users WHERE role = 'admin'`).get() as { cnt: number };
  return (row?.cnt ?? 0) > 0;
}

apiRouter.get('/auth/status', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  try {
    res.json({
      needsSetup: !hasInitialAdmin(),
    });
  } catch (err) {
    console.error('Failed to query auth status:', err);
    res.status(500).json({ error: 'Falha ao consultar o estado da base de dados.' });
  }
});

apiRouter.post('/auth/bootstrap-admin', (req, res) => {
  const ip = req.ip || 'unknown';
  if (!checkRateLimit(`bootstrap:${ip}`, 15, 15 * 60 * 1000)) {
    res.status(429).json({ error: 'Demasiadas tentativas. Aguarde alguns minutos.' });
    return;
  }

  const { fullName, email, password, department, phone } = req.body ?? {};
  if (!fullName || typeof fullName !== 'string' || fullName.trim().length < 2) {
    res.status(400).json({ error: 'Indique o nome completo do administrador.' });
    return;
  }
  if (!email || typeof email !== 'string' || !email.includes('@')) {
    res.status(400).json({ error: 'Indique um endereço de e-mail válido.' });
    return;
  }
  if (!password || typeof password !== 'string' || password.length < 6) {
    res.status(400).json({ error: 'A palavra-passe deve ter pelo menos 6 caracteres.' });
    return;
  }

  const normalizedEmail = email.trim().toLowerCase();
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const passwordHash = hashPassword(password);
  const perms = getDefaultPermissionsForRole('admin');

  const bootstrapTx = db.transaction(() => {
    if (hasInitialAdmin()) {
      return { status: 'already_configured' as const };
    }
    const duplicate = db.prepare('SELECT id FROM users WHERE email = ?').get(normalizedEmail);
    if (duplicate) {
      return { status: 'duplicate_email' as const };
    }

    db.prepare(`
      INSERT INTO users (id, full_name, email, password_hash, role, job_title, department, phone, status, permissions_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'admin', ?, ?, ?, 'active', ?, ?, ?)
    `).run(
      id,
      fullName.trim(),
      normalizedEmail,
      passwordHash,
      'Administrador Geral',
      typeof department === 'string' && department.trim() ? department.trim() : 'Direcção Técnica',
      typeof phone === 'string' ? phone.trim() : '',
      JSON.stringify(perms),
      now,
      now
    );

    writeAuditLog({
      userId: id,
      userName: fullName.trim(),
      action: 'BOOTSTRAP_ADMIN',
      entityType: 'user',
      entityId: id,
      details: 'Configuração inicial da conta de Administrador Geral.',
    });

    const session = createSession(id);
    const userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    return { status: 'created' as const, session, userRow };
  });

  const result = bootstrapTx.immediate();
  if (result.status === 'already_configured') {
    res.status(409).json({
      error: 'O administrador inicial já foi configurado. A criação inicial só pode ocorrer uma vez.',
      code: 'ALREADY_CONFIGURED',
    });
    return;
  }
  if (result.status === 'duplicate_email') {
    res.status(409).json({ error: 'Já existe um utilizador com este endereço de e-mail.' });
    return;
  }

  res.status(201).json({
    token: result.session.token,
    expiresAt: result.session.expiresAt,
    user: rowToUserRecord(result.userRow),
  });
});

apiRouter.post('/auth/login', (req, res) => {
  if (!hasInitialAdmin()) {
    res.status(409).json({
      error: 'Configuração inicial obrigatória: crie primeiro a conta de Administrador Geral.',
      code: 'SETUP_REQUIRED',
    });
    return;
  }

  const { email, password } = req.body ?? {};
  if (!email || !password || typeof email !== 'string' || typeof password !== 'string') {
    res.status(400).json({ error: 'E-mail e palavra-passe são obrigatórios.' });
    return;
  }

  const normalizedEmail = email.trim().toLowerCase();
  const rateKey = `login:${req.ip || 'unknown'}:${normalizedEmail}`;
  if (!checkRateLimit(rateKey, 10, 15 * 60 * 1000)) {
    res.status(429).json({ error: 'Demasiadas tentativas de início de sessão. Aguarde alguns minutos.' });
    return;
  }

  const userRow = db.prepare('SELECT * FROM users WHERE email = ?').get(normalizedEmail) as any;

  if (!userRow || !verifyPassword(password, userRow.password_hash)) {
    res.status(401).json({ error: 'Credenciais inválidas.' });
    return;
  }

  if (userRow.status !== 'active') {
    res.status(403).json({
      error:
        userRow.status === 'suspended'
          ? 'A sua conta encontra-se suspensa. Contacte o administrador.'
          : 'A sua conta encontra-se desactivada.',
    });
    return;
  }

  rateBuckets.delete(rateKey);
  const session = createSession(userRow.id);
  writeAuditLog({
    userId: userRow.id,
    userName: userRow.full_name,
    action: 'LOGIN',
    entityType: 'session',
    entityId: userRow.id,
    details: `Início de sessão (${userRow.role}).`,
  });

  res.json({
    token: session.token,
    expiresAt: session.expiresAt,
    user: rowToUserRecord(userRow),
  });
});

apiRouter.post('/auth/logout', requireAuth, (req: AuthenticatedRequest, res) => {
  if (req.sessionTokenHash) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(req.sessionTokenHash);
  }
  if (req.user) {
    writeAuditLog({
      userId: req.user.id,
      userName: req.user.full_name,
      action: 'LOGOUT',
      entityType: 'session',
      entityId: req.user.id,
      details: 'Sessão terminada pelo utilizador.',
    });
  }
  res.json({ ok: true });
});

apiRouter.get('/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
  const user = req.user!;
  const approvedSig = db
    .prepare(`SELECT * FROM signatures WHERE user_id = ? AND status = 'approved' ORDER BY created_at DESC LIMIT 1`)
    .get(user.id) as any;
  const activeStamp = db
    .prepare(`SELECT * FROM stamps WHERE status = 'approved' ORDER BY version DESC LIMIT 1`)
    .get() as any;

  res.json({
    user,
    approvedSignature: approvedSig
      ? {
          id: approvedSig.id,
          file_id: approvedSig.file_id,
          status: approvedSig.status,
          source_type: approvedSig.source_type,
          created_at: approvedSig.created_at,
        }
      : null,
    activeStamp: activeStamp
      ? {
          id: activeStamp.id,
          version: activeStamp.version,
          entity_name: activeStamp.entity_name,
          usage_scope: activeStamp.usage_scope,
          file_id: activeStamp.file_id,
          status: activeStamp.status,
        }
      : null,
  });
});

apiRouter.post('/auth/request-reset', (req, res) => {
  if (!hasInitialAdmin()) {
    res.status(409).json({
      error: 'Configuração inicial obrigatória: crie primeiro a conta de Administrador Geral.',
      code: 'SETUP_REQUIRED',
    });
    return;
  }

  if (!checkRateLimit(`reset:${req.ip || 'unknown'}`, 8, 15 * 60 * 1000)) {
    res.status(429).json({ error: 'Demasiados pedidos de recuperação. Aguarde alguns minutos.' });
    return;
  }

  const { email } = req.body ?? {};
  if (typeof email === 'string' && email.includes('@')) {
    const userRow = db.prepare('SELECT id, full_name FROM users WHERE email = ?').get(email.trim().toLowerCase()) as any;
    if (userRow) {
      const now = new Date().toISOString();
      db.prepare(`UPDATE users SET password_reset_requested = 1, password_reset_requested_at = ? WHERE id = ?`).run(
        now,
        userRow.id
      );
      notifyAdminsAndSupervisors({
        title: 'Pedido de recuperação de palavra-passe',
        message: `O utilizador ${userRow.full_name} solicitou a reposição da palavra-passe.`,
        entityType: 'user',
        entityId: userRow.id,
      });
      writeAuditLog({
        userId: userRow.id,
        userName: userRow.full_name,
        action: 'PASSWORD_RESET_REQUEST',
        entityType: 'user',
        entityId: userRow.id,
        details: 'Solicitação de recuperação de palavra-passe registada.',
      });
    }
  }
  res.json({
    ok: true,
    message: 'Se o endereço existir no sistema, o pedido de recuperação foi encaminhado ao Administrador.',
  });
});

apiRouter.post('/auth/change-password', requireAuth, (req: AuthenticatedRequest, res) => {
  const { currentPassword, newPassword } = req.body ?? {};
  if (!currentPassword || !newPassword || typeof newPassword !== 'string' || newPassword.length < 6) {
    res.status(400).json({ error: 'A nova palavra-passe deve ter pelo menos 6 caracteres.' });
    return;
  }
  const userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user!.id) as any;
  if (!userRow || !verifyPassword(String(currentPassword), userRow.password_hash)) {
    res.status(400).json({ error: 'Palavra-passe actual incorrecta.' });
    return;
  }
  const now = new Date().toISOString();
  db.prepare(`UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?`).run(
    hashPassword(newPassword),
    now,
    req.user!.id
  );
  if (req.sessionTokenHash) {
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(req.user!.id, req.sessionTokenHash);
  } else {
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(req.user!.id);
  }
  writeAuditLog({
    userId: req.user!.id,
    userName: req.user!.full_name,
    action: 'CHANGE_PASSWORD',
    entityType: 'user',
    entityId: req.user!.id,
    details: 'Palavra-passe alterada pelo próprio utilizador.',
  });
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// 2. USERS MANAGEMENT (ADMIN)
// ---------------------------------------------------------------------------

apiRouter.get('/users', requireAuth, (req: AuthenticatedRequest, res) => {
  if (req.user!.role === 'admin' || req.user!.permissions.can_manage_users) {
    const rows = db.prepare('SELECT * FROM users ORDER BY created_at DESC').all();
    res.json({ users: rows.map(rowToUserRecord) });
    return;
  }
  // Non-admins receive limited directory info for filters/display
  const rows = db.prepare('SELECT id, full_name, role, job_title, department, status FROM users ORDER BY full_name ASC').all();
  res.json({ users: rows });
});

apiRouter.post('/users', requireAuth, requirePermission('can_manage_users'), (req: AuthenticatedRequest, res) => {
  const { full_name, email, password, role, job_title, department, phone, permissions, photoDataUrl } = req.body ?? {};
  if (!full_name || !email || !password || !role) {
    res.status(400).json({ error: 'Nome, e-mail, palavra-passe e perfil são obrigatórios.' });
    return;
  }
  if (!['admin', 'tecnico', 'supervisor'].includes(role)) {
    res.status(400).json({ error: 'Perfil inválido.' });
    return;
  }
  if (typeof password !== 'string' || password.length < 6) {
    res.status(400).json({ error: 'A palavra-passe deve ter pelo menos 6 caracteres.' });
    return;
  }

  const normalizedEmail = String(email).trim().toLowerCase();
  const exists = db.prepare('SELECT id FROM users WHERE email = ?').get(normalizedEmail);
  if (exists) {
    res.status(409).json({ error: 'Já existe um utilizador com este endereço de e-mail.' });
    return;
  }

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  let photoFileId: string | null = null;

  if (photoDataUrl && typeof photoDataUrl === 'string') {
    try {
      const saved = saveBase64ImageFile({
        dataUrl: photoDataUrl,
        ownerId: id,
        category: 'avatar',
        originalName: `avatar-${id}.png`,
      });
      photoFileId = saved.fileId;
    } catch (err: any) {
      res.status(400).json({ error: err.message });
      return;
    }
  }

  const basePerms = getDefaultPermissionsForRole(role as UserRole);
  const mergedPerms: UserPermissions = permissions && typeof permissions === 'object' ? { ...basePerms, ...permissions } : basePerms;

  db.prepare(`
    INSERT INTO users (id, full_name, email, password_hash, role, job_title, department, phone, photo_file_id, status, permissions_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)
  `).run(
    id,
    String(full_name).trim(),
    normalizedEmail,
    hashPassword(password),
    role,
    String(job_title ?? '').trim(),
    String(department ?? '').trim(),
    String(phone ?? '').trim(),
    photoFileId,
    JSON.stringify(mergedPerms),
    now,
    now
  );

  writeAuditLog({
    userId: req.user!.id,
    userName: req.user!.full_name,
    action: 'CREATE_USER',
    entityType: 'user',
    entityId: id,
    details: `Utilizador criado: ${String(full_name).trim()} (${role}).`,
  });

  const created = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  res.status(201).json({ user: rowToUserRecord(created) });
});

apiRouter.patch('/users/:id', requireAuth, requirePermission('can_manage_users'), (req: AuthenticatedRequest, res) => {
  const { id } = req.params;
  const existing = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as any;
  if (!existing) {
    res.status(404).json({ error: 'Utilizador não encontrado.' });
    return;
  }

  const { full_name, email, role, job_title, department, phone, status, permissions, newPassword, photoDataUrl } = req.body ?? {};

  if (id === req.user!.id && status && status !== 'active') {
    res.status(400).json({ error: 'Não é possível suspender ou desactivar a sua própria conta.' });
    return;
  }

  let nextEmail = existing.email;
  if (email && typeof email === 'string') {
    const norm = email.trim().toLowerCase();
    const conflict = db.prepare('SELECT id FROM users WHERE email = ? AND id != ?').get(norm, id);
    if (conflict) {
      res.status(409).json({ error: 'E-mail já utilizado por outro utilizador.' });
      return;
    }
    nextEmail = norm;
  }

  let photoFileId = existing.photo_file_id;
  if (photoDataUrl && typeof photoDataUrl === 'string') {
    try {
      const saved = saveBase64ImageFile({
        dataUrl: photoDataUrl,
        ownerId: id,
        category: 'avatar',
        originalName: `avatar-${id}.png`,
      });
      photoFileId = saved.fileId;
    } catch (err: any) {
      res.status(400).json({ error: err.message });
      return;
    }
  }

  const nextRole: UserRole = role && ['admin', 'tecnico', 'supervisor'].includes(role) ? role : existing.role;
  const nextStatus: UserStatus = status && ['active', 'suspended', 'inactive'].includes(status) ? status : existing.status;
  const currentPerms = JSON.parse(existing.permissions_json) as UserPermissions;
  const nextPerms = permissions && typeof permissions === 'object' ? { ...currentPerms, ...permissions } : currentPerms;

  let nextPasswordHash = existing.password_hash;
  let resetRequested = existing.password_reset_requested;
  let resetRequestedAt = existing.password_reset_requested_at;
  if (newPassword && typeof newPassword === 'string') {
    if (newPassword.length < 6) {
      res.status(400).json({ error: 'A nova palavra-passe deve ter pelo menos 6 caracteres.' });
      return;
    }
    nextPasswordHash = hashPassword(newPassword);
    resetRequested = 0;
    resetRequestedAt = null;
  }

  const now = new Date().toISOString();
  db.prepare(`
    UPDATE users
    SET full_name = ?, email = ?, password_hash = ?, role = ?, job_title = ?, department = ?, phone = ?, photo_file_id = ?, status = ?, permissions_json = ?, password_reset_requested = ?, password_reset_requested_at = ?, updated_at = ?
    WHERE id = ?
  `).run(
    full_name ? String(full_name).trim() : existing.full_name,
    nextEmail,
    nextPasswordHash,
    nextRole,
    job_title !== undefined ? String(job_title).trim() : existing.job_title,
    department !== undefined ? String(department).trim() : existing.department,
    phone !== undefined ? String(phone).trim() : existing.phone,
    photoFileId,
    nextStatus,
    JSON.stringify(nextPerms),
    resetRequested,
    resetRequestedAt,
    now,
    id
  );

  if (nextStatus !== 'active' || (newPassword && typeof newPassword === 'string') || nextRole !== existing.role) {
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
  }

  writeAuditLog({
    userId: req.user!.id,
    userName: req.user!.full_name,
    action: 'UPDATE_USER',
    entityType: 'user',
    entityId: id,
    details: `Actualização de utilizador (${nextStatus}${newPassword ? ', palavra-passe redefinida' : ''}).`,
  });

  const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  res.json({ user: rowToUserRecord(updated) });
});

// ---------------------------------------------------------------------------
// 3. SECURE FILE STREAMING
// ---------------------------------------------------------------------------

apiRouter.get('/files/:id', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const fileRow = db.prepare('SELECT * FROM files WHERE id = ?').get(req.params.id) as any;
  if (!fileRow) {
    res.status(404).json({ error: 'Ficheiro não encontrado.' });
    return;
  }

  const filePath = resolveSafeFilePath(fileRow.storage_path);
  if (!filePath) {
    res.status(404).json({ error: 'Conteúdo do ficheiro indisponível.' });
    return;
  }

  // Enforce access boundary for sensitive signatures and draft inspection photos
  if (fileRow.category === 'signature') {
    const isOwner = fileRow.owner_id === req.user!.id;
    const isPrivileged = req.user!.role === 'admin' || req.user!.role === 'supervisor';
    if (!isOwner && !isPrivileged) {
      // Allow if attached to an approved inspection the user is viewing
      const attachedApproved = db
        .prepare(`
          SELECT i.id FROM inspections i
          LEFT JOIN signatures s ON s.id = i.signature_id
          WHERE (s.file_id = ? OR i.manual_signature_file_id = ?) AND i.status IN ('aprovada', 'arquivada')
          LIMIT 1
        `)
        .get(fileRow.id, fileRow.id);
      if (!attachedApproved) {
        res.status(403).json({ error: 'Acesso negado a esta assinatura.' });
        return;
      }
    }
  } else if (fileRow.category === 'inspection_photo' && req.user!.role === 'tecnico') {
    const allowedPhoto = db
      .prepare(`
        SELECT p.id FROM inspection_photos p
        JOIN inspections i ON i.id = p.inspection_id
        WHERE p.file_id = ? AND (i.technician_id = ? OR i.status IN ('aprovada', 'arquivada'))
        LIMIT 1
      `)
      .get(fileRow.id, req.user!.id);
    if (!allowedPhoto) {
      res.status(403).json({ error: 'Acesso negado a esta fotografia.' });
      return;
    }
  }

  res.setHeader('Content-Type', fileRow.mime_type);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, max-age=300');
  fs.createReadStream(filePath).pipe(res);
});

// ---------------------------------------------------------------------------
// 4. EMPLOYEE SIGNATURES
// ---------------------------------------------------------------------------

apiRouter.get('/signatures', requireAuth, (req: AuthenticatedRequest, res) => {
  const isPrivileged = req.user!.role === 'admin' || req.user!.role === 'supervisor';
  const rows = isPrivileged
    ? db
        .prepare(`
          SELECT s.*, u.full_name as user_name, u.role as user_role, u.department as user_department
          FROM signatures s
          JOIN users u ON u.id = s.user_id
          ORDER BY s.created_at DESC
        `)
        .all()
    : db
        .prepare(`
          SELECT s.*, u.full_name as user_name, u.role as user_role, u.department as user_department
          FROM signatures s
          JOIN users u ON u.id = s.user_id
          WHERE s.user_id = ?
          ORDER BY s.created_at DESC
        `)
        .all(req.user!.id);

  res.json({
    signatures: (rows as any[]).map((r) => ({
      id: r.id,
      user_id: r.user_id,
      user_name: r.user_name,
      user_role: r.user_role,
      user_department: r.user_department,
      file_id: r.file_id,
      source_type: r.source_type,
      status: r.status,
      analysis: JSON.parse(r.analysis_json) as SignatureAnalysis,
      user_confirmed: Boolean(r.user_confirmed),
      reviewed_by: r.reviewed_by,
      review_note: r.review_note,
      reviewed_at: r.reviewed_at,
      created_at: r.created_at,
    })),
  });
});

apiRouter.post('/signatures', requireAuth, (req: AuthenticatedRequest, res) => {
  const { dataUrl, sourceType, analysis, userConfirmed } = req.body ?? {};
  if (!dataUrl || typeof dataUrl !== 'string') {
    res.status(400).json({ error: 'Imagem da assinatura é obrigatória.' });
    return;
  }
  if (!userConfirmed) {
    res.status(400).json({ error: 'É obrigatória a confirmação do titular antes de submeter a assinatura.' });
    return;
  }

  let saved;
  try {
    saved = saveBase64ImageFile({
      dataUrl,
      ownerId: req.user!.id,
      category: 'signature',
      originalName: `assinatura-${req.user!.id}.png`,
    });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
    return;
  }

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const cleanSource = sourceType === 'canvas' ? 'canvas' : 'upload';

  db.prepare(`
    INSERT INTO signatures (id, user_id, file_id, source_type, status, analysis_json, user_confirmed, created_at)
    VALUES (?, ?, ?, ?, 'pending', ?, 1, ?)
  `).run(id, req.user!.id, saved.fileId, cleanSource, JSON.stringify(analysis ?? {}), now);

  notifyAdminsAndSupervisors({
    title: 'Nova assinatura para validação',
    message: `${req.user!.full_name} submeteu uma assinatura para aprovação administrativa.`,
    entityType: 'signature',
    entityId: id,
    excludeUserId: req.user!.id,
  });

  writeAuditLog({
    userId: req.user!.id,
    userName: req.user!.full_name,
    action: 'SUBMIT_SIGNATURE',
    entityType: 'signature',
    entityId: id,
    details: `Assinatura submetida (${cleanSource}) para validação administrativa.`,
  });

  res.status(201).json({ id, fileId: saved.fileId, status: 'pending' });
});

apiRouter.patch('/signatures/:id/review', requireAuth, requireRole(['admin']), (req: AuthenticatedRequest, res) => {
  const { id } = req.params;
  const { action, reviewNote } = req.body ?? {};
  const sig = db.prepare('SELECT * FROM signatures WHERE id = ?').get(id) as any;
  if (!sig) {
    res.status(404).json({ error: 'Assinatura não encontrada.' });
    return;
  }

  const statusMap: Record<string, string> = {
    approve: 'approved',
    reject: 'rejected',
    suspend: 'suspended',
    revoke: 'revoked',
  };
  const nextStatus = statusMap[String(action)];
  if (!nextStatus) {
    res.status(400).json({ error: 'Acção de revisão inválida.' });
    return;
  }

  const now = new Date().toISOString();
  if (nextStatus === 'approved') {
    // Supersede previous approved signatures for this user
    db.prepare(`UPDATE signatures SET status = 'revoked' WHERE user_id = ? AND status = 'approved' AND id != ?`).run(
      sig.user_id,
      id
    );
  }

  db.prepare(`
    UPDATE signatures SET status = ?, reviewed_by = ?, review_note = ?, reviewed_at = ? WHERE id = ?
  `).run(nextStatus, req.user!.id, String(reviewNote ?? '').trim(), now, id);

  createNotification({
    userId: sig.user_id,
    title: 'Estado da assinatura actualizado',
    message:
      nextStatus === 'approved'
        ? 'A sua assinatura foi aprovada e já está disponível para utilização nas fichas.'
        : `A sua assinatura foi marcada como "${nextStatus}". ${reviewNote ? `Nota: ${reviewNote}` : ''}`,
    entityType: 'signature',
    entityId: id,
  });

  writeAuditLog({
    userId: req.user!.id,
    userName: req.user!.full_name,
    action: `SIGNATURE_${nextStatus.toUpperCase()}`,
    entityType: 'signature',
    entityId: id,
    details: `Assinatura do utilizador ${sig.user_id} marcada como ${nextStatus}. ${reviewNote ?? ''}`.trim(),
  });

  res.json({ ok: true, status: nextStatus });
});

// ---------------------------------------------------------------------------
// 5. INSTITUTIONAL STAMPS (ADMIN ONLY)
// ---------------------------------------------------------------------------

apiRouter.get('/stamps', requireAuth, (req: AuthenticatedRequest, res) => {
  if (req.user!.role === 'admin' || req.user!.permissions.can_manage_stamps) {
    const rows = db.prepare('SELECT * FROM stamps ORDER BY version DESC').all();
    res.json({ stamps: rows });
    return;
  }
  const active = db.prepare(`SELECT * FROM stamps WHERE status = 'approved' ORDER BY version DESC LIMIT 1`).all();
  res.json({ stamps: active });
});

apiRouter.post('/stamps', requireAuth, requireRole(['admin']), (req: AuthenticatedRequest, res) => {
  const { dataUrl, entityName, usageScope } = req.body ?? {};
  if (!dataUrl || !entityName || !usageScope) {
    res.status(400).json({ error: 'Imagem, entidade/departamento e finalidade do carimbo são obrigatórios.' });
    return;
  }

  let saved;
  try {
    saved = saveBase64ImageFile({
      dataUrl,
      ownerId: req.user!.id,
      category: 'stamp',
      originalName: `carimbo-institucional.png`,
    });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
    return;
  }

  const maxRow = db.prepare('SELECT COALESCE(MAX(version), 0) as maxVer FROM stamps').get() as { maxVer: number };
  const version = (maxRow?.maxVer ?? 0) + 1;
  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO stamps (id, version, entity_name, usage_scope, file_id, status, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)
  `).run(id, version, String(entityName).trim(), String(usageScope).trim(), saved.fileId, req.user!.id, now);

  writeAuditLog({
    userId: req.user!.id,
    userName: req.user!.full_name,
    action: 'UPLOAD_STAMP',
    entityType: 'stamp',
    entityId: id,
    details: `Carimbo institucional v${version} carregado (${String(entityName).trim()}).`,
  });

  const created = db.prepare('SELECT * FROM stamps WHERE id = ?').get(id);
  res.status(201).json({ stamp: created });
});

apiRouter.patch('/stamps/:id/status', requireAuth, requireRole(['admin']), (req: AuthenticatedRequest, res) => {
  const { id } = req.params;
  const { status } = req.body ?? {};
  if (!['approved', 'suspended', 'archived'].includes(status)) {
    res.status(400).json({ error: 'Estado de carimbo inválido.' });
    return;
  }
  const existing = db.prepare('SELECT * FROM stamps WHERE id = ?').get(id) as any;
  if (!existing) {
    res.status(404).json({ error: 'Carimbo não encontrado.' });
    return;
  }

  const now = new Date().toISOString();
  if (status === 'approved') {
    db.prepare(`UPDATE stamps SET status = 'archived' WHERE status = 'approved' AND id != ?`).run(id);
    db.prepare(`UPDATE stamps SET status = 'approved', approved_by = ?, approved_at = ? WHERE id = ?`).run(
      req.user!.id,
      now,
      id
    );
  } else {
    db.prepare(`UPDATE stamps SET status = ? WHERE id = ?`).run(status, id);
  }

  writeAuditLog({
    userId: req.user!.id,
    userName: req.user!.full_name,
    action: `STAMP_${String(status).toUpperCase()}`,
    entityType: 'stamp',
    entityId: id,
    details: `Carimbo institucional v${existing.version} alterado para ${status}.`,
  });

  const updated = db.prepare('SELECT * FROM stamps WHERE id = ?').get(id);
  res.json({ stamp: updated });
});

// ---------------------------------------------------------------------------
// 6. TEMPLATES (CONFIGURABLE INSPECTION MODELS)
// ---------------------------------------------------------------------------

apiRouter.get('/templates', requireAuth, (req: AuthenticatedRequest, res) => {
  const isAdmin = req.user!.role === 'admin' || req.user!.permissions.can_manage_templates;
  const rows = isAdmin
    ? db.prepare('SELECT * FROM templates ORDER BY created_at ASC').all()
    : db.prepare('SELECT * FROM templates WHERE is_active = 1 ORDER BY created_at ASC').all();
  res.json({
    templates: (rows as any[]).map((r) => ({
      id: r.id,
      code: r.code,
      title: r.title,
      condominium: r.condominium,
      description: r.description,
      sections: JSON.parse(r.sections_json),
      is_active: Boolean(r.is_active),
      created_by: r.created_by,
      created_at: r.created_at,
    })),
  });
});

apiRouter.post('/templates', requireAuth, requirePermission('can_manage_templates'), (req: AuthenticatedRequest, res) => {
  const { code, title, condominium, description, sections } = req.body ?? {};
  if (!code || !title || !condominium) {
    res.status(400).json({ error: 'Código, título e condomínio/entidade são obrigatórios.' });
    return;
  }
  const cleanCode = String(code).trim().toUpperCase();
  const conflict = db.prepare('SELECT id FROM templates WHERE code = ?').get(cleanCode);
  if (conflict) {
    res.status(409).json({ error: 'Já existe um modelo com este código.' });
    return;
  }
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO templates (id, code, title, condominium, description, sections_json, is_active, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
  `).run(
    id,
    cleanCode,
    String(title).trim(),
    String(condominium).trim(),
    String(description ?? '').trim(),
    JSON.stringify(Array.isArray(sections) ? sections : []),
    req.user!.id,
    now
  );

  writeAuditLog({
    userId: req.user!.id,
    userName: req.user!.full_name,
    action: 'CREATE_TEMPLATE',
    entityType: 'template',
    entityId: id,
    details: `Modelo de ficha criado: ${cleanCode} — ${String(title).trim()}.`,
  });

  const created = db.prepare('SELECT * FROM templates WHERE id = ?').get(id) as any;
  res.status(201).json({
    template: {
      ...created,
      sections: JSON.parse(created.sections_json),
      is_active: Boolean(created.is_active),
    },
  });
});

apiRouter.patch('/templates/:id', requireAuth, requirePermission('can_manage_templates'), (req: AuthenticatedRequest, res) => {
  const { id } = req.params;
  const existing = db.prepare('SELECT * FROM templates WHERE id = ?').get(id) as any;
  if (!existing) {
    res.status(404).json({ error: 'Modelo não encontrado.' });
    return;
  }
  const { title, condominium, description, is_active, sections } = req.body ?? {};
  db.prepare(`
    UPDATE templates SET title = ?, condominium = ?, description = ?, is_active = ?, sections_json = ? WHERE id = ?
  `).run(
    title ? String(title).trim() : existing.title,
    condominium ? String(condominium).trim() : existing.condominium,
    description !== undefined ? String(description).trim() : existing.description,
    is_active !== undefined ? (is_active ? 1 : 0) : existing.is_active,
    Array.isArray(sections) ? JSON.stringify(sections) : existing.sections_json,
    id
  );
  const updated = db.prepare('SELECT * FROM templates WHERE id = ?').get(id) as any;
  res.json({
    template: {
      ...updated,
      sections: JSON.parse(updated.sections_json),
      is_active: Boolean(updated.is_active),
    },
  });
});

// ---------------------------------------------------------------------------
// 7. INSPECTIONS (FICHAS DE VISTORIA)
// ---------------------------------------------------------------------------

apiRouter.get('/health', (_req, res) => {
  res.json({ ok: true, serverTime: new Date().toISOString() });
});

apiRouter.get('/inspections', requireAuth, (req: AuthenticatedRequest, res) => {
  const { status, technicianId, condominium, search, dateFrom, dateTo, updatedSince } = req.query;
  const conditions: string[] = [];
  const params: any[] = [];

  if (req.user!.role === 'tecnico') {
    conditions.push(`(technician_id = ? OR status IN ('aprovada', 'arquivada'))`);
    params.push(req.user!.id);
  }
  if (status && typeof status === 'string' && status !== 'all') {
    conditions.push(`status = ?`);
    params.push(status);
  }
  if (technicianId && typeof technicianId === 'string' && technicianId !== 'all') {
    conditions.push(`technician_id = ?`);
    params.push(technicianId);
  }
  if (condominium && typeof condominium === 'string' && condominium !== 'all') {
    conditions.push(`LOWER(condominium) LIKE ?`);
    params.push(`%${condominium.trim().toLowerCase()}%`);
  }
  if (dateFrom && typeof dateFrom === 'string') {
    conditions.push(`inspection_date >= ?`);
    params.push(dateFrom);
  }
  if (dateTo && typeof dateTo === 'string') {
    conditions.push(`inspection_date <= ?`);
    params.push(dateTo);
  }
  if (updatedSince && typeof updatedSince === 'string') {
    conditions.push(`updated_at > ?`);
    params.push(updatedSince);
  }
  if (search && typeof search === 'string' && search.trim()) {
    const q = `%${search.trim().toLowerCase()}%`;
    conditions.push(`(LOWER(inspection_number) LIKE ? OR LOWER(house_number) LIKE ? OR LOWER(street) LIKE ? OR LOWER(technician_name) LIKE ?)`);
    params.push(q, q, q, q);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = db.prepare(`SELECT * FROM inspections ${whereClause} ORDER BY updated_at DESC`).all(...params);
  res.json({ inspections: (rows as any[]).map(hydrateInspection), serverTime: new Date().toISOString() });
});

apiRouter.get('/inspections/:id', requireAuth, (req: AuthenticatedRequest, res) => {
  const row = db.prepare('SELECT * FROM inspections WHERE id = ?').get(req.params.id) as any;
  if (!row) {
    res.status(404).json({ error: 'Ficha de vistoria não encontrada.' });
    return;
  }
  if (req.user!.role === 'tecnico' && row.technician_id !== req.user!.id && !['aprovada', 'arquivada'].includes(row.status)) {
    res.status(403).json({ error: 'Sem permissão para consultar esta ficha.' });
    return;
  }
  res.json({ inspection: hydrateInspection(row) });
});

apiRouter.post('/inspections', requireAuth, requirePermission('can_create_inspection'), (req: AuthenticatedRequest, res) => {
  const { templateId, data, status, clientId, clientMutationId } = req.body ?? {};

  if (typeof clientMutationId === 'string' && clientMutationId) {
    const existingMut = db
      .prepare('SELECT response_json FROM sync_mutations WHERE mutation_id = ? AND user_id = ?')
      .get(clientMutationId, req.user!.id) as { response_json: string } | undefined;
    if (existingMut) {
      res.status(200).json(JSON.parse(existingMut.response_json));
      return;
    }
  }

  const tplId = typeof templateId === 'string' && templateId ? templateId : 'tpl_kizomba_pintura_01';
  const tpl = db.prepare('SELECT * FROM templates WHERE id = ?').get(tplId) as any;
  if (!tpl) {
    res.status(400).json({ error: 'Modelo de ficha inválido.' });
    return;
  }

  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const id = typeof clientId === 'string' && uuidRegex.test(clientId) ? clientId : crypto.randomUUID();

  // If clientId already synced previously without mutation cache match, return existing record safely
  const alreadyById = db.prepare('SELECT * FROM inspections WHERE id = ?').get(id) as any;
  if (alreadyById) {
    if (alreadyById.technician_id !== req.user!.id && req.user!.role !== 'admin') {
      res.status(409).json({ error: 'Identificador de ficha já registado por outro utilizador.' });
      return;
    }
    res.status(200).json({ inspection: hydrateInspection(alreadyById) });
    return;
  }

  const inspectionNumber = generateInspectionNumber();
  const verificationCode = crypto.randomBytes(6).toString('hex').toUpperCase();
  const now = new Date().toISOString();
  const formData: InspectionFormData = data ?? {
    sec1: {
      houseNumber: '',
      street: '',
      inspectionDate: now.slice(0, 10),
      technicianName: req.user!.full_name,
      condominium: tpl.condominium,
    },
  };
  // Always enforce authenticated technician name on creation
  formData.sec1 = {
    ...formData.sec1,
    technicianName: req.user!.full_name,
    condominium: formData.sec1?.condominium || tpl.condominium,
    inspectionDate: formData.sec1?.inspectionDate || now.slice(0, 10),
  };

  const initialStatus = status === 'em_preenchimento' ? 'em_preenchimento' : 'rascunho';

  db.prepare(`
    INSERT INTO inspections (
      id, inspection_number, template_id, condominium, house_number, street, inspection_date,
      technician_id, technician_name, status, version, data_json, verification_code, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)
  `).run(
    id,
    inspectionNumber,
    tpl.id,
    formData.sec1.condominium,
    String(formData.sec1.houseNumber ?? '').trim(),
    String(formData.sec1.street ?? '').trim(),
    formData.sec1.inspectionDate,
    req.user!.id,
    req.user!.full_name,
    initialStatus,
    JSON.stringify(formData),
    verificationCode,
    now,
    now
  );

  db.prepare(`
    INSERT INTO inspection_versions (id, inspection_id, version, snapshot_json, change_reason, created_by, created_at)
    VALUES (?, ?, 1, ?, ?, ?, ?)
  `).run(crypto.randomUUID(), id, JSON.stringify(formData), 'Criação inicial da ficha', req.user!.id, now);

  writeAuditLog({
    userId: req.user!.id,
    userName: req.user!.full_name,
    action: clientId ? 'CREATE_INSPECTION_OFFLINE_SYNC' : 'CREATE_INSPECTION',
    entityType: 'inspection',
    entityId: id,
    details: `Ficha ${inspectionNumber} criada como ${initialStatus}${clientId ? ' (sincronizada a partir de modo offline)' : ''}.`,
  });

  const created = db.prepare('SELECT * FROM inspections WHERE id = ?').get(id);
  const payload = { inspection: hydrateInspection(created) };
  if (typeof clientMutationId === 'string' && clientMutationId) {
    db.prepare(`
      INSERT OR IGNORE INTO sync_mutations (mutation_id, user_id, entity_type, entity_id, action, response_json, created_at)
      VALUES (?, ?, 'inspection', ?, 'create', ?, ?)
    `).run(clientMutationId, req.user!.id, id, JSON.stringify(payload), now);
  }
  res.status(201).json(payload);
});

apiRouter.put('/inspections/:id', requireAuth, (req: AuthenticatedRequest, res) => {
  const { data, status, signatureId, manualSignatureDataUrl, baseUpdatedAt, baseVersion, clientMutationId } = req.body ?? {};

  if (typeof clientMutationId === 'string' && clientMutationId) {
    const existingMut = db
      .prepare('SELECT response_json FROM sync_mutations WHERE mutation_id = ? AND user_id = ?')
      .get(clientMutationId, req.user!.id) as { response_json: string } | undefined;
    if (existingMut) {
      res.status(200).json(JSON.parse(existingMut.response_json));
      return;
    }
  }

  const row = db.prepare('SELECT * FROM inspections WHERE id = ?').get(req.params.id) as any;
  if (!row) {
    res.status(404).json({ error: 'Ficha de vistoria não encontrada.' });
    return;
  }

  // Immutability check: never silently mutate submitted/approved/archived inspections
  if (!['rascunho', 'em_preenchimento', 'devolvida'].includes(row.status)) {
    res.status(409).json({
      error: 'Esta ficha não pode ser editada no estado actual. Para documentos aprovados, crie uma nova versão.',
      code: 'SYNC_CONFLICT',
      serverInspection: hydrateInspection(row),
    });
    return;
  }

  if (row.technician_id !== req.user!.id && req.user!.role !== 'admin') {
    res.status(403).json({ error: 'Apenas o técnico titular ou administrador pode editar este rascunho.' });
    return;
  }

  // Conflict prevention: never overwrite newer server data with older offline edits
  if (
    (typeof baseUpdatedAt === 'string' && baseUpdatedAt && row.updated_at > baseUpdatedAt) ||
    (typeof baseVersion === 'number' && row.version > baseVersion)
  ) {
    res.status(409).json({
      error: 'Conflito de versão detectado: existe uma actualização mais recente no servidor.',
      code: 'SYNC_CONFLICT',
      serverInspection: hydrateInspection(row),
    });
    return;
  }

  const formData: InspectionFormData = data ?? JSON.parse(row.data_json);
  // Keep technician name consistent with owner
  formData.sec1 = {
    ...formData.sec1,
    technicianName: row.technician_name,
  };

  let nextSignatureId = row.signature_id;
  let nextManualSigFileId = row.manual_signature_file_id;
  let nextSigAppliedAt = row.signature_applied_at;

  if (signatureId === null) {
    nextSignatureId = null;
  } else if (typeof signatureId === 'string' && signatureId) {
    if (!req.user!.permissions.can_use_saved_signature && req.user!.role !== 'admin') {
      res.status(403).json({ error: 'Não tem permissão para utilizar a assinatura aprovada.' });
      return;
    }
    const sig = db
      .prepare(`SELECT * FROM signatures WHERE id = ? AND user_id = ? AND status = 'approved'`)
      .get(signatureId, row.technician_id) as any;
    if (!sig) {
      res.status(400).json({ error: 'Assinatura não aprovada ou inválida.' });
      return;
    }
    nextSignatureId = sig.id;
    nextManualSigFileId = null;
    nextSigAppliedAt = new Date().toISOString();
  } else if (typeof manualSignatureDataUrl === 'string' && manualSignatureDataUrl) {
    if (!req.user!.permissions.can_draw_signature && req.user!.role !== 'admin') {
      res.status(403).json({ error: 'Não tem permissão para assinar manualmente no ecrã.' });
      return;
    }
    try {
      const saved = saveBase64ImageFile({
        dataUrl: manualSignatureDataUrl,
        ownerId: req.user!.id,
        category: 'signature',
        originalName: `assinatura-manual-${row.inspection_number}.png`,
      });
      nextManualSigFileId = saved.fileId;
      nextSignatureId = null;
      nextSigAppliedAt = new Date().toISOString();
    } catch (err: any) {
      res.status(400).json({ error: err.message });
      return;
    }
  }

  const nextStatus =
    row.status === 'devolvida'
      ? 'devolvida'
      : status === 'em_preenchimento'
      ? 'em_preenchimento'
      : status === 'rascunho'
      ? 'rascunho'
      : row.status;

  const now = new Date().toISOString();
  db.prepare(`
    UPDATE inspections
    SET condominium = ?, house_number = ?, street = ?, inspection_date = ?, status = ?, data_json = ?,
        signature_id = ?, manual_signature_file_id = ?, signature_applied_at = ?, updated_at = ?
    WHERE id = ?
  `).run(
    formData.sec1.condominium || row.condominium,
    String(formData.sec1.houseNumber ?? '').trim(),
    String(formData.sec1.street ?? '').trim(),
    formData.sec1.inspectionDate || row.inspection_date,
    nextStatus,
    JSON.stringify(formData),
    nextSignatureId,
    nextManualSigFileId,
    nextSigAppliedAt,
    now,
    row.id
  );

  const updated = db.prepare('SELECT * FROM inspections WHERE id = ?').get(row.id);
  const payload = { inspection: hydrateInspection(updated) };
  if (typeof clientMutationId === 'string' && clientMutationId) {
    db.prepare(`
      INSERT OR IGNORE INTO sync_mutations (mutation_id, user_id, entity_type, entity_id, action, response_json, created_at)
      VALUES (?, ?, 'inspection', ?, 'update', ?, ?)
    `).run(clientMutationId, req.user!.id, row.id, JSON.stringify(payload), now);
  }
  res.json(payload);
});

apiRouter.post('/inspections/:id/photos', requireAuth, (req: AuthenticatedRequest, res) => {
  const { dataUrl, category, caption, capturedAt, originalName, clientPhotoId, clientMutationId } = req.body ?? {};

  if (typeof clientMutationId === 'string' && clientMutationId) {
    const existingMut = db
      .prepare('SELECT response_json FROM sync_mutations WHERE mutation_id = ? AND user_id = ?')
      .get(clientMutationId, req.user!.id) as { response_json: string } | undefined;
    if (existingMut) {
      res.status(200).json(JSON.parse(existingMut.response_json));
      return;
    }
  }

  const row = db.prepare('SELECT * FROM inspections WHERE id = ?').get(req.params.id) as any;
  if (!row) {
    res.status(404).json({ error: 'Ficha não encontrada.' });
    return;
  }
  if (!['rascunho', 'em_preenchimento', 'devolvida'].includes(row.status)) {
    res.status(409).json({ error: 'Não é possível adicionar fotografias após a submissão ou aprovação.' });
    return;
  }
  if (row.technician_id !== req.user!.id && req.user!.role !== 'admin') {
    res.status(403).json({ error: 'Sem permissão para anexar fotografias a esta ficha.' });
    return;
  }

  const validCategories: PhotoCategory[] = [
    'fachada_frontal',
    'fachada_traseira',
    'lateral_direita',
    'lateral_esquerda',
    'condicoes_terreno',
    'zonas_dificil_acesso',
    'outros',
  ];
  if (!dataUrl || !validCategories.includes(category)) {
    res.status(400).json({ error: 'Fotografia e categoria válida são obrigatórias.' });
    return;
  }

  let saved;
  try {
    saved = saveBase64ImageFile({
      dataUrl,
      ownerId: req.user!.id,
      category: 'inspection_photo',
      originalName: String(originalName ?? `${category}.jpg`),
    });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
    return;
  }

  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const photoId = typeof clientPhotoId === 'string' && uuidRegex.test(clientPhotoId) ? clientPhotoId : crypto.randomUUID();
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO inspection_photos (id, inspection_id, file_id, category, caption, captured_at, created_by, is_deleted, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)
  `).run(
    photoId,
    row.id,
    saved.fileId,
    category,
    String(caption ?? '').trim(),
    typeof capturedAt === 'string' && capturedAt ? capturedAt : now,
    req.user!.id,
    now
  );

  writeAuditLog({
    userId: req.user!.id,
    userName: req.user!.full_name,
    action: 'ADD_INSPECTION_PHOTO',
    entityType: 'inspection',
    entityId: row.id,
    details: `Fotografia adicionada (${category}) à ficha ${row.inspection_number}.`,
  });

  const updated = db.prepare('SELECT * FROM inspections WHERE id = ?').get(row.id);
  const payload = { inspection: hydrateInspection(updated) };
  if (typeof clientMutationId === 'string' && clientMutationId) {
    db.prepare(`
      INSERT OR IGNORE INTO sync_mutations (mutation_id, user_id, entity_type, entity_id, action, response_json, created_at)
      VALUES (?, ?, 'inspection_photo', ?, 'create', ?, ?)
    `).run(clientMutationId, req.user!.id, photoId, JSON.stringify(payload), now);
  }
  res.status(201).json(payload);
});

apiRouter.patch('/inspections/:id/photos/:photoId', requireAuth, (req: AuthenticatedRequest, res) => {
  const { caption, category, remove, clientMutationId } = req.body ?? {};

  if (typeof clientMutationId === 'string' && clientMutationId) {
    const existingMut = db
      .prepare('SELECT response_json FROM sync_mutations WHERE mutation_id = ? AND user_id = ?')
      .get(clientMutationId, req.user!.id) as { response_json: string } | undefined;
    if (existingMut) {
      res.status(200).json(JSON.parse(existingMut.response_json));
      return;
    }
  }

  const row = db.prepare('SELECT * FROM inspections WHERE id = ?').get(req.params.id) as any;
  if (!row) {
    res.status(404).json({ error: 'Ficha não encontrada.' });
    return;
  }
  if (!['rascunho', 'em_preenchimento', 'devolvida'].includes(row.status)) {
    res.status(409).json({
      error: 'As fotografias não podem ser alteradas após a submissão.',
      code: 'SYNC_CONFLICT',
      serverInspection: hydrateInspection(row),
    });
    return;
  }
  if (row.technician_id !== req.user!.id && req.user!.role !== 'admin') {
    res.status(403).json({ error: 'Sem permissão.' });
    return;
  }

  const photo = db
    .prepare('SELECT * FROM inspection_photos WHERE id = ? AND inspection_id = ?')
    .get(req.params.photoId, row.id) as any;
  if (!photo) {
    res.status(404).json({ error: 'Fotografia não encontrada.' });
    return;
  }

  const now = new Date().toISOString();
  if (remove) {
    // Soft-delete preserves the original file in `files` and logs the change
    db.prepare('UPDATE inspection_photos SET is_deleted = 1, deleted_at = ? WHERE id = ?').run(now, photo.id);
    writeAuditLog({
      userId: req.user!.id,
      userName: req.user!.full_name,
      action: 'REMOVE_INSPECTION_PHOTO',
      entityType: 'inspection',
      entityId: row.id,
      details: `Fotografia ${photo.id} removida da ficha ${row.inspection_number} (ficheiro original preservado).`,
    });
  } else {
    db.prepare('UPDATE inspection_photos SET caption = ?, category = ? WHERE id = ?').run(
      caption !== undefined ? String(caption).trim() : photo.caption,
      category ?? photo.category,
      photo.id
    );
    writeAuditLog({
      userId: req.user!.id,
      userName: req.user!.full_name,
      action: 'UPDATE_INSPECTION_PHOTO',
      entityType: 'inspection',
      entityId: row.id,
      details: `Legenda/categoria da fotografia ${photo.id} actualizada na ficha ${row.inspection_number}.`,
    });
  }

  db.prepare('UPDATE inspections SET updated_at = ? WHERE id = ?').run(now, row.id);
  const updated = db.prepare('SELECT * FROM inspections WHERE id = ?').get(row.id);
  const payload = { inspection: hydrateInspection(updated) };
  if (typeof clientMutationId === 'string' && clientMutationId) {
    db.prepare(`
      INSERT OR IGNORE INTO sync_mutations (mutation_id, user_id, entity_type, entity_id, action, response_json, created_at)
      VALUES (?, ?, 'inspection_photo', ?, 'update', ?, ?)
    `).run(clientMutationId, req.user!.id, photo.id, JSON.stringify(payload), now);
  }
  res.json(payload);
});

apiRouter.post('/inspections/:id/submit', requireAuth, requirePermission('can_submit_inspection'), (req: AuthenticatedRequest, res) => {
  const { baseUpdatedAt, baseVersion, clientMutationId } = req.body ?? {};

  if (typeof clientMutationId === 'string' && clientMutationId) {
    const existingMut = db
      .prepare('SELECT response_json FROM sync_mutations WHERE mutation_id = ? AND user_id = ?')
      .get(clientMutationId, req.user!.id) as { response_json: string } | undefined;
    if (existingMut) {
      res.status(200).json(JSON.parse(existingMut.response_json));
      return;
    }
  }

  const row = db.prepare('SELECT * FROM inspections WHERE id = ?').get(req.params.id) as any;
  if (!row) {
    res.status(404).json({ error: 'Ficha não encontrada.' });
    return;
  }
  if (!['rascunho', 'em_preenchimento', 'devolvida'].includes(row.status)) {
    res.status(409).json({
      error: 'Esta ficha já foi submetida.',
      code: 'SYNC_CONFLICT',
      serverInspection: hydrateInspection(row),
    });
    return;
  }
  if (row.technician_id !== req.user!.id && req.user!.role !== 'admin') {
    res.status(403).json({ error: 'Apenas o técnico titular pode submeter a ficha.' });
    return;
  }

  if (
    (typeof baseUpdatedAt === 'string' && baseUpdatedAt && row.updated_at > baseUpdatedAt) ||
    (typeof baseVersion === 'number' && row.version > baseVersion)
  ) {
    res.status(409).json({
      error: 'Conflito de versão detectado antes da submissão: existe uma actualização mais recente no servidor.',
      code: 'SYNC_CONFLICT',
      serverInspection: hydrateInspection(row),
    });
    return;
  }

  const d = JSON.parse(row.data_json) as InspectionFormData;
  const missing: string[] = [];
  if (!d.sec1?.houseNumber?.trim()) missing.push('Número da casa (Secção 1)');
  if (!d.sec1?.street?.trim()) missing.push('Rua / Avenida (Secção 1)');
  if (!d.sec1?.inspectionDate?.trim()) missing.push('Data da vistoria (Secção 1)');
  if (!d.sec2?.residenceType?.trim()) missing.push('Tipo de residência (Secção 2)');
  if (!d.sec2?.floors?.trim()) missing.push('Número de pisos (Secção 2)');
  if (!d.sec2?.paintAreaSqm?.trim()) missing.push('Área de pintura em m² (Secção 2)');
  if (!d.sec3?.generalState?.trim()) missing.push('Estado geral da pintura (Secção 3)');
  if (!d.sec4?.assemblySpace?.trim()) missing.push('Espaço para montagem de andaimes (Secção 4)');
  if (!d.sec4?.residenceAccess?.trim()) missing.push('Acesso à residência (Secção 4)');
  if (!d.sec4?.scaffoldNeeded?.trim()) missing.push('Necessidade de andaimes (Secção 4)');
  if (!d.sec5?.slope?.trim()) missing.push('Inclinação do terreno (Secção 5)');
  if (!d.sec5?.stability?.trim()) missing.push('Estabilidade do solo (Secção 5)');
  if (!d.sec7?.workerRisks?.trim()) missing.push('Riscos identificados para os trabalhadores (Secção 7)');
  if (d.sec7?.workerRisks === 'Sim' && !d.sec7?.riskDescription?.trim()) {
    missing.push('Descrição obrigatória dos riscos identificados (Secção 7)');
  }
  if (!d.sec9?.conclusions || d.sec9.conclusions.length === 0) {
    missing.push('Conclusão da vistoria (Secção 9)');
  }
  if (!row.signature_id && !row.manual_signature_file_id) {
    missing.push('Assinatura do técnico responsável');
  }

  if (missing.length > 0) {
    res.status(400).json({
      error: `Campos obrigatórios em falta: ${missing.join('; ')}.`,
      missingFields: missing,
    });
    return;
  }

  const nextStatus: InspectionStatus = row.status === 'devolvida' ? 'reapresentada' : 'submetida';
  const now = new Date().toISOString();

  db.prepare(`UPDATE inspections SET status = ?, submitted_at = ?, updated_at = ? WHERE id = ?`).run(
    nextStatus,
    now,
    now,
    row.id
  );

  db.prepare(`
    INSERT INTO inspection_versions (id, inspection_id, version, snapshot_json, change_reason, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    crypto.randomUUID(),
    row.id,
    row.version,
    row.data_json,
    nextStatus === 'reapresentada' ? 'Reapresentação após correcção' : 'Submissão formal para aprovação',
    req.user!.id,
    now
  );

  notifyAdminsAndSupervisors({
    title: nextStatus === 'reapresentada' ? 'Ficha reapresentada' : 'Nova ficha submetida',
    message: `${req.user!.full_name} submeteu a ficha ${row.inspection_number} (Casa ${row.house_number}).`,
    entityType: 'inspection',
    entityId: row.id,
    excludeUserId: req.user!.id,
  });

  writeAuditLog({
    userId: req.user!.id,
    userName: req.user!.full_name,
    action: nextStatus === 'reapresentada' ? 'RESUBMIT_INSPECTION' : 'SUBMIT_INSPECTION',
    entityType: 'inspection',
    entityId: row.id,
    details: `Ficha ${row.inspection_number} submetida (${nextStatus}).`,
  });

  const updated = db.prepare('SELECT * FROM inspections WHERE id = ?').get(row.id);
  const payload = { inspection: hydrateInspection(updated) };
  if (typeof clientMutationId === 'string' && clientMutationId) {
    db.prepare(`
      INSERT OR IGNORE INTO sync_mutations (mutation_id, user_id, entity_type, entity_id, action, response_json, created_at)
      VALUES (?, ?, 'inspection', ?, 'submit', ?, ?)
    `).run(clientMutationId, req.user!.id, row.id, JSON.stringify(payload), now);
  }
  res.json(payload);
});

apiRouter.post('/inspections/:id/review', requireAuth, (req: AuthenticatedRequest, res) => {
  const row = db.prepare('SELECT * FROM inspections WHERE id = ?').get(req.params.id) as any;
  if (!row) {
    res.status(404).json({ error: 'Ficha não encontrada.' });
    return;
  }

  const { action, reviewNote } = req.body ?? {};
  const user = req.user!;

  if (user.role === 'tecnico') {
    res.status(403).json({ error: 'Técnicos não têm permissão para validar ou aprovar fichas.' });
    return;
  }

  if (action === 'approve' && row.technician_id === user.id && user.role !== 'admin') {
    res.status(403).json({ error: 'Não pode aprovar uma ficha criada por si mesmo.' });
    return;
  }

  const now = new Date().toISOString();
  let nextStatus: InspectionStatus = row.status;
  let stampId = row.stamp_id;
  let stampAppliedAt = row.stamp_applied_at;
  let approvedAt = row.approved_at;
  let approvedBy = row.approved_by;

  if (action === 'start_review') {
    if (!user.permissions.can_review_inspection && user.role !== 'admin') {
      res.status(403).json({ error: 'Sem permissão para analisar fichas.' });
      return;
    }
    if (!['submetida', 'reapresentada'].includes(row.status)) {
      res.status(409).json({ error: 'Apenas fichas submetidas ou reapresentadas podem entrar em análise.' });
      return;
    }
    nextStatus = 'em_analise';
  } else if (action === 'return') {
    if (!user.permissions.can_review_inspection && user.role !== 'admin') {
      res.status(403).json({ error: 'Sem permissão para devolver fichas.' });
      return;
    }
    if (!['submetida', 'em_analise', 'reapresentada'].includes(row.status)) {
      res.status(409).json({ error: 'Estado inválido para devolução.' });
      return;
    }
    if (!reviewNote || String(reviewNote).trim().length < 3) {
      res.status(400).json({ error: 'Indique a justificação para devolução ao técnico.' });
      return;
    }
    nextStatus = 'devolvida';
  } else if (action === 'forward_admin') {
    if (!user.permissions.can_forward_to_admin && user.role !== 'admin') {
      res.status(403).json({ error: 'Sem permissão para encaminhar para aprovação administrativa.' });
      return;
    }
    nextStatus = 'em_analise';
    notifyAdminsAndSupervisors({
      title: 'Ficha encaminhada para aprovação final',
      message: `${user.full_name} encaminhou a ficha ${row.inspection_number} para aprovação administrativa final.`,
      entityType: 'inspection',
      entityId: row.id,
      excludeUserId: user.id,
    });
  } else if (action === 'approve') {
    if (!user.permissions.can_approve_inspection && user.role !== 'admin') {
      res.status(403).json({ error: 'Sem permissão para aprovar fichas.' });
      return;
    }
    if (!['submetida', 'em_analise', 'reapresentada'].includes(row.status)) {
      res.status(409).json({ error: 'A ficha precisa de estar submetida ou em análise para ser aprovada.' });
      return;
    }
    nextStatus = 'aprovada';
    approvedAt = now;
    approvedBy = user.id;

    // Attach active approved institutional stamp automatically
    const activeStamp = db
      .prepare(`SELECT id FROM stamps WHERE status = 'approved' ORDER BY version DESC LIMIT 1`)
      .get() as { id: string } | undefined;
    if (activeStamp) {
      stampId = activeStamp.id;
      stampAppliedAt = now;
    }
  } else if (action === 'reject') {
    if (!user.permissions.can_reject_inspection && user.role !== 'admin') {
      res.status(403).json({ error: 'Sem permissão para rejeitar fichas.' });
      return;
    }
    if (!reviewNote || String(reviewNote).trim().length < 3) {
      res.status(400).json({ error: 'Indique o motivo da rejeição.' });
      return;
    }
    nextStatus = 'rejeitada';
  } else if (action === 'archive') {
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Apenas o administrador pode arquivar fichas.' });
      return;
    }
    if (row.status !== 'aprovada') {
      res.status(409).json({ error: 'Apenas fichas aprovadas podem ser arquivadas.' });
      return;
    }
    nextStatus = 'arquivada';
  } else {
    res.status(400).json({ error: 'Acção de validação inválida.' });
    return;
  }

  db.prepare(`
    UPDATE inspections
    SET status = ?, reviewer_id = ?, review_note = ?, stamp_id = ?, stamp_applied_at = ?,
        approved_at = ?, approved_by = ?, updated_at = ?
    WHERE id = ?
  `).run(
    nextStatus,
    user.id,
    reviewNote !== undefined ? String(reviewNote).trim() : row.review_note,
    stampId,
    stampAppliedAt,
    approvedAt,
    approvedBy,
    now,
    row.id
  );

  if (nextStatus === 'aprovada') {
    db.prepare(`
      INSERT INTO inspection_versions (id, inspection_id, version, snapshot_json, change_reason, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(crypto.randomUUID(), row.id, row.version, row.data_json, 'Aprovação oficial da ficha', user.id, now);
  }

  createNotification({
    userId: row.technician_id,
    title: `Ficha ${row.inspection_number}: ${nextStatus.toUpperCase()}`,
    message:
      nextStatus === 'aprovada'
        ? `A sua ficha foi aprovada por ${user.full_name} e está pronta para emissão em PDF.`
        : nextStatus === 'devolvida'
        ? `A sua ficha foi devolvida para correcção: ${reviewNote}`
        : `Estado actualizado para ${nextStatus} por ${user.full_name}.`,
    entityType: 'inspection',
    entityId: row.id,
  });

  writeAuditLog({
    userId: user.id,
    userName: user.full_name,
    action: `REVIEW_${String(action).toUpperCase()}`,
    entityType: 'inspection',
    entityId: row.id,
    details: `Ficha ${row.inspection_number} -> ${nextStatus}. ${reviewNote ? `Nota: ${reviewNote}` : ''}`.trim(),
  });

  const updated = db.prepare('SELECT * FROM inspections WHERE id = ?').get(row.id);
  res.json({ inspection: hydrateInspection(updated) });
});

apiRouter.post('/inspections/:id/new-version', requireAuth, (req: AuthenticatedRequest, res) => {
  const row = db.prepare('SELECT * FROM inspections WHERE id = ?').get(req.params.id) as any;
  if (!row) {
    res.status(404).json({ error: 'Ficha não encontrada.' });
    return;
  }
  if (!['aprovada', 'arquivada', 'rejeitada'].includes(row.status)) {
    res.status(409).json({ error: 'Apenas fichas finalizadas originam nova versão.' });
    return;
  }
  if (req.user!.role !== 'admin' && row.technician_id !== req.user!.id) {
    res.status(403).json({ error: 'Sem permissão para criar nova versão desta ficha.' });
    return;
  }

  const { reason } = req.body ?? {};
  const nextVersion = Number(row.version) + 1;
  const now = new Date().toISOString();

  db.prepare(`
    UPDATE inspections
    SET version = ?, status = 'em_preenchimento', stamp_id = NULL, stamp_applied_at = NULL,
        approved_at = NULL, approved_by = NULL, review_note = ?, updated_at = ?
    WHERE id = ?
  `).run(nextVersion, String(reason ?? `Nova revisão v${nextVersion}`).trim(), now, row.id);

  db.prepare(`
    INSERT INTO inspection_versions (id, inspection_id, version, snapshot_json, change_reason, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    crypto.randomUUID(),
    row.id,
    nextVersion,
    row.data_json,
    String(reason ?? `Abertura de nova versão v${nextVersion} a partir de documento aprovado`).trim(),
    req.user!.id,
    now
  );

  writeAuditLog({
    userId: req.user!.id,
    userName: req.user!.full_name,
    action: 'NEW_INSPECTION_VERSION',
    entityType: 'inspection',
    entityId: row.id,
    details: `Ficha ${row.inspection_number} avançada para v${nextVersion}. Motivo: ${reason ?? 'Revisão solicitada'}.`,
  });

  const updated = db.prepare('SELECT * FROM inspections WHERE id = ?').get(row.id);
  res.json({ inspection: hydrateInspection(updated) });
});

apiRouter.delete('/inspections/:id', requireAuth, (req: AuthenticatedRequest, res) => {
  const row = db.prepare('SELECT * FROM inspections WHERE id = ?').get(req.params.id) as any;
  if (!row) {
    res.status(404).json({ error: 'Ficha não encontrada.' });
    return;
  }
  // Strict protection against deleting approved/archived/submitted inspections
  if (!['rascunho', 'em_preenchimento'].includes(row.status)) {
    res.status(403).json({ error: 'Protecção documental: fichas submetidas, aprovadas ou arquivadas não podem ser eliminadas.' });
    return;
  }
  if (row.technician_id !== req.user!.id && req.user!.role !== 'admin') {
    res.status(403).json({ error: 'Sem permissão para eliminar este rascunho.' });
    return;
  }

  db.prepare('DELETE FROM inspections WHERE id = ?').run(row.id);
  writeAuditLog({
    userId: req.user!.id,
    userName: req.user!.full_name,
    action: 'DELETE_DRAFT_INSPECTION',
    entityType: 'inspection',
    entityId: row.id,
    details: `Rascunho ${row.inspection_number} eliminado.`,
  });

  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// 8. PUBLIC QR VERIFICATION
// ---------------------------------------------------------------------------

apiRouter.get('/verify/:code', (req, res) => {
  const code = String(req.params.code).trim().toUpperCase();
  const row = db.prepare('SELECT * FROM inspections WHERE verification_code = ?').get(code) as any;
  if (!row) {
    res.status(404).json({ error: 'Código de verificação documental não encontrado.' });
    return;
  }

  const stamp = row.stamp_id
    ? (db.prepare('SELECT version, entity_name FROM stamps WHERE id = ?').get(row.stamp_id) as any)
    : null;
  const approver = row.approved_by
    ? (db.prepare('SELECT full_name FROM users WHERE id = ?').get(row.approved_by) as any)
    : null;

  res.json({
    valid: ['aprovada', 'arquivada'].includes(row.status),
    inspection_number: row.inspection_number,
    condominium: row.condominium,
    house_number: row.house_number,
    street: row.street,
    inspection_date: row.inspection_date,
    technician_name: row.technician_name,
    status: row.status,
    version: row.version,
    approved_at: row.approved_at,
    approved_by_name: approver?.full_name ?? null,
    stamp_entity: stamp?.entity_name ?? null,
    stamp_version: stamp?.version ?? null,
    verification_code: row.verification_code,
  });
});

// ---------------------------------------------------------------------------
// 9. DASHBOARD, NOTIFICATIONS, AUDIT & BACKUP
// ---------------------------------------------------------------------------

apiRouter.get('/dashboard/stats', requireAuth, (req: AuthenticatedRequest, res) => {
  const user = req.user!;
  if (user.role === 'tecnico') {
    const counts = db
      .prepare(`
        SELECT
          COUNT(*) as totalMine,
          SUM(CASE WHEN status IN ('rascunho', 'em_preenchimento') THEN 1 ELSE 0 END) as drafts,
          SUM(CASE WHEN status IN ('submetida', 'em_analise', 'reapresentada') THEN 1 ELSE 0 END) as submitted,
          SUM(CASE WHEN status = 'devolvida' THEN 1 ELSE 0 END) as returned,
          SUM(CASE WHEN status IN ('aprovada', 'arquivada') THEN 1 ELSE 0 END) as approved
        FROM inspections WHERE technician_id = ?
      `)
      .get(user.id) as any;
    res.json({ role: user.role, stats: counts });
    return;
  }

  const counts = db
    .prepare(`
      SELECT
        COUNT(*) as totalInspections,
        SUM(CASE WHEN status IN ('rascunho', 'em_preenchimento') THEN 1 ELSE 0 END) as inProgress,
        SUM(CASE WHEN status IN ('submetida', 'reapresentada') THEN 1 ELSE 0 END) as submitted,
        SUM(CASE WHEN status IN ('submetida', 'em_analise', 'reapresentada') THEN 1 ELSE 0 END) as pendingApproval,
        SUM(CASE WHEN status IN ('aprovada', 'arquivada') THEN 1 ELSE 0 END) as approved,
        SUM(CASE WHEN status = 'devolvida' THEN 1 ELSE 0 END) as returned
      FROM inspections
    `)
    .get() as any;

  const activeUsers = db.prepare(`SELECT COUNT(*) as cnt FROM users WHERE status = 'active'`).get() as { cnt: number };
  const pendingSignatures = db.prepare(`SELECT COUNT(*) as cnt FROM signatures WHERE status = 'pending'`).get() as { cnt: number };

  res.json({
    role: user.role,
    stats: {
      ...counts,
      activeEmployees: activeUsers.cnt,
      pendingSignatures: pendingSignatures.cnt,
    },
  });
});

apiRouter.get('/notifications', requireAuth, (req: AuthenticatedRequest, res) => {
  const rows = db
    .prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 40')
    .all(req.user!.id) as any[];
  res.json({
    notifications: rows.map((r) => ({
      ...r,
      is_read: Boolean(r.is_read),
    })),
  });
});

apiRouter.patch('/notifications/:id/read', requireAuth, (req: AuthenticatedRequest, res) => {
  db.prepare('UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?').run(req.params.id, req.user!.id);
  res.json({ ok: true });
});

apiRouter.post('/notifications/read-all', requireAuth, (req: AuthenticatedRequest, res) => {
  db.prepare('UPDATE notifications SET is_read = 1 WHERE user_id = ?').run(req.user!.id);
  res.json({ ok: true });
});

apiRouter.get('/audit-logs', requireAuth, (req: AuthenticatedRequest, res) => {
  const isPrivileged = req.user!.role === 'admin' || req.user!.role === 'supervisor';
  const rows = isPrivileged
    ? db.prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 200').all()
    : db.prepare('SELECT * FROM audit_logs WHERE user_id = ? ORDER BY created_at DESC LIMIT 100').all(req.user!.id);
  res.json({ logs: rows });
});

apiRouter.post('/sync/log', requireAuth, (req: AuthenticatedRequest, res) => {
  const { action, entityId, details } = req.body ?? {};
  const allowedActions = ['SYNC_COMPLETED', 'SYNC_CONFLICT_DETECTED', 'SYNC_CONFLICT_RESOLVED', 'SYNC_FAILED'];
  const cleanAction = allowedActions.includes(String(action)) ? String(action) : 'SYNC_COMPLETED';
  writeAuditLog({
    userId: req.user!.id,
    userName: req.user!.full_name,
    action: cleanAction,
    entityType: 'sync',
    entityId: String(entityId ?? 'batch').slice(0, 64),
    details: String(details ?? 'Sincronização offline/online executada.').slice(0, 500),
  });
  res.json({ ok: true });
});

apiRouter.get('/admin/backup', requireAuth, requireRole(['admin']), (req: AuthenticatedRequest, res) => {
  const users = db
    .prepare('SELECT id, full_name, email, role, job_title, department, phone, status, permissions_json, created_at, updated_at FROM users')
    .all();
  const templates = db.prepare('SELECT * FROM templates').all();
  const stamps = db.prepare('SELECT * FROM stamps').all();
  const signatures = db.prepare('SELECT * FROM signatures').all();
  const inspections = db.prepare('SELECT * FROM inspections').all();
  const inspectionPhotos = db.prepare('SELECT * FROM inspection_photos').all();
  const inspectionVersions = db.prepare('SELECT * FROM inspection_versions').all();
  const auditLogs = db.prepare('SELECT * FROM audit_logs').all();

  writeAuditLog({
    userId: req.user!.id,
    userName: req.user!.full_name,
    action: 'EXPORT_BACKUP',
    entityType: 'system',
    entityId: 'backup',
    details: 'Cópia de segurança exportada em formato JSON.',
  });

  res.json({
    exportedAt: new Date().toISOString(),
    exportedBy: req.user!.full_name,
    data: {
      users,
      templates,
      stamps,
      signatures,
      inspections,
      inspectionPhotos,
      inspectionVersions,
      auditLogs,
    },
  });
});

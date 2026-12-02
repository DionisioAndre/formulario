export type UserRole = 'admin' | 'tecnico' | 'supervisor';
export type UserStatus = 'active' | 'suspended' | 'inactive';

export interface UserPermissions {
  can_create_inspection: boolean;
  can_submit_inspection: boolean;
  can_use_saved_signature: boolean;
  can_draw_signature: boolean;
  can_review_inspection: boolean;
  can_approve_inspection: boolean;
  can_reject_inspection: boolean;
  can_forward_to_admin: boolean;
  can_manage_users: boolean;
  can_manage_stamps: boolean;
  can_manage_templates: boolean;
  can_export_pdf: boolean;
}

export interface UserRecord {
  id: string;
  full_name: string;
  email: string;
  role: UserRole;
  job_title: string;
  department: string;
  phone: string;
  photo_file_id: string | null;
  status: UserStatus;
  permissions: UserPermissions;
  password_reset_requested: boolean;
  password_reset_requested_at: string | null;
  created_at: string;
  updated_at: string;
}

export type InspectionStatus =
  | 'rascunho'
  | 'em_preenchimento'
  | 'submetida'
  | 'em_analise'
  | 'devolvida'
  | 'reapresentada'
  | 'aprovada'
  | 'rejeitada'
  | 'arquivada';

export type PaintRating = 'Bom' | 'Razoável' | 'Mau' | '';

export interface InspectionFormData {
  sec1: {
    houseNumber: string;
    street: string;
    inspectionDate: string;
    technicianName: string;
    condominium: string;
  };
  sec2: {
    residenceType: string;
    residenceTypeOther: string;
    floors: string;
    approxHeightM: string;
    facadesCount: string;
    paintAreaSqm: string;
  };
  sec3: {
    elements: {
      pintura_fachadas: PaintRating;
      paredes_exteriores: PaintRating;
      muros_exteriores: PaintRating;
      colunas_pilares: PaintRating;
      beirais_platibandas: PaintRating;
      portoes_grades: PaintRating;
    };
    problems: string[];
    problemsOther: string;
    generalState: string;
  };
  sec4: {
    assemblySpace: string;
    residenceAccess: string;
    accessTypes: string[];
    obstacles: string[];
    obstaclesOther: string;
    scaffoldNeeded: string;
    equipmentNeeded: string[];
    equipmentOther: string;
    accessNotes: string;
  };
  sec5: {
    slope: string;
    surfaceType: string[];
    surfaceOther: string;
    stability: string;
    terrainUneven: string;
    waterAccumulation: string;
    levelingNeeded: string;
    terrainNotes: string;
  };
  sec6: {
    complementaryWorks: string[];
    complementaryOther: string;
  };
  sec7: {
    storageSpace: string;
    waterAccess: string;
    electricAccess: string;
    supportParking: string;
    workerRisks: string;
    riskDescription: string;
  };
  sec8: {
    generalObservations: string;
  };
  sec9: {
    conclusions: string[];
  };
  customSections?: Record<string, string>;
}

export type PhotoCategory =
  | 'fachada_frontal'
  | 'fachada_traseira'
  | 'lateral_direita'
  | 'lateral_esquerda'
  | 'condicoes_terreno'
  | 'zonas_dificil_acesso'
  | 'outros';

export interface InspectionPhotoRecord {
  id: string;
  inspection_id: string;
  file_id: string;
  category: PhotoCategory;
  caption: string;
  captured_at: string;
  created_by: string;
  is_deleted: boolean;
  created_at: string;
}

export interface SignatureAnalysis {
  hasVisibleSignature: boolean;
  inkCoveragePct: number;
  width: number;
  height: number;
  sharpnessScore: number;
  isBlurry: boolean;
  isLowResolution: boolean;
  backgroundUniformityPct: number;
  hasTransparency: boolean;
  edgeClipped: boolean;
  similarityScore: number | null;
  warnings: string[];
}

export type SignatureStatus = 'pending' | 'approved' | 'rejected' | 'suspended' | 'revoked';

export interface SignatureRecord {
  id: string;
  user_id: string;
  user_name?: string;
  user_role?: UserRole;
  user_department?: string;
  file_id: string;
  source_type: 'upload' | 'canvas';
  status: SignatureStatus;
  analysis: SignatureAnalysis;
  user_confirmed: boolean;
  reviewed_by: string | null;
  review_note: string | null;
  reviewed_at: string | null;
  created_at: string;
}

export type StampStatus = 'pending' | 'approved' | 'suspended' | 'archived';

export interface StampRecord {
  id: string;
  version: number;
  entity_name: string;
  usage_scope: string;
  file_id: string;
  status: StampStatus;
  created_by: string;
  approved_by: string | null;
  approved_at: string | null;
  created_at: string;
}

export interface TemplateSectionDef {
  id: string;
  title: string;
  description: string;
  isCore?: boolean;
}

export interface TemplateRecord {
  id: string;
  code: string;
  title: string;
  condominium: string;
  description: string;
  sections: TemplateSectionDef[];
  is_active: boolean;
  created_by: string;
  created_at: string;
}

export interface InspectionVersionRecord {
  id: string;
  inspection_id: string;
  version: number;
  change_reason: string;
  created_by: string;
  created_by_name?: string;
  created_at: string;
}

export interface InspectionRecord {
  id: string;
  inspection_number: string;
  template_id: string;
  template_title?: string;
  condominium: string;
  house_number: string;
  street: string;
  inspection_date: string;
  technician_id: string;
  technician_name: string;
  status: InspectionStatus;
  version: number;
  parent_inspection_id: string | null;
  data: InspectionFormData;
  signature_id: string | null;
  signature_file_id?: string | null;
  manual_signature_file_id: string | null;
  signature_applied_at: string | null;
  stamp_id: string | null;
  stamp_file_id?: string | null;
  stamp_version?: number | null;
  stamp_entity?: string | null;
  stamp_applied_at: string | null;
  reviewer_id: string | null;
  reviewer_name?: string | null;
  review_note: string | null;
  submitted_at: string | null;
  approved_at: string | null;
  approved_by: string | null;
  approved_by_name?: string | null;
  verification_code: string;
  photos?: InspectionPhotoRecord[];
  versions?: InspectionVersionRecord[];
  created_at: string;
  updated_at: string;
  _syncState?: RecordSyncState;
  _localUpdatedAt?: string;
  _serverUpdatedAt?: string;
  _syncError?: string | null;
  _conflictServerInspection?: InspectionRecord | null;
}

export type SyncEngineVisualStatus = 'online' | 'offline' | 'pending' | 'syncing' | 'synced' | 'error';

export type RecordSyncState = 'synced' | 'pending' | 'syncing' | 'error' | 'conflict';

export type SyncMutationType =
  | 'create_inspection'
  | 'update_inspection'
  | 'add_photo'
  | 'update_photo'
  | 'remove_photo'
  | 'submit_inspection';

export interface SyncQueueItem {
  id: string;
  userId: string;
  inspectionId: string;
  mutationType: SyncMutationType;
  payload: any;
  baseUpdatedAt: string | null;
  baseVersion: number | null;
  status: 'pending' | 'syncing' | 'error' | 'conflict';
  attempts: number;
  lastError: string | null;
  serverInspection?: InspectionRecord | null;
  createdAt: string;
  updatedAt: string;
}

export interface SyncHistoryEntry {
  id: string;
  userId: string;
  timestamp: string;
  action: 'SYNC_SUCCESS' | 'SYNC_ERROR' | 'CONFLICT_DETECTED' | 'CONFLICT_RESOLVED' | 'OFFLINE_QUEUED';
  inspectionId?: string;
  inspectionNumber?: string;
  details: string;
}

export interface NotificationRecord {
  id: string;
  user_id: string;
  title: string;
  message: string;
  entity_type: string;
  entity_id: string;
  is_read: boolean;
  created_at: string;
}

export interface AuditLogRecord {
  id: string;
  user_id: string | null;
  user_name: string;
  action: string;
  entity_type: string;
  entity_id: string;
  details: string;
  created_at: string;
}

export const ROLE_LABELS: Record<UserRole, string> = {
  admin: 'Administrador',
  tecnico: 'Técnico / Funcionário',
  supervisor: 'Supervisor / Validador',
};

export const STATUS_LABELS: Record<InspectionStatus, string> = {
  rascunho: 'Rascunho',
  em_preenchimento: 'Em preenchimento',
  submetida: 'Submetida',
  em_analise: 'Em análise',
  devolvida: 'Devolvida para correcção',
  reapresentada: 'Reapresentada',
  aprovada: 'Aprovada',
  rejeitada: 'Rejeitada',
  arquivada: 'Arquivada',
};

export const PHOTO_CATEGORY_LABELS: Record<PhotoCategory, string> = {
  fachada_frontal: 'Fachada frontal',
  fachada_traseira: 'Fachada traseira',
  lateral_direita: 'Lateral direita',
  lateral_esquerda: 'Lateral esquerda',
  condicoes_terreno: 'Condições do terreno',
  zonas_dificil_acesso: 'Zonas de difícil acesso',
  outros: 'Outros',
};

export const DEFAULT_PERMISSIONS: Record<UserRole, UserPermissions> = {
  admin: {
    can_create_inspection: true,
    can_submit_inspection: true,
    can_use_saved_signature: true,
    can_draw_signature: true,
    can_review_inspection: true,
    can_approve_inspection: true,
    can_reject_inspection: true,
    can_forward_to_admin: true,
    can_manage_users: true,
    can_manage_stamps: true,
    can_manage_templates: true,
    can_export_pdf: true,
  },
  tecnico: {
    can_create_inspection: true,
    can_submit_inspection: true,
    can_use_saved_signature: true,
    can_draw_signature: true,
    can_review_inspection: false,
    can_approve_inspection: false,
    can_reject_inspection: false,
    can_forward_to_admin: false,
    can_manage_users: false,
    can_manage_stamps: false,
    can_manage_templates: false,
    can_export_pdf: true,
  },
  supervisor: {
    can_create_inspection: false,
    can_submit_inspection: false,
    can_use_saved_signature: true,
    can_draw_signature: true,
    can_review_inspection: true,
    can_approve_inspection: true,
    can_reject_inspection: true,
    can_forward_to_admin: true,
    can_manage_users: false,
    can_manage_stamps: false,
    can_manage_templates: false,
    can_export_pdf: true,
  },
};

export function createEmptyInspectionData(technicianName = '', condominium = 'Condomínio Kizomba'): InspectionFormData {
  const today = new Date().toISOString().slice(0, 10);
  return {
    sec1: {
      houseNumber: '',
      street: '',
      inspectionDate: today,
      technicianName,
      condominium,
    },
    sec2: {
      residenceType: '',
      residenceTypeOther: '',
      floors: '',
      approxHeightM: '',
      facadesCount: '',
      paintAreaSqm: '',
    },
    sec3: {
      elements: {
        pintura_fachadas: '',
        paredes_exteriores: '',
        muros_exteriores: '',
        colunas_pilares: '',
        beirais_platibandas: '',
        portoes_grades: '',
      },
      problems: [],
      problemsOther: '',
      generalState: '',
    },
    sec4: {
      assemblySpace: '',
      residenceAccess: '',
      accessTypes: [],
      obstacles: [],
      obstaclesOther: '',
      scaffoldNeeded: '',
      equipmentNeeded: [],
      equipmentOther: '',
      accessNotes: '',
    },
    sec5: {
      slope: '',
      surfaceType: [],
      surfaceOther: '',
      stability: '',
      terrainUneven: '',
      waterAccumulation: '',
      levelingNeeded: '',
      terrainNotes: '',
    },
    sec6: {
      complementaryWorks: [],
      complementaryOther: '',
    },
    sec7: {
      storageSpace: '',
      waterAccess: '',
      electricAccess: '',
      supportParking: '',
      workerRisks: '',
      riskDescription: '',
    },
    sec8: {
      generalObservations: '',
    },
    sec9: {
      conclusions: [],
    },
    customSections: {},
  };
}

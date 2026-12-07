export enum AdminPanelRole {
  REVISTORIA = 'REVISTORIA',
  EVENTOS = 'EVENTOS',
  MARKETING = 'MARKETING',
  COBRANCA = 'COBRANCA',
  /** Consulta das indicações de novos clientes (docs/INDICACAO.md). */
  INDICACAO = 'INDICACAO',
  ADMIN = 'ADMIN',
}

export const ALL_ADMIN_PANEL_ROLES: AdminPanelRole[] = [
  AdminPanelRole.REVISTORIA,
  AdminPanelRole.EVENTOS,
  AdminPanelRole.MARKETING,
  AdminPanelRole.COBRANCA,
  AdminPanelRole.INDICACAO,
  AdminPanelRole.ADMIN,
];

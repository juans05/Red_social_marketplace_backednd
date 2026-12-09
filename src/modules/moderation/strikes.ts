// Constantes de faltas en un archivo aparte: live.service las usa y moderation.service usa LiveService.
// Si vivieran en moderation.service, los dos archivos se importarían en círculo y Nest no podría inyectar LiveService.
export const STRIKES_TO_SUSPEND = 3;
export const STRIKE_WINDOW_DAYS = 90;

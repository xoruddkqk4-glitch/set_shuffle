/**
 * SetShuffle configuration template.
 *
 * Local usage:
 *   Copy this file to `js/config.js` (which is ignored by .gitignore) and fill
 *   in your Google Cloud Console values.
 *
 * GitHub Pages deployment:
 *   `.github/workflows/deploy.yml` generates `js/config.js` automatically from
 *   GitHub Actions Secrets (`GOOGLE_CLIENT_ID`, `GOOGLE_API_KEY`, optional `GOOGLE_APP_ID`).
 *
 * SECURITY: Never put a Client Secret in client-side code.
 */
export const CONFIG = Object.freeze({
  CLIENT_ID: 'YOUR_GOOGLE_OAUTH_CLIENT_ID.apps.googleusercontent.com',
  API_KEY: 'YOUR_GOOGLE_API_KEY',
  APP_ID: '',
  SCOPES: Object.freeze([
    'https://www.googleapis.com/auth/drive.readonly',
    'https://www.googleapis.com/auth/drive.file',
  ]),
  HISTORY_FILENAME: 'play_history.json',
  DB_NAME: 'setshuffle_db',
  DB_VERSION: 1,
});

/**
 * Extracts the numeric Google Cloud project number from an OAuth Web Client ID
 * of the form "<projectNumber>-<random>.apps.googleusercontent.com".
 * @param {string} clientId
 * @returns {string}
 */
export function extractProjectNumber(clientId) {
  if (typeof clientId !== 'string') return '';
  const match = clientId.trim().match(/^(\d+)-/);
  return match ? match[1] : '';
}

/**
 * Returns the effective Google Picker App ID (numeric project number).
 * @param {typeof CONFIG} [config]
 * @returns {string}
 */
export function getEffectiveAppId(config = CONFIG) {
  const explicit = typeof config.APP_ID === 'string' ? config.APP_ID.trim() : '';
  if (explicit) return explicit;
  return extractProjectNumber(config.CLIENT_ID);
}

/**
 * Returns true when required Google Cloud credentials appear configured.
 * @param {typeof CONFIG} [config]
 * @returns {boolean}
 */
export function isConfigReady(config = CONFIG) {
  const clientId = typeof config.CLIENT_ID === 'string' ? config.CLIENT_ID.trim() : '';
  const apiKey = typeof config.API_KEY === 'string' ? config.API_KEY.trim() : '';
  const appId = getEffectiveAppId(config);

  if (!clientId || !apiKey || !appId) return false;
  if (clientId.includes('YOUR_GOOGLE_') || apiKey.includes('YOUR_GOOGLE_')) return false;
  return true;
}

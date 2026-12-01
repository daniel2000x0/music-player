/**
 * Configuración dinámica para poder instalar variantes de la app en el mismo
 * dispositivo sin desinstalar la versión ya publicada.
 *
 * `app.json` sigue siendo la fuente de los valores fijos; este archivo sólo
 * cambia nombre, identificador y esquema de deep link cuando EAS Build define
 * APP_VARIANT (ver `eas.json`). Sin la variable, la configuración es idéntica
 * a la de producción.
 */
const variant = process.env.APP_VARIANT;
const isDevelopment = variant === 'development';
const isPreview = variant === 'preview';
const isVariant = isDevelopment || isPreview;

const suffix = isDevelopment ? '.dev' : isPreview ? '.preview' : '';
const applicationId = `com.abelo.mimusicplayer${suffix}`;

module.exports = ({ config }) => ({
  ...config,
  name: isDevelopment
    ? 'Music (Dev)'
    : isPreview
      ? 'Music (Preview)'
      : config.name,
  // Evita que los links `mimusicplayer://...` abran la APK ya instalada.
  scheme: isVariant ? `${config.scheme}${suffix.replace('.', '-')}` : config.scheme,
  ios: {
    ...config.ios,
    bundleIdentifier: applicationId,
  },
  android: {
    ...config.android,
    package: applicationId,
  },
});

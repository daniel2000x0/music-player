/**
 * Modo de audio y permiso de notificaciones (`audio-mode`).
 *
 * LÓGICA: la configuración nativa comparte la promesa en vuelo y reintenta con
 * backoff 1 s → 3 s registrando cada fallo. En Android el permiso se pide y se
 * refleja en `capabilities`; en iOS no hace falta. El aviso contextual se ofrece
 * una sola vez por sesión y pasa de `info` a `warning` si se deniega.
 */

jest.mock('expo-constants', () => ({
  __esModule: true,
  default: { appOwnership: null, executionEnvironment: 'bare' },
}));

jest.mock('expo-audio', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('@/testing/mocks/expo-audio')
);

jest.mock('react-native', () => ({
  Platform: {
    get OS() {
      return mockPlatformOS;
    },
    get Version() {
      return mockPlatformVersion;
    },
  },
  Linking: { openSettings: jest.fn(async () => undefined) },
  PermissionsAndroid: {
    PERMISSIONS: { POST_NOTIFICATIONS: 'android.permission.POST_NOTIFICATIONS' },
    check: jest.fn(async () => mockNotificationGranted),
  },
}));

jest.mock('@/data/repositories/notification-prompt.repository', () => ({
  notificationPromptRepository: {
    get: jest.fn(async () => mockPromptState),
    set: jest.fn(async (state: 'pending' | 'asked') => {
      mockPromptState = state;
    }),
  },
}));

jest.mock('@/data/repositories/notification-permission.repository', () => ({
  NOTIFICATION_PERMISSION_DEFAULT: { asked: false, canAskAgain: true },
  notificationPermissionRepository: {
    get: jest.fn(async () => ({
      asked: mockPermissionAsked,
      canAskAgain: mockPermissionCanAskAgain,
    })),
    set: jest.fn(async (next: { asked: boolean; canAskAgain: boolean }) => {
      mockPermissionAsked = next.asked;
      mockPermissionCanAskAgain = next.canAskAgain;
    }),
  },
}));

jest.mock('@/services/audio/lock-screen', () => ({
  restoreLockScreenControls: jest.fn(),
}));

jest.mock('@/services/error-log.service', () => ({
  logError: jest.fn(),
  logWarning: jest.fn(),
}));

jest.mock('@/stores/notice.store', () => {
  const state = { push: jest.fn(), dismiss: jest.fn() };
  return {
    useNoticeStore: { getState: jest.fn(() => state) },
    __state: state,
  };
});

type AudioMock = typeof import('@/testing/mocks/expo-audio');
type Mode = typeof import('@/services/audio/audio-mode');
type Capabilities = typeof import('@/services/capabilities');
type ErrorLog = typeof import('@/services/error-log.service');
type PromptRepo = {
  notificationPromptRepository: { get: jest.Mock; set: jest.Mock };
};
type LockScreenMock = { restoreLockScreenControls: jest.Mock };
type NoticeMock = {
  __state: { push: jest.Mock; dismiss: jest.Mock };
  useNoticeStore: { getState: jest.Mock };
};

/** Variable con prefijo `mock` para que el factory de `jest.mock` la acepte. */
let mockPlatformOS: 'android' | 'ios' = 'android';
let mockPlatformVersion = 33;
let mockNotificationGranted = false;
let mockPromptState: 'pending' | 'asked' = 'pending';
/** Historial persistido del diálogo del sistema (no es la fuente del permiso). */
let mockPermissionAsked = false;
let mockPermissionCanAskAgain = true;
const originalDev = (globalThis as { __DEV__?: boolean }).__DEV__;
let audio: AudioMock;
let mode: Mode;
let capabilities: Capabilities;
let errorLog: ErrorLog;
let notices: NoticeMock;
let promptRepo: PromptRepo;
let lockScreen: LockScreenMock;

/** Vacía la cadena de microtareas tras resolver un permiso asíncrono. */
async function flush(): Promise<void> {
  for (let index = 0; index < 12; index += 1) {
    await Promise.resolve();
  }
}

function load(os: 'android' | 'ios'): void {
  jest.resetModules();
  mockPlatformOS = os;
  mockPlatformVersion = 33;
  mockNotificationGranted = false;
  mockPromptState = 'pending';
  mockPermissionAsked = false;
  mockPermissionCanAskAgain = true;
  audio = jest.requireMock<AudioMock>('expo-audio');
  audio.__reset();
  errorLog = jest.requireMock<ErrorLog>('@/services/error-log.service');
  promptRepo = jest.requireMock<PromptRepo>(
    '@/data/repositories/notification-prompt.repository'
  );
  promptRepo.notificationPromptRepository.get.mockClear();
  promptRepo.notificationPromptRepository.set.mockClear();
  const permissionRepo = jest.requireMock<{
    notificationPermissionRepository: { get: jest.Mock; set: jest.Mock };
  }>('@/data/repositories/notification-permission.repository');
  permissionRepo.notificationPermissionRepository.get.mockClear();
  permissionRepo.notificationPermissionRepository.set.mockClear();
  lockScreen = jest.requireMock<LockScreenMock>('@/services/audio/lock-screen');
  lockScreen.restoreLockScreenControls.mockClear();
  notices = jest.requireMock<NoticeMock>('@/stores/notice.store');
  notices.__state.push.mockClear();
  notices.__state.dismiss.mockClear();
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  mode = require('@/services/audio/audio-mode') as Mode;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  capabilities = require('@/services/capabilities') as Capabilities;
}

beforeEach(() => {
  jest.useFakeTimers();
  // El permiso denegado avisa en desarrollo: se silencia para no ensuciar la salida.
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  load('android');
});

afterEach(() => {
  (globalThis as { __DEV__?: boolean }).__DEV__ = originalDev;
  jest.runOnlyPendingTimers();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('modo de audio: configuración compartida y reintentos', () => {
  it('configura la sesión una sola vez con las opciones de segundo plano', async () => {
    await mode.configureAudioSession();

    expect(audio.setAudioModeAsync).toHaveBeenCalledTimes(1);
    expect(audio.setAudioModeAsync).toHaveBeenCalledWith({
      playsInSilentMode: true,
      shouldPlayInBackground: true,
      interruptionMode: 'doNotMix',
    });
    expect(errorLog.logError).not.toHaveBeenCalled();
  });

  it('comparte la promesa en vuelo entre llamadas del puente de React', async () => {
    let resolveMode: () => void = () => undefined;
    audio.setAudioModeAsync.mockImplementationOnce(
      () =>
        new Promise<undefined>((resolve) => {
          resolveMode = () => resolve(undefined);
        })
    );

    const first = mode.configureAudioSession();
    const second = mode.configureAudioSession();

    expect(second).toBe(first);
    expect(audio.setAudioModeAsync).toHaveBeenCalledTimes(1);

    resolveMode();
    await first;
  });

  it('reintenta tras 1 s y registra el fallo en logError', async () => {
    audio.__setAudioModeFailures(1);

    const pending = mode.configureAudioSession();
    await flush();
    expect(audio.setAudioModeAsync).toHaveBeenCalledTimes(1);
    expect(errorLog.logError).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(1000);
    await pending;

    expect(audio.setAudioModeAsync).toHaveBeenCalledTimes(2);
    expect(errorLog.logError).toHaveBeenCalledTimes(1);
  });

  it('respeta la espera de 3 s antes del segundo reintento', async () => {
    audio.__setAudioModeFailures(2);

    const pending = mode.configureAudioSession();
    await flush();
    jest.advanceTimersByTime(1000);
    await flush();

    expect(audio.setAudioModeAsync).toHaveBeenCalledTimes(2);
    // El segundo intento también falla: ya hay dos errores registrados.
    expect(errorLog.logError).toHaveBeenCalledTimes(2);

    jest.advanceTimersByTime(3000);
    await pending;

    expect(audio.setAudioModeAsync).toHaveBeenCalledTimes(3);
    expect(errorLog.logError).toHaveBeenCalledTimes(2);
  });

  it('deja de reintentar tras agotar 1 s y 3 s', async () => {
    audio.__setAudioModeFailures(-1);

    const pending = mode.configureAudioSession();
    await flush();
    jest.advanceTimersByTime(1000);
    await flush();
    jest.advanceTimersByTime(3000);
    await pending;

    expect(audio.setAudioModeAsync).toHaveBeenCalledTimes(3);
    expect(errorLog.logError).toHaveBeenCalledTimes(3);

    jest.advanceTimersByTime(60_000);
    expect(audio.setAudioModeAsync).toHaveBeenCalledTimes(3);
  });
});

describe('permiso de notificaciones y aviso contextual', () => {
  it('en Android pide el permiso y publica el resultado', async () => {
    audio.__setNotificationPermission(true);

    await mode.requestNotificationPermission();

    expect(audio.requestNotificationPermissionsAsync).toHaveBeenCalledTimes(1);
    expect(capabilities.getCapabilities()['playback.notifications']).toBe(true);
  });

  it('en iOS no pide permiso: los controles funcionan sin él', async () => {
    load('ios');

    await mode.requestNotificationPermission();

    expect(audio.requestNotificationPermissionsAsync).not.toHaveBeenCalled();
    expect(capabilities.getCapabilities()['playback.notifications']).toBe(true);
  });

  it('en Android denegado conserva la capacidad en false y avisa en desarrollo', async () => {
    audio.__setNotificationPermission(false);
    (globalThis as { __DEV__?: boolean }).__DEV__ = true;
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    await mode.requestNotificationPermission();

    expect(capabilities.getCapabilities()['playback.notifications']).toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Permiso de notificaciones'));
  });

  it('un fallo al pedir el permiso se registra sin propagarse', async () => {
    audio.requestNotificationPermissionsAsync.mockImplementationOnce(async () => {
      throw new Error('permiso no disponible');
    });

    await expect(mode.requestNotificationPermission()).resolves.toBeUndefined();
    expect(errorLog.logError).toHaveBeenCalledWith(
      'permissions/notifications',
      'requestNotificationPermissionsAsync',
      expect.any(Error)
    );
  });

  it('lee el estado real del permiso sin abrir el diálogo', async () => {
    mockNotificationGranted = true;

    await mode.hydrateNotificationPermission();

    expect(capabilities.getCapabilities()['playback.notifications']).toBe(true);
    expect(audio.requestNotificationPermissionsAsync).not.toHaveBeenCalled();
  });

  it('un fallo al consultar el permiso no degrada el estado conocido', async () => {
    capabilities.setPermissionSnapshot({ notifications: true });
    const native = jest.requireMock<{
      PermissionsAndroid: { check: jest.Mock };
    }>('react-native');
    native.PermissionsAndroid.check.mockRejectedValueOnce(new Error('sin permiso'));

    await mode.hydrateNotificationPermission();

    expect(capabilities.getCapabilities()['playback.notifications']).toBe(true);
    expect(errorLog.logError).toHaveBeenCalledWith(
      'permissions/notifications',
      'PermissionsAndroid.check',
      expect.any(Error)
    );
  });

  it('ofrece el aviso informativo una sola vez por sesión', async () => {
    capabilities.setPermissionSnapshot({ notifications: false });

    mode.promptNotificationPermission();
    mode.promptNotificationPermission();
    await flush();

    expect(notices.__state.push).toHaveBeenCalledTimes(1);
    expect(notices.__state.push).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'playback.notifications',
        severity: 'info',
        action: expect.objectContaining({ label: 'Permitir' }),
      })
    );
  });

  it('persiste que el aviso ya se ofreció', async () => {
    mode.promptNotificationPermission();
    await flush();

    expect(promptRepo.notificationPromptRepository.set).toHaveBeenCalledWith('asked');
  });

  it('no repite el aviso si ya se ofreció en una instalación anterior', async () => {
    mockPromptState = 'asked';

    mode.promptNotificationPermission();
    await flush();

    expect(notices.__state.push).not.toHaveBeenCalled();
  });

  it('no ofrece nada si el sistema ya concedió el permiso', async () => {
    mockNotificationGranted = true;

    mode.promptNotificationPermission();
    await flush();

    expect(notices.__state.push).not.toHaveBeenCalled();
    expect(capabilities.getCapabilities()['playback.notifications']).toBe(true);
  });

  it('si se concede, retira el aviso y actualiza capabilities', async () => {
    audio.__setNotificationPermission(true);
    capabilities.setPermissionSnapshot({ notifications: false });

    mode.promptNotificationPermission();
    await flush();
    notices.__state.push.mock.calls[0][0].action.onPress();
    await flush();

    expect(notices.__state.dismiss).toHaveBeenCalledWith('playback.notifications');
    expect(capabilities.getCapabilities()['playback.notifications']).toBe(true);
  });

  it('si se deniega, el aviso pasa a warning y ofrece abrir ajustes', async () => {
    audio.__setNotificationPermission(false);
    capabilities.setPermissionSnapshot({ notifications: false });

    mode.promptNotificationPermission();
    await flush();
    notices.__state.push.mock.calls[0][0].action.onPress();
    await flush();

    expect(notices.__state.push).toHaveBeenCalledTimes(2);
    expect(notices.__state.push.mock.calls[1][0]).toMatchObject({
      code: 'playback.notifications',
      severity: 'warning',
      action: expect.objectContaining({ label: 'Abrir ajustes' }),
    });
  });

  it('no vuelve a pedir el permiso si el sistema ya lo concedió', async () => {
    mockNotificationGranted = true;

    await mode.requestNotificationPermission();

    expect(audio.requestNotificationPermissionsAsync).not.toHaveBeenCalled();
    expect(capabilities.getCapabilities()['playback.notifications']).toBe(true);
  });

  it('al conceder el permiso recupera los controles de pantalla de bloqueo', async () => {
    audio.__setNotificationPermission(true);

    await mode.requestNotificationPermission();

    expect(lockScreen.restoreLockScreenControls).toHaveBeenCalledTimes(1);
  });

  it('si el diálogo ya no puede mostrarse, ofrece ajustes sin volver a pedir', async () => {
    mockPermissionAsked = true;
    mockPermissionCanAskAgain = false;

    mode.promptNotificationPermission();
    await flush();

    expect(audio.requestNotificationPermissionsAsync).not.toHaveBeenCalled();
    expect(notices.__state.push).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'playback.notifications',
        severity: 'warning',
        action: expect.objectContaining({ label: 'Abrir ajustes' }),
      })
    );
  });

  it('detecta la revocación manual al volver al primer plano', async () => {
    mockNotificationGranted = true;
    await mode.hydrateNotificationPermission();
    expect(capabilities.getCapabilities()['playback.notifications']).toBe(true);

    mockNotificationGranted = false;
    await mode.hydrateNotificationPermission();

    expect(capabilities.getCapabilities()['playback.notifications']).toBe(false);
    expect(notices.__state.push).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'playback.notifications',
        severity: 'warning',
        action: expect.objectContaining({ label: 'Abrir ajustes' }),
      })
    );
  });

  it('no ofrece el aviso en iOS ni si el permiso ya estaba concedido', async () => {
    load('ios');
    mode.promptNotificationPermission();
    await flush();
    expect(notices.__state.push).not.toHaveBeenCalled();

    load('android');
    capabilities.setPermissionSnapshot({ notifications: true });
    mode.promptNotificationPermission();
    await flush();
    expect(notices.__state.push).not.toHaveBeenCalled();
  });
});

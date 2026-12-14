/**
 * Permiso de notificaciones en contexto (`M-01`).
 *
 * LÓGICA: se aísla el registro de módulos para cargar `audio-mode` con
 * `Platform.OS = 'android'` y un `expo-audio` falso que decide si el diálogo
 * del sistema concede o deniega. Así se prueba la ruta completa: estado real
 * → explicación → acción → resultado visible y reversible, sin depender del
 * dispositivo. El aviso se ofrece una sola vez por instalación, no por sesión.
 */

type AudioMode = typeof import('@/services/audio/audio-mode');
type Capabilities = typeof import('@/services/capabilities');
type NoticeStore = typeof import('@/stores/notice.store');
type PromptRepository = typeof import('@/data/repositories/notification-prompt.repository');
type LockScreen = typeof import('@/services/audio/lock-screen');

type LoadOptions = {
  /** Estado actual del permiso en el sistema (lo que lee `PermissionsAndroid.check`). */
  current?: boolean;
  /** Resultado del diálogo del sistema. */
  granted?: boolean;
  /** ¿Android permitirá volver a mostrar el diálogo si se deniega? */
  canAskAgain?: boolean;
  /** ¿El diálogo del sistema ya se mostró alguna vez? */
  permissionAsked?: boolean;
  /** Aviso ya ofrecido en una instalación anterior. */
  promptState?: 'pending' | 'asked';
};

function loadAudioMode(options: LoadOptions = {}): {
  audioMode: AudioMode;
  notices: NoticeStore;
  capabilities: Capabilities;
  promptRepository: PromptRepository;
  lockScreen: LockScreen;
  /** Simula que el usuario concede o revoca desde Ajustes del sistema. */
  setCurrent: (granted: boolean) => void;
} {
  // El estado del sistema es mutable: la app debe releerlo al volver al frente.
  const native = { granted: options.current ?? false };
  const permission = {
    asked: options.permissionAsked ?? false,
    canAskAgain: options.canAskAgain ?? true,
  };
  jest.doMock('react-native', () => ({
    Platform: { OS: 'android', Version: 33 },
    Linking: { openSettings: jest.fn(async () => undefined) },
    PermissionsAndroid: {
      PERMISSIONS: { POST_NOTIFICATIONS: 'android.permission.POST_NOTIFICATIONS' },
      check: jest.fn(async () => native.granted),
    },
  }));
  jest.doMock('expo-constants', () => ({
    __esModule: true,
    default: { executionEnvironment: 'standalone', appOwnership: null },
  }));
  jest.doMock('expo-audio', () => ({
    setAudioModeAsync: jest.fn(async () => undefined),
    requestNotificationPermissionsAsync: jest.fn(async () => ({
      granted: options.granted ?? native.granted,
      canAskAgain: options.canAskAgain ?? true,
    })),
  }));
  jest.doMock('@/services/error-log.service', () => ({
    logError: jest.fn(),
    logWarning: jest.fn(),
  }));
  jest.doMock('@/services/audio/lock-screen', () => ({
    restoreLockScreenControls: jest.fn(),
  }));
  jest.doMock('@/data/repositories/notification-prompt.repository', () => ({
    notificationPromptRepository: {
      get: jest.fn(async () => options.promptState ?? 'pending'),
      set: jest.fn(async () => undefined),
    },
  }));
  jest.doMock('@/data/repositories/notification-permission.repository', () => ({
    NOTIFICATION_PERMISSION_DEFAULT: { asked: false, canAskAgain: true },
    notificationPermissionRepository: {
      get: jest.fn(async () => ({ ...permission })),
      set: jest.fn(async (next: { asked: boolean; canAskAgain: boolean }) => {
        permission.asked = next.asked;
        permission.canAskAgain = next.canAskAgain;
      }),
    },
  }));

  return {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    audioMode: require('@/services/audio/audio-mode') as AudioMode,
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    notices: require('@/stores/notice.store') as NoticeStore,
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    capabilities: require('@/services/capabilities') as Capabilities,
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    promptRepository: require('@/data/repositories/notification-prompt.repository') as PromptRepository,
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    lockScreen: require('@/services/audio/lock-screen') as LockScreen,
    setCurrent: (granted: boolean) => {
      native.granted = granted;
    },
  };
}

/** Vacía la cola de microtareas de la cadena asíncrona del permiso. */
async function flush(): Promise<void> {
  for (let index = 0; index < 12; index += 1) {
    await Promise.resolve();
  }
}

beforeEach(() => {
  jest.resetModules();
});

afterEach(() => {
  jest.dontMock('react-native');
  jest.dontMock('expo-constants');
  jest.dontMock('expo-audio');
  jest.dontMock('@/services/error-log.service');
  jest.dontMock('@/services/audio/lock-screen');
  jest.dontMock('@/data/repositories/notification-prompt.repository');
  jest.dontMock('@/data/repositories/notification-permission.repository');
});

describe('permiso de notificaciones en contexto (M-01)', () => {
  it('explica para qué sirve y ofrece permitir', async () => {
    const { audioMode, notices } = loadAudioMode();
    notices.useNoticeStore.getState().clear();

    audioMode.promptNotificationPermission();
    await flush();

    const notice = notices.useNoticeStore.getState().notices[0];
    expect(notice).toMatchObject({ code: 'playback.notifications', severity: 'info' });
    expect(notice.message).toContain('notificaciones');
    expect(notice.action?.label).toBe('Permitir');
  });

  it('no insiste: como mucho un aviso por sesión', async () => {
    const { audioMode, notices } = loadAudioMode();
    notices.useNoticeStore.getState().clear();

    audioMode.promptNotificationPermission();
    audioMode.promptNotificationPermission();
    await flush();

    expect(notices.useNoticeStore.getState().notices).toHaveLength(1);
  });

  it('marca el aviso como ya ofrecido para no repetirlo al reabrir la app', async () => {
    const { audioMode, notices, promptRepository } = loadAudioMode();
    notices.useNoticeStore.getState().clear();

    audioMode.promptNotificationPermission();
    await flush();

    expect(promptRepository.notificationPromptRepository.set).toHaveBeenCalledWith('asked');
  });

  it('no repite el aviso si ya se ofreció en una instalación anterior', async () => {
    const { audioMode, notices } = loadAudioMode({ promptState: 'asked' });
    notices.useNoticeStore.getState().clear();

    audioMode.promptNotificationPermission();
    await flush();

    expect(notices.useNoticeStore.getState().notices).toHaveLength(0);
  });

  it('no muestra nada si el sistema ya concedió el permiso', async () => {
    const { audioMode, notices, capabilities } = loadAudioMode({ current: true });
    notices.useNoticeStore.getState().clear();

    await audioMode.hydrateNotificationPermission();
    audioMode.promptNotificationPermission();
    await flush();

    expect(notices.useNoticeStore.getState().notices).toHaveLength(0);
    expect(capabilities.getCapabilities()['playback.notifications']).toBe(true);
  });

  it('si se deniega, el aviso es visible y ofrece abrir ajustes', async () => {
    const { audioMode, notices } = loadAudioMode();
    notices.useNoticeStore.getState().clear();

    audioMode.promptNotificationPermission();
    await flush();
    notices.useNoticeStore.getState().notices[0].action?.onPress();
    await flush();

    const notice = notices.useNoticeStore.getState().notices[0];
    expect(notice).toMatchObject({ code: 'playback.notifications', severity: 'warning' });
    expect(notice.action?.label).toBe('Abrir ajustes');
  });

  it('si se concede, retira el aviso y lo refleja en capabilities', async () => {
    const { audioMode, notices, capabilities } = loadAudioMode({ granted: true });
    notices.useNoticeStore.getState().clear();

    audioMode.promptNotificationPermission();
    await flush();
    notices.useNoticeStore.getState().notices[0].action?.onPress();
    await flush();

    expect(notices.useNoticeStore.getState().notices).toHaveLength(0);
    expect(capabilities.getCapabilities()['playback.notifications']).toBe(true);
  });

  it('si el permiso está bloqueado, no vuelve a pedirlo y ofrece ajustes', async () => {
    const { audioMode, notices } = loadAudioMode({
      permissionAsked: true,
      canAskAgain: false,
    });
    notices.useNoticeStore.getState().clear();

    audioMode.promptNotificationPermission();
    await flush();

    const notice = notices.useNoticeStore.getState().notices[0];
    expect(notice).toMatchObject({ code: 'playback.notifications', severity: 'warning' });
    expect(notice.action?.label).toBe('Abrir ajustes');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const audioMock = require('expo-audio') as { requestNotificationPermissionsAsync: jest.Mock };
    expect(audioMock.requestNotificationPermissionsAsync).not.toHaveBeenCalled();
  });

  it('detecta la revocación manual al volver del sistema', async () => {
    const { audioMode, notices, capabilities, setCurrent } = loadAudioMode({ current: true });
    notices.useNoticeStore.getState().clear();

    await audioMode.hydrateNotificationPermission();
    expect(capabilities.getCapabilities()['playback.notifications']).toBe(true);

    setCurrent(false);
    await audioMode.hydrateNotificationPermission();

    expect(capabilities.getCapabilities()['playback.notifications']).toBe(false);
    expect(notices.useNoticeStore.getState().notices[0]).toMatchObject({
      code: 'playback.notifications',
      severity: 'warning',
    });
  });

  it('recupera los controles de pantalla de bloqueo al conceder el permiso', async () => {
    const { audioMode, capabilities, lockScreen, setCurrent } = loadAudioMode();
    await audioMode.hydrateNotificationPermission();
    expect(capabilities.getCapabilities()['playback.notifications']).toBe(false);

    setCurrent(true);
    await audioMode.hydrateNotificationPermission();

    expect(lockScreen.restoreLockScreenControls).toHaveBeenCalledTimes(1);
  });

  it('no pide nada si el permiso ya estaba resuelto en capabilities', async () => {
    const { audioMode, notices, capabilities } = loadAudioMode();
    notices.useNoticeStore.getState().clear();
    capabilities.setPermissionSnapshot({ notifications: true });

    audioMode.promptNotificationPermission();
    await flush();

    expect(notices.useNoticeStore.getState().notices).toHaveLength(0);
  });
});

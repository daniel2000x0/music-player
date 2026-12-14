import {
  NOTIFICATION_PERMISSION_DEFAULT,
  notificationPermissionRepository,
} from '@/data/repositories/notification-permission.repository';
import { createFakeDatabase } from '@/testing/mocks/database';

/**
 * Pruebas del historial del diálogo de notificaciones.
 *
 * LÓGICA: Android solo devuelve «concedido/denegado» al consultar, así que el
 * resultado del diálogo (`asked`, `canAskAgain`) se guarda para distinguir
 * «nunca pedido», «denegado» y «bloqueado». Una fila ausente, corrupta o con
 * forma desconocida equivale a «no pedido»; la escritura es un upsert.
 */
const mockFake = createFakeDatabase();

jest.mock('@/data/db/database', () => ({
  getDatabase: jest.fn(async () => mockFake.db),
}));

beforeEach(() => {
  mockFake.clear();
  jest.clearAllMocks();
});

describe('notificationPermissionRepository.get', () => {
  it('trata la ausencia de fila como «no pedido»', async () => {
    await expect(notificationPermissionRepository.get()).resolves.toEqual(
      NOTIFICATION_PERMISSION_DEFAULT
    );

    expect(mockFake.db.getFirstAsync).toHaveBeenCalledWith(
      'SELECT value FROM app_settings WHERE key = ?',
      'notification_permission'
    );
  });

  it('lee el historial guardado', async () => {
    mockFake.setFirst(() => ({ value: '{"asked":true,"canAskAgain":false}' }));

    await expect(notificationPermissionRepository.get()).resolves.toEqual({
      asked: true,
      canAskAgain: false,
    });
  });

  it('ignora un JSON corrupto y vuelve a «no pedido»', async () => {
    mockFake.setFirst(() => ({ value: '{roto' }));

    await expect(notificationPermissionRepository.get()).resolves.toEqual(
      NOTIFICATION_PERMISSION_DEFAULT
    );
  });

  it('normaliza campos desconocidos', async () => {
    mockFake.setFirst(() => ({ value: '{"asked":"si","canAskAgain":null}' }));

    await expect(notificationPermissionRepository.get()).resolves.toEqual({
      asked: false,
      canAskAgain: true,
    });
  });
});

describe('notificationPermissionRepository.set', () => {
  it('guarda el historial con un upsert sobre app_settings', async () => {
    await notificationPermissionRepository.set({ asked: true, canAskAgain: false });

    expect(mockFake.db.runAsync).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO app_settings (key, value) VALUES (?, ?)'),
      'notification_permission',
      '{"asked":true,"canAskAgain":false}'
    );
    expect(mockFake.db.runAsync).toHaveBeenCalledWith(
      expect.stringContaining('ON CONFLICT(key) DO UPDATE SET value = excluded.value'),
      'notification_permission',
      '{"asked":true,"canAskAgain":false}'
    );
  });
});

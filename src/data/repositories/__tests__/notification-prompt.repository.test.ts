import { notificationPromptRepository } from '@/data/repositories/notification-prompt.repository';
import { createFakeDatabase } from '@/testing/mocks/database';

/**
 * Pruebas del estado persistido del aviso de notificaciones.
 *
 * LÓGICA: el aviso se ofrece una sola vez por instalación. Si el valor guardado
 * no es `asked` (fila ausente, corrupta o desconocida) se trata como pendiente,
 * y la escritura es un upsert sobre `app_settings` para no duplicar filas.
 */
const mockFake = createFakeDatabase();

jest.mock('@/data/db/database', () => ({
  getDatabase: jest.fn(async () => mockFake.db),
}));

beforeEach(() => {
  mockFake.clear();
  jest.clearAllMocks();
});

describe('notificationPromptRepository.get', () => {
  it('trata como pendiente la ausencia de fila', async () => {
    await expect(notificationPromptRepository.get()).resolves.toBe('pending');

    expect(mockFake.db.getFirstAsync).toHaveBeenCalledWith(
      'SELECT value FROM app_settings WHERE key = ?',
      'notification_prompt'
    );
  });

  it('devuelve «asked» cuando el aviso ya se ofreció', async () => {
    mockFake.setFirst(() => ({ value: 'asked' }));

    await expect(notificationPromptRepository.get()).resolves.toBe('asked');
  });

  it('ignora un valor desconocido y vuelve a pendiente', async () => {
    mockFake.setFirst(() => ({ value: 'borrado' }));

    await expect(notificationPromptRepository.get()).resolves.toBe('pending');
  });
});

describe('notificationPromptRepository.set', () => {
  it('guarda el estado con un upsert sobre app_settings', async () => {
    await notificationPromptRepository.set('asked');

    expect(mockFake.db.runAsync).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO app_settings (key, value) VALUES (?, ?)'),
      'notification_prompt',
      'asked'
    );
    expect(mockFake.db.runAsync).toHaveBeenCalledWith(
      expect.stringContaining('ON CONFLICT(key) DO UPDATE SET value = excluded.value'),
      'notification_prompt',
      'asked'
    );
  });

  it('permite volver a pendiente sin crear una fila nueva', async () => {
    await notificationPromptRepository.set('pending');

    expect(mockFake.runs).toHaveLength(1);
    expect(mockFake.last()?.params).toEqual(['notification_prompt', 'pending']);
  });
});

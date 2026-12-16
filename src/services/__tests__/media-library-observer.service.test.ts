import { addListener, type MediaLibraryAssetsChangeEvent } from 'expo-media-library';
import { AppState } from 'react-native';

import { logError } from '@/services/error-log.service';
import {
  MEDIA_OBSERVER_DEBOUNCE_MS,
  watchMediaLibraryChanges,
} from '@/services/media-library-observer.service';

jest.mock('@/services/error-log.service', () => ({ logError: jest.fn() }));

const mockSubscription = { remove: jest.fn() } as unknown as { remove: jest.Mock };

jest.mock('expo-media-library', () => ({
  addListener: jest.fn(() => mockSubscription),
}));

jest.mock('react-native', () => ({ AppState: { currentState: 'active' } }));

const mockAppState = AppState as unknown as { currentState: string };

const mockedAddListener = jest.mocked(addListener);
const mockedLogError = jest.mocked(logError);

function emit(event: Partial<MediaLibraryAssetsChangeEvent> = {}): void {
  const listener = mockedAddListener.mock.calls[0][0];
  listener({ hasIncrementalChanges: false, ...event });
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
  mockAppState.currentState = 'active';
});

afterEach(() => {
  jest.useRealTimers();
});

describe('watchMediaLibraryChanges', () => {
  it('agrupa las ráfagas de eventos en una sola sincronización', () => {
    const onChange = jest.fn();
    const watcher = watchMediaLibraryChanges(onChange);

    emit();
    jest.advanceTimersByTime(MEDIA_OBSERVER_DEBOUNCE_MS - 1);
    emit({ insertedAssets: ['ph://uno'] });
    jest.advanceTimersByTime(MEDIA_OBSERVER_DEBOUNCE_MS - 1);
    expect(onChange).not.toHaveBeenCalled();

    jest.advanceTimersByTime(1);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith({
      insertedIds: ['ph://uno'],
      needsReconcile: true,
    });
    watcher.unsubscribe();
  });

  it('propaga los ids insertados de iOS sin forzar reconciliación', () => {
    const onChange = jest.fn();
    const watcher = watchMediaLibraryChanges(onChange);

    emit({
      hasIncrementalChanges: true,
      insertedAssets: ['ph://a', 'ph://b', 'ph://a'],
    });
    jest.advanceTimersByTime(MEDIA_OBSERVER_DEBOUNCE_MS);

    expect(onChange).toHaveBeenCalledWith({
      insertedIds: ['ph://a', 'ph://b'],
      needsReconcile: false,
    });
    watcher.unsubscribe();
  });

  it('marca borrados y actualizaciones como reconciliación completa', () => {
    const onChange = jest.fn();
    const watcher = watchMediaLibraryChanges(onChange);

    emit({
      hasIncrementalChanges: true,
      insertedAssets: ['ph://nueva'],
      deletedAssets: ['ph://vieja'],
    });
    jest.advanceTimersByTime(MEDIA_OBSERVER_DEBOUNCE_MS);

    expect(onChange).toHaveBeenCalledWith({
      insertedIds: ['ph://nueva'],
      needsReconcile: true,
    });
    watcher.unsubscribe();
  });

  it('acumula en segundo plano y entrega la pista al volver al primer plano', () => {
    const onChange = jest.fn();
    const watcher = watchMediaLibraryChanges(onChange);
    mockAppState.currentState = 'background';

    emit({ hasIncrementalChanges: true, insertedAssets: ['ph://uno'] });
    emit({ hasIncrementalChanges: true, insertedAssets: ['ph://dos'] });
    jest.advanceTimersByTime(MEDIA_OBSERVER_DEBOUNCE_MS * 2);

    expect(onChange).not.toHaveBeenCalled();
    expect(watcher.consumePending()).toEqual({
      insertedIds: ['ph://uno', 'ph://dos'],
      needsReconcile: false,
    });
    expect(watcher.consumePending()).toBeNull();
    watcher.unsubscribe();
  });

  it('no pierde una ráfaga que quedó en segundo plano antes del temporizador', () => {
    const onChange = jest.fn();
    const watcher = watchMediaLibraryChanges(onChange);

    emit({ hasIncrementalChanges: true, insertedAssets: ['ph://tarde'] });
    mockAppState.currentState = 'background';
    jest.advanceTimersByTime(MEDIA_OBSERVER_DEBOUNCE_MS);

    expect(onChange).not.toHaveBeenCalled();
    expect(watcher.consumePending()?.insertedIds).toEqual(['ph://tarde']);
    watcher.unsubscribe();
  });

  it('cancela el temporizador y la suscripción al desmontar', () => {
    const onChange = jest.fn();
    const watcher = watchMediaLibraryChanges(onChange);

    emit();
    watcher.unsubscribe();
    jest.advanceTimersByTime(MEDIA_OBSERVER_DEBOUNCE_MS);

    expect(onChange).not.toHaveBeenCalled();
    expect(mockSubscription.remove).toHaveBeenCalledTimes(1);
  });

  it('no tumba la app si el callback falla', () => {
    const watcher = watchMediaLibraryChanges(() => {
      throw new Error('boom');
    });

    emit();
    jest.advanceTimersByTime(MEDIA_OBSERVER_DEBOUNCE_MS);
    expect(mockedLogError).toHaveBeenCalled();

    watcher.unsubscribe();
  });

  it('sobrevive a un proveedor sin eventos', () => {
    mockedAddListener.mockImplementationOnce(() => {
      throw new Error('sin eventos');
    });

    const watcher = watchMediaLibraryChanges(jest.fn());
    expect(mockedLogError).toHaveBeenCalled();
    expect(watcher.consumePending()).toBeNull();
    expect(() => watcher.unsubscribe()).not.toThrow();
  });
});

import {
  diffScan,
  supportsIncrementalScan,
  type DeviceTrack,
  type StoredTrack,
} from '@/domain/library/scan-diff';

const track = (mediaId: string, modificationTime: number | null): DeviceTrack => ({
  mediaId,
  modificationTime,
});

const stored = (mediaId: string, modificationTime: number | null, isAvailable = true): StoredTrack => ({
  mediaId,
  modificationTime,
  isAvailable,
});

describe('supportsIncrementalScan', () => {
  it('exige fecha utilizable en todas las pistas', () => {
    expect(supportsIncrementalScan([track('a', 1), track('b', 2)])).toBe(true);
    expect(supportsIncrementalScan([])).toBe(true);
    expect(supportsIncrementalScan([track('a', 1), track('b', null)])).toBe(false);
    expect(supportsIncrementalScan([track('a', 0)])).toBe(false);
  });
});

describe('diffScan', () => {
  it('clasifica nuevas, modificadas, sin cambios y ausentes', () => {
    const device = [track('igual', 100), track('cambiada', 200), track('reaparece', 300)];
    const storedTracks = [
      stored('igual', 100),
      stored('cambiada', 150),
      stored('reaparece', 300, false),
      stored('ausente', 400),
    ];

    const diff = diffScan(device, storedTracks);

    expect(diff.mode).toBe('incremental');
    expect(diff.added).toEqual(['reaparece']);
    expect(diff.updated).toEqual(['cambiada']);
    expect(diff.unchanged).toEqual(['igual']);
    expect(diff.missing).toEqual(['ausente']);
  });

  it('solo relee la pista sin fecha cuando el proveedor la omite para algunas', () => {
    const device = [track('a', 100), track('b', null)];
    const storedTracks = [stored('a', 100), stored('b', 200)];

    const diff = diffScan(device, storedTracks);

    // `mode` sigue siendo informativo, pero no degrada la biblioteca entera:
    // solo la pista cuya fecha no se puede comparar se vuelve a leer.
    expect(diff.mode).toBe('full');
    expect(diff.added).toEqual([]);
    expect(diff.updated).toEqual(['b']);
    expect(diff.unchanged).toEqual(['a']);
  });

  it('relee todas las pistas si el proveedor no expone ninguna fecha', () => {
    const device = [track('a', null), track('b', 0)];
    const storedTracks = [stored('a', 100), stored('b', 200)];

    const diff = diffScan(device, storedTracks);

    expect(diff.mode).toBe('full');
    expect(diff.updated).toEqual(['a', 'b']);
    expect(diff.unchanged).toEqual([]);
  });

  it('no marca como renombrada una pista solo por la diferencia de mayúsculas', () => {
    // La mediateca entrega `displayName` con su grafía; la fila guardada deduce
    // el nombre de la URI y lo normaliza a minúsculas.
    const device: DeviceTrack[] = [
      { mediaId: 'a', modificationTime: 100, filename: 'Song Name.mp3' },
    ];
    const storedTracks: StoredTrack[] = [
      { mediaId: 'a', modificationTime: 100, isAvailable: true, filename: 'song name.mp3' },
    ];

    const diff = diffScan(device, storedTracks);

    expect(diff.updated).toEqual([]);
    expect(diff.unchanged).toEqual(['a']);
  });

  it('detecta un renombrado real con la misma fecha', () => {
    const device: DeviceTrack[] = [
      { mediaId: 'a', modificationTime: 100, filename: 'otro-nombre.mp3' },
    ];
    const storedTracks: StoredTrack[] = [
      { mediaId: 'a', modificationTime: 100, isAvailable: true, filename: 'viejo.mp3' },
    ];

    const diff = diffScan(device, storedTracks);

    expect(diff.updated).toEqual(['a']);
  });

  it('relee una vez las filas migradas sin fecha guardada', () => {
    const diff = diffScan([track('a', 100)], [stored('a', null)]);

    expect(diff.mode).toBe('incremental');
    expect(diff.updated).toEqual(['a']);
  });

  it('deduplica la mediateca conservando el primer orden', () => {
    const diff = diffScan([track('a', 1), track('a', 1)], []);

    expect(diff.added).toEqual(['a']);
  });

  it('no reporta como ausente una pista ya marcada como no disponible', () => {
    const diff = diffScan([], [stored('podada', 10, false)]);

    expect(diff.missing).toEqual([]);
  });

  it('marca ausentes todas las disponibles si el dispositivo queda vacío', () => {
    const diff = diffScan([], [stored('a', 1), stored('b', 2), stored('c', 3, false)]);

    expect(diff.missing).toEqual(['a', 'b']);
  });

  it('reproduce el primer escaneo: todo es nuevo', () => {
    const diff = diffScan([track('a', 1), track('b', 2)], []);

    expect(diff).toMatchObject({
      mode: 'incremental',
      added: ['a', 'b'],
      updated: [],
      unchanged: [],
      missing: [],
    });
  });
});

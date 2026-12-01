/**
 * Sincronización estimada de la letra incrustada en el reproductor.
 *
 * LÓGICA: la letra se persistió como texto plano (sin timestamps), así que la
 * posición de reproducción se reparte de forma uniforme entre las líneas no
 * vacías. Es una función pura: no abre archivos ni toca SQLite, y mantiene la
 * letra guardada intacta.
 */

export type LyricLineView = {
  text: string;
  /** `true` para la línea que corresponde a la posición actual. */
  active: boolean;
};

export type LyricWindow = {
  /** Índice (dentro de `parseLyricLines`) de la línea activa. */
  activeIndex: number;
  /** Líneas visibles en la vista previa, con la activa marcada. */
  lines: LyricLineView[];
};

const TIME_PATTERN = String.raw`\d{1,3}:\d{2}(?::\d{2})?(?:[.:]\d{1,3})?`;
const LEADING_BRACKET_TIMES = new RegExp(
  `^(?:\\s*\\[${TIME_PATTERN}\\]\\s*)+`
);
const LEADING_ANGLE_TIMES = new RegExp(`^(?:\\s*<${TIME_PATTERN}>\\s*)+`);
const INLINE_ANGLE_TIMES = new RegExp(`<${TIME_PATTERN}>`, 'g');
const LRC_METADATA = /^\s*\[(?:ar|ti|al|by|offset|length|re|ve):[^\]]*\]\s*/i;
const SECTION_BRACKET =
  /^\s*\[[^\]]*(?:verso|estrofa|v\d+|coro|estribillo|refr[aá]n|intro|outro|puente|bridge|chorus|instrumental|interludio|final)[^\]]*\]\s*/i;
const SECTION_PREFIX =
  /^\s*(?:v\d+|verso\s*\d+|estrofa\s*\d+|coro|estribillo|refr[aá]n|intro|outro|puente|bridge|chorus|verse\s*\d+|instrumental|interludio|final)\s*:\s*/i;

/**
 * Oculta del texto **mostrado** tiempos, cabeceras LRC y etiquetas de sección
 * (`[Estribillo]`, `[Verso 1]`, `v1:`, `Coro:`...), sin modificar la letra
 * persistida. El índice y la sincronización quedan internos a la app.
 */
export function stripLyricMarkers(lyrics: string | null | undefined): string {
  if (!lyrics) return '';

  return lyrics
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) =>
      line
        .replace(LRC_METADATA, '')
        .replace(LEADING_BRACKET_TIMES, '')
        .replace(LEADING_ANGLE_TIMES, '')
        .replace(INLINE_ANGLE_TIMES, '')
        .replace(SECTION_BRACKET, '')
        .replace(SECTION_PREFIX, '')
    )
    .join('\n')
    .replace(/^\n+/, '')
    .replace(/\n+$/, '');
}

/** Divide la letra visible en líneas útiles, descartando las vacías. */
export function parseLyricLines(lyrics: string | null | undefined): string[] {
  const visible = stripLyricMarkers(lyrics);
  if (!visible) return [];

  return visible
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

const MIN_LINE_WEIGHT = 10;
const MIN_LINE_SECONDS = 1.1;
const SHORT_LINE_SECONDS = 1.8;

/**
 * Peso relativo de una línea para el reparto estimado. Las líneas más largas
 * permanecen más tiempo en pantalla; el mínimo evita parpadeos en frases muy
 * cortas. Es interno: nunca se muestra al usuario.
 */
function lyricLineWeight(line: string): number {
  const words = line.trim().split(/\s+/).filter(Boolean).length;
  const chars = line.replace(/\s+/g, '').length;
  // Las palabras aportan "tiempo de lectura/canto" y los caracteres afinan el
  // peso. Así una frase larga no desaparece antes de tiempo.
  return Math.max(MIN_LINE_WEIGHT, words * 6 + chars);
}

function lyricLineDurations(lines: string[], duration: number): number[] {
  if (lines.length === 0 || !Number.isFinite(duration) || duration <= 0) {
    return [];
  }

  const weights = lines.map(lyricLineWeight);
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
  const raw = weights.map((weight) => (weight / totalWeight) * duration);
  const minFloor = Math.min(
    SHORT_LINE_SECONDS,
    (duration / lines.length) * 0.8
  );
  const floor = Math.max(MIN_LINE_SECONDS, minFloor);
  const minimum = Math.min(floor, duration / lines.length);
  const durations = raw.map((value) => Math.max(minimum, value));
  const total = durations.reduce((sum, value) => sum + value, 0);

  if (total <= 0) return Array(lines.length).fill(duration / lines.length);
  // Normaliza para que la última línea termine en la duración real de la pista.
  return durations.map((value) => (value / total) * duration);
}

/**
 * Índice de la línea activa según posición/duración.
 *
 * LÓGICA: sin timestamps reales, el tiempo se reparte proporcionalmente al
 * peso (palabras+caracteres) de cada línea, parecido a cómo los reproductores
 * estiman letras sin LRC exacto. Se aplica un mínimo por línea para evitar que
 * una frase corta "parpadee" y desaparezca antes de leerse. La posición se
 * mira con un pequeño margen hacia adelante para compensar el tick de 500 ms
 * del motor y reducir el retraso al cambiar de frase.
 */
export function activeLyricIndex(
  position: number,
  duration: number,
  lines: string[] | number
): number {
  const count = Array.isArray(lines) ? lines.length : lines;
  if (count <= 0) return 0;
  if (!Number.isFinite(position) || !Number.isFinite(duration)) return 0;
  if (duration <= 0 || position <= 0) return 0;

  if (!Array.isArray(lines)) {
    const ratio = Math.min(position / duration, 1);
    return Math.min(count - 1, Math.floor(ratio * count));
  }

  // Mira ~250 ms adelante: el store reporta posición cada 500 ms y sin esto
  // el cambio se percibe tarde al final de cada frase.
  const leadSeconds = 0.25;
  const target = Math.min(Math.max(position + leadSeconds, 0), duration);
  const durations = lyricLineDurations(lines, duration);
  let accumulated = 0;
  for (let index = 0; index < durations.length; index += 1) {
    accumulated += durations[index];
    if (target < accumulated || index === durations.length - 1) return index;
  }

  return count - 1;
}

/**
 * Ventana visible bajo la carátula: activa + siguiente (o anterior + activa
 * al final) para que siempre se vea la línea en curso sin ScrollView.
 */
export function lyricWindow(
  lyrics: string | null | undefined,
  position: number,
  duration: number,
  windowSize = 2
): LyricWindow {
  const lines = parseLyricLines(lyrics);
  const activeIndex = activeLyricIndex(position, duration, lines);
  const size = Math.max(1, Math.floor(windowSize));
  const start = Math.max(
    0,
    Math.min(activeIndex - (size - 1), lines.length - size)
  );
  const visible = lines.slice(start, start + size);

  return {
    activeIndex,
    lines: visible.map((text, offset) => ({
      text,
      active: start + offset === activeIndex,
    })),
  };
}

/**
 * Única línea que debe verse bajo la carátula: la activa en este instante.
 * `null` cuando no hay letra útil.
 */
export function activeLyricLine(
  lyrics: string | null | undefined,
  position: number,
  duration: number
): LyricLineView | null {
  return lyricWindow(lyrics, position, duration, 1).lines[0] ?? null;
}

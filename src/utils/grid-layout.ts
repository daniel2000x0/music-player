/**
 * Geometría única de las rejillas de la app.
 *
 * Antes cada pestaña calculaba el ancho de celda por su cuenta y el resultado
 * no estaba centrado: unas restaban el margen dos veces, otras solo una, y el
 * `contentContainerStyle` dejaba 24 px a la izquierda pero 12 a la derecha.
 * Aquí se calcula todo una sola vez y se reparte el píxel suelto de forma
 * simétrica, de modo que la rejilla quede visualmente centrada.
 */

import { MaxContentWidth, Spacing } from '@/constants/theme';
import { VIEW_MODE_COLUMNS, isIconGrid, type ViewMode } from '@/types/view-mode';

export type GridMetrics = {
  /** Número de columnas que se pasará a `FlatList`. */
  columns: number;
  /** Ancho exacto de cada celda. */
  tileWidth: number;
  /** Separación horizontal entre celdas. */
  gap: number;
  /** Padding izquierdo del contentContainer. */
  paddingLeft: number;
  /** Padding derecho del contentContainer. */
  paddingRight: number;
  /** `false` solo para la vista de lista. */
  isGrid: boolean;
  /** Tipo de celda: miniatura a partir de 3 columnas. */
  variant: 'icon' | 'block';
};

const MIN_ICON_TILE = 48;
const MIN_BLOCK_TILE = 120;

/**
 * Ancho objetivo de una celda de rejilla. Cuando sobra ancho se añaden
 * columnas en lugar de estirar las tarjetas: una tablet no debe mostrar tres
 * portadas gigantes.
 */
const TARGET_ICON_TILE = 104;
const TARGET_COMPACT_TILE = 84;
const TARGET_CARD_TILE = 190;
const TARGET_DENSE_TILE = 64;
const TARGET_MICRO_TILE = 54;

/** Ancho objetivo por modo: tarjetas anchas, iconos medianos y rejillas densas. */
const TARGET_TILE: Record<ViewMode, number> = {
  list: TARGET_ICON_TILE,
  cards: TARGET_CARD_TILE,
  smallIcons: TARGET_ICON_TILE,
  compact: TARGET_COMPACT_TILE,
  denseIcons: TARGET_DENSE_TILE,
  microIcons: TARGET_MICRO_TILE,
};

/** Tope de columnas por modo para que la celda siga siendo legible. */
const MAX_COLUMNS: Record<ViewMode, number> = {
  list: 1,
  cards: 4,
  smallIcons: 6,
  compact: 7,
  denseIcons: 9,
  microIcons: 10,
};

/** Ancho máximo de una celda antes de preferir una columna adicional. */
const MAX_TILE = 160;

/** Las tarjetas toleran celdas más anchas; las rejillas densas se quedan cortas. */
const MAX_TILE_BY_MODE: Record<ViewMode, number> = {
  list: MAX_TILE,
  cards: 220,
  smallIcons: MAX_TILE,
  compact: MAX_TILE,
  denseIcons: 120,
  microIcons: 96,
};

/**
 * Ajustes por pantalla. Las portadas de audiolibro necesitan celdas más
 * anchas que un icono musical para que quepan autor, narrador y progreso.
 */
export type GridLayoutOptions = {
  minColumns?: number;
  maxColumns?: number;
  /** Ancho ideal de la celda. */
  targetTile?: number;
  /** Ancho a partir del cual se prefiere añadir otra columna. */
  maxTile?: number;
};

/**
 * Columnas efectivas para el ancho disponible.
 *
 * LÓGICA: `VIEW_MODE_COLUMNS` es el mínimo del modo (3 o 4). El ancho se
 * reparte en el número de columnas que acerque cada celda a su tamaño
 * objetivo, sin bajar del mínimo ni superar el máximo. La última condición
 * evita celdas desproporcionadas si en el futuro crece `MaxContentWidth`.
 * `options` permite que una pestaña (por ejemplo, audiolibros) use menos
 * columnas y celdas más grandes.
 */
function countColumns(
  mode: ViewMode,
  usable: number,
  gap: number,
  options?: GridLayoutOptions
): number {
  if (mode === 'list') {
    return 1;
  }
  const base = options?.minColumns ?? VIEW_MODE_COLUMNS[mode];
  const max = options?.maxColumns ?? MAX_COLUMNS[mode];
  const target = options?.targetTile ?? TARGET_TILE[mode];
  const maxTile = options?.maxTile ?? MAX_TILE_BY_MODE[mode];
  let columns = Math.max(base, Math.min(max, Math.round(usable / target) || base));
  while (columns < max && (usable - gap * (columns - 1)) / columns > maxTile) {
    columns += 1;
  }
  return columns;
}

/**
 * Calcula columnas, ancho de celda y paddings simétricos.
 *
 * LÓGICA: el marco útil es `min(windowWidth, MaxContentWidth)` menos el
 * margen de área segura a cada lado. El ancho de celda se redondea hacia abajo
 * para no desbordar; lo que sobra (`resto`) se parte entre ambos lados con
 * `floor`/`ceil`, así la diferencia nunca supera 1 px y la suma es exacta.
 */
export function getGridMetrics(
  mode: ViewMode,
  windowWidth: number,
  options?: GridLayoutOptions
): GridMetrics {
  const isGrid = mode !== 'list';
  const variant: GridMetrics['variant'] = isIconGrid(mode) ? 'icon' : 'block';

  const frame = Math.min(Math.max(windowWidth, 0), MaxContentWidth);
  const inset = Spacing.xl;
  const usable = Math.max(0, frame - inset * 2);

  // En pantallas estrechas se reduce el hueco para que las columnas sigan
  // respirando sin bajar de un tamaño táctil razonable.
  const gap = isGrid && windowWidth < 360 ? Spacing.sm : Spacing.lg;
  const columns = countColumns(mode, usable, gap, options);
  const minTile = variant === 'icon' ? MIN_ICON_TILE : MIN_BLOCK_TILE;

  const raw = columns > 0 ? (usable - gap * (columns - 1)) / columns : usable;
  const floored = Math.max(1, Math.floor(raw));
  const ideal = Math.max(minTile, floored);
  const fits = columns * ideal + gap * (columns - 1) <= usable;
  const tileWidth = fits ? ideal : floored;

  const used = columns * tileWidth + gap * (columns - 1);
  const resto = Math.max(0, usable - used);

  return {
    columns,
    tileWidth,
    gap,
    paddingLeft: inset + Math.floor(resto / 2),
    paddingRight: inset + Math.ceil(resto / 2),
    isGrid,
    variant,
  };
}

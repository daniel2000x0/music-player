import { Ionicons } from '@expo/vector-icons';
import { useState } from 'react';
import {
  Pressable,
  StyleSheet,
  useWindowDimensions,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

import { OptionSheet, type Option } from '@/components/option-sheet';
import { ThemedText } from '@/components/themed-text';
import { MinTouchTarget, Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useTranslation } from '@/hooks/use-translation';
import { useViewMode } from '@/hooks/use-view-mode';
import type { LiteralKey } from '@/i18n';
import type { ViewMode, ViewModeTab } from '@/types/view-mode';

const MODE_ICONS: Record<ViewMode, keyof typeof Ionicons.glyphMap> = {
  list: 'list-outline',
  cards: 'albums-outline',
  smallIcons: 'apps-outline',
  compact: 'grid-outline',
  denseIcons: 'apps',
  microIcons: 'keypad-outline',
};

/** La etiqueta es una clave del catálogo: cambia con el idioma de la app. */
const MODE_LABELS: Record<ViewMode, LiteralKey> = {
  list: 'Lista',
  cards: 'Tarjetas grandes',
  smallIcons: 'Iconos pequeños',
  compact: 'Compacto',
  denseIcons: 'Muy compacto',
  microIcons: 'Ultra compacto',
};

/** La descripción indica el número de columnas para que no haya dudas. */
const MODE_DESCRIPTIONS: Record<ViewMode, LiteralKey> = {
  list: 'Una fila por elemento',
  cards: 'Dos columnas con portada y artista',
  smallIcons: 'Cuadrícula amplia',
  compact: 'Cuadrícula densa',
  denseIcons: 'Cuadrícula muy densa',
  microIcons: 'Cuadrícula ultra densa',
};

const MODE_ORDER: readonly ViewMode[] = [
  'list',
  'cards',
  'smallIcons',
  'compact',
  'denseIcons',
  'microIcons',
];

/**
 * Selector de estilo de visualización. Se coloca en la barra de herramientas
 * de cada pestaña, al mismo nivel que el filtro y el orden.
 *
 * LÓGICA: usa la hoja `OptionSheet` en vez de un control segmentado para que
 * las cinco opciones quepan a 320 dp. Cada opción lleva su número de columnas
 * como descripción y el botón muestra el icono del modo activo.
 */
export function ViewModePicker({
  tab,
  style,
  labels,
  descriptions,
  accessibilityHint,
}: {
  tab: ViewModeTab;
  /** Permite que el contenedor decida si el botón crece o no. */
  style?: StyleProp<ViewStyle>;
  /** Nombres propios de la pestaña; si falta uno se usa el genérico. */
  labels?: Partial<Record<ViewMode, LiteralKey>>;
  /** Descripciones propias de la pestaña; si falta una se usa la genérica. */
  descriptions?: Partial<Record<ViewMode, LiteralKey>>;
  /** Pista accesible que resume las opciones disponibles. */
  accessibilityHint?: LiteralKey;
}) {
  const theme = useTheme();
  const { tr } = useTranslation();
  const { mode, setMode } = useViewMode(tab);
  const { width, fontScale } = useWindowDimensions();
  const [visible, setVisible] = useState(false);

  // La etiqueta necesita ~160 dp (icono + texto + chevron + paddings). En
  // pantallas donde no cabe junto al buscador se oculta: el icono del modo
  // activo sigue visible y el lector de pantalla anuncia su nombre.
  const showLabel = width >= 400 && fontScale < 1.25;

  const labelFor = (value: ViewMode) => labels?.[value] ?? MODE_LABELS[value];
  const descriptionFor = (value: ViewMode) =>
    descriptions?.[value] ?? MODE_DESCRIPTIONS[value];

  // Se construyen en render porque las etiquetas dependen del idioma actual.
  const options: readonly Option<ViewMode>[] = MODE_ORDER.map((value) => ({
    value,
    label: tr(labelFor(value)),
    description: tr(descriptionFor(value)),
  }));

  return (
    <>
      <Pressable
        onPress={() => setVisible(true)}
        style={[styles.button, style, { backgroundColor: theme.backgroundElement }]}
        accessibilityRole="button"
        accessibilityLabel={tr('Estilo de visualización')}
        accessibilityValue={{ text: tr(labelFor(mode)) }}
        accessibilityHint={tr(
          accessibilityHint ?? 'Abre las opciones de estilo de visualización'
        )}>
        <Ionicons name={MODE_ICONS[mode]} size={16} color={theme.text} />
        {showLabel ? (
          <ThemedText type="small" numberOfLines={1} style={styles.label}>
            {tr(labelFor(mode))}
          </ThemedText>
        ) : null}
        <Ionicons name="chevron-down" size={14} color={theme.textSecondary} />
      </Pressable>

      <OptionSheet
        visible={visible}
        title={tr('Estilo de visualización')}
        options={options}
        value={mode}
        onSelect={setMode}
        onClose={() => setVisible(false)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  button: {
    flexShrink: 0,
    minHeight: MinTouchTarget,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.xs,
    paddingVertical: Spacing.sm,
    paddingHorizontal: Spacing.md,
    borderRadius: Radius.pill,
  },
  label: {
    flexShrink: 1,
  },
});

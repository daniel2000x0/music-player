import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { useTheme } from '@/hooks/use-theme';

export type ProgressBarProps = {
  /** Progreso normalizado entre 0 y 1. */
  value: number;
  /** Grosor de la barra; 4 px por defecto. */
  height?: number;
  /** Texto accesible que describe el avance del libro. */
  accessibilityLabel?: string;
  /** Permite que la barra ocupe el espacio restante en una fila. */
  style?: StyleProp<ViewStyle>;
};

/**
 * Barra de progreso de solo lectura.
 *
 * LÓGICA: se usa en las fichas de audiolibro para mostrar cuánto se ha
 * escuchado sin añadir otro control de reproducción. La barra arrastrable
 * del reproductor (`SeekBar`) sigue siendo la única que permite saltar.
 */
export function ProgressBar({
  value,
  height = 4,
  accessibilityLabel,
  style,
}: ProgressBarProps) {
  const theme = useTheme();
  const fraction = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;

  return (
    <View
      accessible={accessibilityLabel !== undefined}
      accessibilityRole="progressbar"
      accessibilityLabel={accessibilityLabel}
      accessibilityValue={{ min: 0, max: 100, now: Math.round(fraction * 100) }}
      style={[
        styles.track,
        {
          height,
          borderRadius: height,
          backgroundColor: theme.backgroundSelected,
        },
        style,
      ]}>
      <View
        style={[
          styles.fill,
          {
            width: `${fraction * 100}%`,
            borderRadius: height,
            backgroundColor: theme.accent,
          },
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  track: {
    overflow: 'hidden',
  },
  fill: {
    height: '100%',
  },
});

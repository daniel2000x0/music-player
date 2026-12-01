import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useTranslation } from '@/hooks/use-translation';
import { usePlaybackPosition } from '@/stores/playback-progress';
import { activeLyricLine } from '@/utils/lyrics-sync';

export type InlineLyricsProps = {
  /** Texto ya leído del archivo; nunca vuelve a abrir el archivo aquí. */
  lyrics: string;
  /** Alto fijo reservado por `player-layout` para no mover el resto de la UI. */
  height: number;
  /** Duración de la pista para repartir las líneas a lo largo de la canción. */
  duration: number;
  onPress: () => void;
};

/**
 * Única línea de letra bajo la carátula.
 *
 * LÓGICA: muestra solo la frase activa y la reemplaza al pasar cada tramo de
 * la canción. `adjustsFontSizeToFit` evita que una frase larga aparezca
 * cortada con "…": se reduce el tamaño hasta caber en una sola línea. El bloque
 * mantiene su altura fija, así que el resto del reproductor no se desplaza.
 * Un toque abre `LyricsSheet` con la letra completa.
 */
export function InlineLyrics({
  lyrics,
  height,
  duration,
  onPress,
}: InlineLyricsProps) {
  const theme = useTheme();
  const { tr } = useTranslation();
  // Solo este bloque se re-renderiza con cada tick (~2/s), igual que
  // `PlayerProgress`; la pantalla completa no se toca.
  const position = usePlaybackPosition();
  const line = activeLyricLine(lyrics, position, duration);

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={tr('Ver letras')}
      style={({ pressed }) => [
        styles.container,
        {
          height,
          backgroundColor: theme.backgroundElement,
          borderColor: theme.border,
          opacity: pressed ? 0.75 : 1,
        },
      ]}>
      <View style={styles.accent} pointerEvents="none">
        {line ? (
          <ThemedText
            type="smallBold"
            themeColor="accent"
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.65}
            style={styles.text}>
            {line.text}
          </ThemedText>
        ) : null}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: {
    alignSelf: 'stretch',
    justifyContent: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: Radius.medium,
    paddingHorizontal: Spacing.md,
  },
  accent: {
    flex: 1,
    justifyContent: 'center',
  },
  text: {
    fontSize: 15,
    lineHeight: 20,
    textAlign: 'center',
  },
});

import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { useState } from 'react';
import {
  PixelRatio,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

import { Elevation, Radius } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { getArtworkVariantUri } from '@/services/artwork.service';

export type ArtworkProps = {
  /** URI de la portada; si es `null`, se muestra un placeholder. */
  uri?: string | null;
  /** Ancho en píxeles. Si no se indica `height`, la portada es cuadrada. */
  size?: number;
  /**
   * Alto en píxeles. Las portadas de audiolibros son verticales (tipo libro),
   * así que permiten un rectángulo sin deformar la imagen (`contentFit="cover"`).
   */
  height?: number;
  /** Radio de esquina explícito (por defecto se deriva del tamaño). */
  radius?: number;
  /** Aplica sombra suave para jerarquía visual (útil en reproductor/hero). */
  elevated?: boolean;
  /** Preferred optimized cache variant for managed artwork. */
  variant?: 'thumbnail' | 'player';
  style?: StyleProp<ViewStyle>;
};

/**
 * Lado máximo (en píxeles físicos) de la variante `thumbnail`. Debe coincidir
 * con `ARTWORK_TARGETS.thumbnail.size`; se repite aquí para no arrastrar el
 * módulo de manipulación de imágenes al bundle de las pantallas.
 */
const THUMBNAIL_MAX_PIXELS = 256;

/**
 * Portada cuadrada de una canción/álbum/playlist.
 *
 * LÓGICA: el arte embebido se extrae de los tags ID3v2/MP4 durante el
 * escaneo y se cachea en el dispositivo (ver `artwork.service`); la URI
 * llega por `song.artwork`/`album.artwork`. Si el archivo no tiene portada,
 * fue purgado o falla su carga, se ve el placeholder del tema en vez de un
 * cuadro negro.
 *
 * CÓDIGO:
 * - El placeholder se dibuja SIEMPRE debajo de `expo-image`. En las celdas
 *   recicladas, `recyclingKey` deja la imagen vacía un instante; sin ese fondo
 *   (y con `transition`, que entra desde alpha 0) se ve negro al desplazarse.
 * - No se usa `transition`: en una FlatList provoca un fundido desde el hueco
 *   cada vez que se reutiliza una celda.
 * - `expo-image` se superpone solo cuando tiene bytes válidos que pintar.
 */
export function Artwork({
  uri,
  size = 56,
  height,
  radius,
  elevated = false,
  variant,
  style,
}: ArtworkProps) {
  const theme = useTheme();
  const cornerRadius = radius ?? (size >= 120 ? Radius.large : Radius.medium);
  const elevationStyle = elevated ? Elevation.floating : undefined;
  const imageHeight = height ?? size;
  // Elige la variante por píxeles FÍSICOS: una portada de 160 dp en un móvil 3x
  // necesita 480 px y la miniatura de 256 se vería borrosa.
  const requiredPixels = Math.max(size, imageHeight) * PixelRatio.get();
  const resolvedVariant = variant ?? (requiredPixels > THUMBNAIL_MAX_PIXELS ? 'player' : 'thumbnail');
  const displayUri = (getArtworkVariantUri(uri, resolvedVariant) as string | null | undefined) ?? uri;
  // URIs que ya fallaron. No se resetea al reciclar la celda: una URI distinta
  // simplemente no coincide, así que no necesita efecto ni render extra. Se
  // acota la lista para que una fila muy reciclada no acumule estado.
  const [failedUris, setFailedUris] = useState<readonly string[]>([]);

  // Intenta primero la variante optimizada y luego la URI original. Cada URI
  // fallida se recuerda para no reintentarla en bucle: si ambas fallan, se
  // muestra el placeholder en lugar de un cuadro negro.
  const candidates = [displayUri, uri];
  const finalUri =
    candidates.find((candidate) => candidate && !failedUris.includes(candidate)) ?? null;

  const placeholder = (
    <View
      accessibilityElementsHidden={Boolean(uri)}
      style={[
        styles.fallback,
        {
          width: size,
          height: imageHeight,
          borderRadius: cornerRadius,
          backgroundColor: theme.backgroundSelected,
        },
      ]}>
      <Ionicons name="musical-notes" size={size * 0.38} color={theme.textSecondary} />
    </View>
  );

  if (!finalUri) {
    return <View style={[elevationStyle, style]}>{placeholder}</View>;
  }

  return (
    <View style={[elevationStyle, styles.container, style]}>
      {placeholder}
      <Image
        source={{ uri: finalUri }}
        // Al reusar la celda con otra portada, expo-image descarta la anterior.
        recyclingKey={finalUri}
        onError={() =>
          setFailedUris((previous) =>
            previous.includes(finalUri) ? previous : [...previous.slice(-15), finalUri]
          )
        }
        style={[
          styles.image,
          { width: size, height: imageHeight, borderRadius: cornerRadius },
        ]}
        contentFit="cover"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    position: 'relative',
  },
  fallback: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  image: {
    // Encima del placeholder; si la URI falla, queda transparente y el
    // placeholder del tema sigue visible.
    position: 'absolute',
  },
});

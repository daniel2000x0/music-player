import { Ionicons } from '@expo/vector-icons';
import { memo, useCallback } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Artwork } from '@/components/artwork';
import { ThemedText } from '@/components/themed-text';
import { MinTouchTarget, Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { folderFromUri } from '@/services/media.service';
import { usePlayerStore } from '@/stores/player.store';
import type { Song } from '@/types/song';
import { displayMetadata, normalizeAudioFormat } from '@/utils/format';
import { useTranslation } from '@/hooks/use-translation';

/**
 * Altura nominal de una fila: carátula + padding vertical (8×2) = 68 px.
 * Debe ser la misma que usa `getItemLayout` en `SongList`.
 */
export const SONG_ROW_HEIGHT = 76;

export type SongRowProps = {
  /** Cola de reproducción al pulsar la fila. */
  song: Song;
  queue?: Song[];
  isFavorite?: boolean;
  onToggleFavorite?: (song: Song) => void;
  /** Acción del botón más. */
  onMore?: (song: Song) => void;
  /** Muestra u oculta el botón de favorito. */
  showFavorite?: boolean;
  /** `true` mientras la pantalla está en modo selección (`FASE 5.2`). */
  selectionActive?: boolean;
  /** `true` si esta fila está seleccionada. */
  selected?: boolean;
  /** Pulsación larga: entra en el modo de selección. */
  onLongPress?: (song: Song) => void;
  /** Alterna la selección de la fila (en modo selección). */
  onToggleSelect?: (song: Song) => void;
};

/**
 * Fila de canción reutilizable.
 *
 * RENDIMIENTO:
 * - memo evita renderizados por cambios en el padre
 *   cuando las propiedades permanecen iguales.
 * - useCallback estabiliza los eventos.
 * - Zustand permite actualizar el resaltado de la canción actual.
 */
export const SongRow = memo(function SongRow({
  song,
  queue,
  isFavorite = false,
  onToggleFavorite,
  onMore,
  showFavorite = true,
  selectionActive = false,
  selected = false,
  onLongPress,
  onToggleSelect,
}: SongRowProps) {

  const theme = useTheme();


  const { tr, t } = useTranslation();

  // Suscripción al estado del reproductor.
  const play = usePlayerStore((state) => state.play);
  const currentId = usePlayerStore(
    (state) => state.currentSong?.id
  );

  const isCurrent = currentId === song.id;

  // Callbacks estables: evitan recrear funciones en cada render y así
  // conservan la memoización de `SongRow`.
  const handlePlay = useCallback(() => {
    play(song, queue);
  }, [play, song, queue]);

  // En modo selección, pulsar la fila alterna la selección en vez de
  // reproducir; la pulsación larga es la que entra en el modo.
  const handlePress = useCallback(() => {
    if (selectionActive) {
      onToggleSelect?.(song);
      return;
    }
    handlePlay();
  }, [selectionActive, onToggleSelect, song, handlePlay]);

  const handleLongPress = useCallback(() => {
    onLongPress?.(song);
  }, [onLongPress, song]);

  const handleToggleFavorite = useCallback(() => {
    onToggleFavorite?.(song);
  }, [onToggleFavorite, song]);

  const handleMore = useCallback(() => {
    onMore?.(song);
  }, [onMore, song]);

  const formatLabel = normalizeAudioFormat(song.fileFormat ?? song.uri)?.toUpperCase() ?? null;
  const folderName = song.folder ?? folderFromUri(song.uri);

  return (
    <Pressable
      onPress={handlePress}
      onLongPress={handleLongPress}
      delayLongPress={300}
      accessibilityRole="button"
      accessibilityLabel={
        selectionActive
          ? t(selected ? 'selectedSong' : 'unselectedSong', {
              title: song.title,
              artist: song.artist,
            })
          : t('playSong', { title: song.title, artist: song.artist })
      }
      accessibilityHint={
        selectionActive ? tr('Toca para seleccionar o deseleccionar.') : undefined
      }
      accessibilityState={selectionActive ? { selected } : undefined}
      style={({ pressed }) => [
        styles.row,
        isCurrent && !selectionActive && { backgroundColor: theme.backgroundElement },
        selected && selectionActive && { backgroundColor: theme.backgroundSelected },
        pressed && styles.pressed,
      ]}
    >
      {/* Current-song indicator: reinforces state without relying on title color only. */}
      <View
        style={[
          styles.currentIndicator,
          { backgroundColor: isCurrent && !selectionActive ? theme.accent : 'transparent' },
        ]}
      />

      {selectionActive ? (
        <Ionicons
          name={selected ? 'checkmark-circle' : 'ellipse-outline'}
          size={22}
          color={selected ? theme.accent : theme.textSecondary}
        />
      ) : null}

      <Artwork uri={song.artwork} size={56} radius={Radius.medium} />

      <View style={styles.info}>
        <ThemedText
          type="smallBold"
          numberOfLines={1}
          themeColor={isCurrent ? 'accent' : 'text'}
          style={styles.title}
        >
          {displayMetadata(song.title)}
        </ThemedText>

        <ThemedText
          type="small"
          numberOfLines={1}
          themeColor="textSecondary"
          style={styles.artist}
        >
          {displayMetadata(song.artist)}
        </ThemedText>

        <View style={styles.folderRow}>
          <Ionicons name="folder-outline" size={12} color={theme.textSecondary} />
          <ThemedText
            type="small"
            numberOfLines={1}
            themeColor="textSecondary"
            style={styles.folderText}
          >
            {folderName?.trim() || '—'}
          </ThemedText>
        </View>
      </View>

      <View style={styles.rightSection}>
        {formatLabel ? (
          <View
            accessibilityLabel={formatLabel}
            style={[
              styles.formatBadge,
              {
                backgroundColor: formatLabel === 'FLAC' ? theme.successBg : theme.backgroundElement,
                borderColor: formatLabel === 'FLAC' ? theme.success : theme.border,
              },
            ]}
          >
            <ThemedText
              type="small"
              numberOfLines={1}
              style={[
                styles.formatText,
                { color: formatLabel === 'FLAC' ? theme.success : theme.textSecondary },
              ]}
            >
              {formatLabel}
            </ThemedText>
          </View>
        ) : null}

        {!selectionActive && showFavorite && onToggleFavorite ? (
          <Pressable
            hitSlop={8}
            onPress={handleToggleFavorite}
            style={styles.action}
            accessibilityRole="button"
            accessibilityState={{ selected: isFavorite }}
            accessibilityLabel={
              isFavorite
                ? tr('Quitar de favoritos')
                : tr('Agregar a favoritos')
            }
          >
            <Ionicons
              name={isFavorite ? 'heart' : 'heart-outline'}
              size={20}
              color={isFavorite ? theme.accent : theme.textSecondary}
            />
          </Pressable>
        ) : null}

        {!selectionActive && onMore ? (
          <Pressable
            hitSlop={8}
            onPress={handleMore}
            style={styles.action}
            accessibilityRole="button"
            accessibilityLabel={tr('Más opciones')}
          >
            <Ionicons
              name="ellipsis-horizontal"
              size={20}
              color={theme.textSecondary}
            />
          </Pressable>
        ) : null}
      </View>
    </Pressable>
  );
});

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: SONG_ROW_HEIGHT,
    paddingVertical: Spacing.sm,
    paddingHorizontal: Spacing.sm,
    gap: Spacing.sm,
    borderRadius: Radius.medium,
  },
  pressed: {
    opacity: 0.72,
  },
  currentIndicator: {
    width: 3,
    alignSelf: 'stretch',
    borderRadius: Radius.pill,
    marginVertical: 6,
  },
  info: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  title: {
    flexShrink: 1,
  },
  artist: {
    flexShrink: 1,
  },
  folderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 2,
    minWidth: 0,
  },
  folderText: {
    flex: 1,
    minWidth: 0,
    fontSize: 11,
    lineHeight: 14,
  },
  rightSection: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 2,
    marginLeft: Spacing.xs,
    flexShrink: 0,
  },
  formatBadge: {
    minHeight: 22,
    maxWidth: 72,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 8,
    borderRadius: Radius.pill,
    borderWidth: 1,
    marginRight: 2,
  },
  formatText: {
    fontSize: 10,
    lineHeight: 13,
    fontWeight: '700',
    letterSpacing: 0.2,
  },
  action: {
    minWidth: MinTouchTarget,
    minHeight: MinTouchTarget,
    alignItems: 'center',
    justifyContent: 'center',
  },
});

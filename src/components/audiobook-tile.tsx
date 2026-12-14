import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { memo } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Artwork } from '@/components/artwork';
import { ProgressBar } from '@/components/progress-bar';
import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import { getAudiobookPlayback } from '@/domain/library/audiobook-library';
import { useTheme } from '@/hooks/use-theme';
import { useTranslation } from '@/hooks/use-translation';
import type { Audiobook } from '@/types/audiobook';
import { formatLongDuration } from '@/utils/format';

export type AudiobookTileProps = {
  book: Audiobook;
  /** Ancho de la columna calculado por la rejilla. */
  width: number;
  onPlay: (book: Audiobook) => void;
  onOptions: (book: Audiobook) => void;
};

/**
 * Tarjeta del catálogo en cuadrícula.
 *
 * LÓGICA: la portada es vertical, como la de un libro, y la ficha conserva
 * los datos que identifican el audiolibro: título, autor, narrador, duración
 * y progreso. No representa un álbum ni una pista de música.
 */
export const AudiobookTile = memo(function AudiobookTile({
  book,
  width,
  onPlay,
  onOptions,
}: AudiobookTileProps) {
  const theme = useTheme();
  const { tr, t, language } = useTranslation();
  const playback = getAudiobookPlayback(book);
  const coverHeight = Math.round(width * 1.4);

  const statusLabel =
    playback.status === 'completed'
      ? tr('Terminado')
      : playback.status === 'not-started'
        ? tr('Sin empezar')
        : `${playback.percent}%`;
  const durationLabel = formatLongDuration(book.totalDuration, language);
  const progressDescription =
    playback.status === 'in-progress'
      ? t('audiobookProgressPercent', { percent: playback.percent })
      : statusLabel;

  return (
    <Pressable
      onPress={() =>
        router.push({ pathname: '/audiobook/[id]', params: { id: String(book.id) } })
      }
      onLongPress={() => onOptions(book)}
      delayLongPress={300}
      style={({ pressed }) => [styles.tile, { width }, pressed && styles.pressed]}
      accessibilityRole="button"
      accessibilityLabel={`${t('openAudiobook', {
        title: book.title,
        author: book.author,
      })}. ${t('chapters', { count: book.chapters.length })}. ${durationLabel}. ${progressDescription}`}>
      <View style={styles.coverFrame}>
        <Artwork uri={book.artwork} size={width} height={coverHeight} radius={Radius.medium} />
        {playback.status === 'completed' ? (
          <View style={[styles.finishedBadge, { backgroundColor: theme.successBg }]}>
            <Ionicons name="checkmark" size={14} color={theme.success} />
          </View>
        ) : null}
        <Pressable
          hitSlop={8}
          onPress={() => onPlay(book)}
          style={[styles.playButton, { backgroundColor: theme.accent }]}
          accessibilityRole="button"
          accessibilityLabel={t('playTitle', { title: book.title })}>
          <Ionicons name="play" size={16} color={theme.accentText} />
        </Pressable>
      </View>

      <View style={styles.progressRow}>
        <ProgressBar
          value={playback.fraction}
          height={3}
          style={styles.progressBar}
          accessibilityLabel={t('audiobookProgressFor', {
            title: book.title,
            percent: playback.percent,
          })}
        />
        <ThemedText
          type="small"
          themeColor={playback.status === 'completed' ? 'success' : 'textSecondary'}
          numberOfLines={1}
          style={styles.status}>
          {statusLabel}
        </ThemedText>
      </View>

      <ThemedText type="smallBold" numberOfLines={2} style={styles.title}>
        {book.title}
      </ThemedText>
      <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
        {book.author}
      </ThemedText>
      {book.narrator ? (
        <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
          {tr('Narrado por')} {book.narrator}
        </ThemedText>
      ) : null}
      <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
        {durationLabel}
      </ThemedText>
    </Pressable>
  );
});

const styles = StyleSheet.create({
  tile: {
    gap: Spacing.xs,
  },
  pressed: {
    opacity: 0.6,
  },
  coverFrame: {
    position: 'relative',
  },
  finishedBadge: {
    position: 'absolute',
    top: Spacing.sm,
    right: Spacing.sm,
    width: 24,
    height: 24,
    borderRadius: Radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  playButton: {
    position: 'absolute',
    right: Spacing.sm,
    bottom: Spacing.sm,
    width: 36,
    height: 36,
    borderRadius: Radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
    paddingLeft: 2,
  },
  progressRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
    marginTop: Spacing.xs,
  },
  progressBar: {
    flex: 1,
  },
  status: {
    flexShrink: 0,
    fontSize: 12,
    lineHeight: 16,
  },
  title: {
    fontSize: 14,
    lineHeight: 19,
  },
});

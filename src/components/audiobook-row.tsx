import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { memo } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Artwork } from '@/components/artwork';
import { ProgressBar } from '@/components/progress-bar';
import { ThemedText } from '@/components/themed-text';
import { MinTouchTarget, Radius, Spacing } from '@/constants/theme';
import { getAudiobookPlayback } from '@/domain/library/audiobook-library';
import { useTheme } from '@/hooks/use-theme';
import { useTranslation } from '@/hooks/use-translation';
import type { Audiobook } from '@/types/audiobook';
import { formatLongDuration } from '@/utils/format';

export type AudiobookRowProps = {
  book: Audiobook;
  onPlay: (book: Audiobook) => void;
  onOptions: (book: Audiobook) => void;
};

/**
 * Fila de la biblioteca de audiolibros.
 *
 * LÓGICA: cada fila representa un libro completo e independiente. Muestra
 * portada, título, autor, narrador, duración total y el progreso de escucha
 * del libro (no de un álbum ni de una pista suelta).
 */
export const AudiobookRow = memo(function AudiobookRow({
  book,
  onPlay,
  onOptions,
}: AudiobookRowProps) {
  const theme = useTheme();
  const { tr, t, language } = useTranslation();
  const playback = getAudiobookPlayback(book);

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
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
      accessibilityRole="button"
      accessibilityLabel={`${t('openAudiobook', {
        title: book.title,
        author: book.author,
      })}. ${t('chapters', { count: book.chapters.length })}. ${durationLabel}. ${progressDescription}`}>
      <Artwork uri={book.artwork} size={64} radius={Radius.small} />

      <View style={styles.info}>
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

        <View style={styles.metaRow}>
          <ThemedText type="small" themeColor="textSecondary" numberOfLines={1} style={styles.meta}>
            {durationLabel}
          </ThemedText>
          <ThemedText
            type="smallBold"
            themeColor={playback.status === 'completed' ? 'success' : 'textSecondary'}
            numberOfLines={1}>
            {statusLabel}
          </ThemedText>
        </View>

        <ProgressBar
          value={playback.fraction}
          accessibilityLabel={t('audiobookProgressFor', {
            title: book.title,
            percent: playback.percent,
          })}
        />
      </View>

      <View style={styles.actions}>
        <Pressable
          hitSlop={8}
          onPress={() => onOptions(book)}
          style={styles.action}
          accessibilityRole="button"
          accessibilityLabel={t('optionsFor', { title: book.title })}>
          <Ionicons name="ellipsis-horizontal" size={20} color={theme.textSecondary} />
        </Pressable>

        <Pressable
          hitSlop={8}
          onPress={() => onPlay(book)}
          style={[styles.playButton, { backgroundColor: theme.accent }]}
          accessibilityRole="button"
          accessibilityLabel={t('playTitle', { title: book.title })}>
          <Ionicons name="play" size={18} color={theme.accentText} />
        </Pressable>
      </View>
    </Pressable>
  );
});

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.md,
    paddingVertical: Spacing.sm,
  },
  pressed: {
    opacity: 0.6,
  },
  info: {
    flex: 1,
    minWidth: 0,
    gap: Spacing.xs,
  },
  title: {
    fontSize: 15,
    lineHeight: 20,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  meta: {
    flex: 1,
  },
  actions: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.xs,
  },
  action: {
    minWidth: MinTouchTarget,
    minHeight: MinTouchTarget,
    alignItems: 'center',
    justifyContent: 'center',
  },
  playButton: {
    width: MinTouchTarget,
    height: MinTouchTarget,
    borderRadius: Radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
    // Ajuste óptico: el triángulo de "play" se ve mejor un poco a la derecha.
    paddingLeft: Spacing.xs,
  },
});

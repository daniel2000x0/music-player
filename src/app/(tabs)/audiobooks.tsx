import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { memo, useCallback, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';

import { AlphabetChips } from '@/components/alphabet-chips';
import { Artwork } from '@/components/artwork';
import { EdgeScrollIndicator } from '@/components/edge-scroll-indicator';
import { EmptyState } from '@/components/empty-state';
import { MediaTile } from '@/components/media-tile';
import { OptionSheet, type Option } from '@/components/option-sheet';
import { RefreshButton } from '@/components/refresh-button';
import { ScreenShell } from '@/components/screen-shell';
import { SkeletonList } from '@/components/skeleton';
import { ThemedText } from '@/components/themed-text';
import { ViewModePicker } from '@/components/view-mode-picker';
import {
  BottomTabInset,
  MinTouchTarget,
  MiniPlayerInset,
  Radius,
  ScrollbarEdgeMargin,
  Spacing,
} from '@/constants/theme';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { useScrollIndicator } from '@/hooks/use-scroll-indicator';
import { useTheme } from '@/hooks/use-theme';
import { useTranslation } from '@/hooks/use-translation';
import { useViewMode } from '@/hooks/use-view-mode';
import { useLibraryStore } from '@/stores/library.store';
import { usePlayerStore } from '@/stores/player.store';
import type { Audiobook } from '@/types/audiobook';
import { collectInitials, initialKey } from '@/utils/alphabet';
import { formatDuration } from '@/utils/format';
import { getGridMetrics } from '@/utils/grid-layout';

// NOTA (i18n): los textos con conteo usan la plantilla `chapters`, que
// aplica el plural correcto en cada idioma mediante Intl.PluralRules.

/**
 * Altura nominal de una fila de audiolibro: tres líneas de 20 px + dos `gap`
 * de 4 + padding vertical de 8×2 = 84 px. La usa también `getItemLayout`.
 */
const BOOK_ROW_HEIGHT = 84;

const BookRow = memo(function BookRow({
  book,
  onPlay,
  onOptions,
}: {
  book: Audiobook;
  onPlay: (book: Audiobook) => void;
  onOptions: (book: Audiobook) => void;
}) {
  const theme = useTheme();
  const { t, tr } = useTranslation();
  const progress = book.progress;
  const resumeChapter =
    progress !== null && !progress.completed && progress.songId !== null
      ? book.chapters.find((chapter) => chapter.id === progress.songId)
      : undefined;
  const hasProgress = resumeChapter !== undefined && (progress?.positionSeconds ?? 0) > 2;
  return (
    <Pressable
      onPress={() =>
        router.push({ pathname: '/audiobook/[id]', params: { id: String(book.id) } })
      }
      style={({ pressed }) => [styles.book, pressed && styles.pressed]}
      accessibilityRole="button"
      accessibilityLabel={t('openAudiobook', { title: book.title, author: book.author })}>
      <Artwork uri={book.artwork} size={56} radius={Radius.small} />

      <View style={styles.bookInfo}>
        <ThemedText type="smallBold" numberOfLines={1}>
          {book.title}
        </ThemedText>
        <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
          {book.author}
        </ThemedText>
        <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
          {hasProgress && resumeChapter
            ? `${tr('Continuar')}: ${resumeChapter.title}`
            : `${t('chapters', { count: book.chapters.length })} · ${formatDuration(book.totalDuration)}`}
        </ThemedText>
      </View>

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
    </Pressable>
  );
});

/** Pantalla "Audiolibros": contenido marcado como audiolibro, agrupado por carpeta. */
export default function AudiobooksScreen() {
  const theme = useTheme();
  const { tr, t } = useTranslation();
  const { mode } = useViewMode('audiobooks');
  const { width } = useWindowDimensions();
  const scrollIndicator = useScrollIndicator();
  const books = useLibraryStore((state) => state.audiobooks);
  const songs = useLibraryStore((state) => state.songs);
  const hasPermission = useLibraryStore((state) => state.hasPermission);
  const isLoading = useLibraryStore((state) => state.isLoading);
  const isScanning = useLibraryStore((state) => state.isScanning);
  const error = useLibraryStore((state) => state.error);
  const refresh = useLibraryStore((state) => state.refresh);
  const requestAccess = useLibraryStore((state) => state.requestAccess);
  const setAudiobook = useLibraryStore((state) => state.setAudiobook);
  const play = usePlayerStore((state) => state.play);
  const seek = usePlayerStore((state) => state.seek);

  const [query, setQuery] = useState('');
  const [optionsBook, setOptionsBook] = useState<Audiobook | null>(null);

  // Geometría compartida con el resto de pestañas: paddings simétricos y
  // reparto del píxel suelto para que la rejilla no se desplace a un lado.
  const grid = getGridMetrics(mode, width);

  const bookActions: readonly Option<'remove'>[] = [
    {
      value: 'remove',
      label: tr('Remover de audiolibros'),
      description: tr('Sus capítulos vuelven a aparecer en la pestaña Canciones.'),
      destructive: true,
    },
  ];
  // El filtrado corre sobre el texto "asentado" (ver `useDebouncedValue`).
  const debouncedQuery = useDebouncedValue(query);

  const visibleBooks = useMemo(() => {
    const term = debouncedQuery.trim().toLowerCase();
    if (!term) {
      return books;
    }
    return books.filter(
      (book) =>
        book.title.toLowerCase().includes(term) || book.author.toLowerCase().includes(term)
    );
  }, [books, debouncedQuery]);

  const handlePlay = useCallback(
    (book: Audiobook) => {
      const saved = book.progress;
      const chapter =
        (saved?.songId != null
          ? book.chapters.find((item) => item.id === saved.songId)
          : undefined) ?? book.chapters[0];
      if (!chapter) {
        return;
      }
      play(chapter, book.chapters);
      if (saved && !saved.completed && saved.positionSeconds > 0 && saved.songId === chapter.id) {
        seek(Math.min(saved.positionSeconds, Math.max(chapter.duration - 1, 0)));
      }
    },
    [play, seek]
  );
  const keyExtractor = useCallback((book: Audiobook) => String(book.id), []);

  const listRef = useRef<FlatList<Audiobook>>(null);
  // Letra resaltada en el índice A–Z: da feedback tras tocar un chip.
  const [activeLetter, setActiveLetter] = useState<string | null>(null);

  // Letras presentes en los audiolibros visibles, en orden alfabético.
  const availableLetters = useMemo(
    () => collectInitials(visibleBooks.map((book) => book.title)),
    [visibleBooks]
  );

  // Desplaza la lista hasta el primer audiolibro de la letra elegida.
  const scrollToLetter = useCallback(
    (letter: string) => {
      const index = visibleBooks.findIndex(
        (book) => initialKey(book.title) === letter
      );
      setActiveLetter(letter);

      if (index !== -1) {
        listRef.current?.scrollToIndex({
          index,
          animated: false,
          viewPosition: 0,
        });
      }
    },
    [visibleBooks]
  );

  const header = (
    <View style={styles.header}>
      <View style={styles.toolbar}>
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder={tr('Buscar audiolibros')}
          placeholderTextColor={theme.textSecondary}
          accessibilityLabel={tr('Buscar audiolibros')}
          returnKeyType="search"
          style={[styles.search, { backgroundColor: theme.backgroundElement, color: theme.text }]}
        />
        <ViewModePicker tab="audiobooks" />
      </View>
      {/* El índice alfabético solo aplica a la vista de lista. */}
      {mode === 'list' ? (
        <AlphabetChips
          letters={availableLetters}
          onSelect={scrollToLetter}
          itemNoun={tr('audiolibros')}
          activeLetter={activeLetter}
        />
      ) : null}
    </View>
  );

  if (!hasPermission) {
    return (
      <ScreenShell title={tr('Audiolibros')} scroll={false}>
        <EmptyState
          icon="book-outline"
          title={tr('Sin acceso a tu música')}
          message={tr('Concede permiso de audio para detectar audiolibros.')}
          actionLabel={tr('Conceder permiso')}
          onAction={() => void requestAccess()}
        />
      </ScreenShell>
    );
  }

  return (
    <>
      <ScreenShell
        title={tr('Audiolibros')}
        subtitle={t('bookTitles', { count: books.length })}
        scroll={false}
        action={<RefreshButton />}
        header={header}>
      {isLoading ? (
        <SkeletonList rows={6} />
      ) : error && songs.length === 0 ? (
        <EmptyState
          icon="alert-circle-outline"
          title={tr('No se pudo leer tu música')}
          message={error}
          actionLabel={tr('Reintentar')}
          onAction={() => void refresh()}
        />
      ) : songs.length === 0 ? (
        <EmptyState
          icon="musical-notes-outline"
          title={tr('Tu biblioteca está vacía')}
          message={tr('Agrega archivos de audio al dispositivo y vuelve a escanear para detectar audiolibros.')}
          actionLabel={tr('Escanear de nuevo')}
          onAction={() => void refresh()}
        />
      ) : books.length === 0 ? (
        <EmptyState
          icon="book-outline"
          title={tr('Sin audiolibros')}
          message={tr('Marca canciones desde su menú de opciones o deja que el escaneo detecte contenido largo.')}
        />
      ) : visibleBooks.length === 0 ? (
        <EmptyState title={tr('Sin resultados')} message={tr('No hay audiolibros que coincidan.')} />
      ) : (
        <View style={styles.listFrame}>
          <FlatList
            ref={listRef}
            data={visibleBooks}
            keyExtractor={keyExtractor}
            numColumns={grid.isGrid ? grid.columns : undefined}
            columnWrapperStyle={
              grid.isGrid ? { columnGap: grid.gap } : undefined
            }
            key={`${mode}-${grid.columns}`}
            renderItem={({ item }) =>
              mode === 'list' ? (
                <BookRow book={item} onPlay={handlePlay} onOptions={setOptionsBook} />
              ) : (
                <MediaTile
                  width={grid.tileWidth}
                  variant={grid.variant}
                  artworkUri={item.artwork}
                  title={item.title}
                  subtitle={`${item.author} · ${t('chapters', { count: item.chapters.length })}`}
                  accessibilityLabel={t('openAudiobook', { title: item.title, author: item.author })}
                  onPress={() =>
                    router.push({ pathname: '/audiobook/[id]', params: { id: String(item.id) } })
                  }
                  onLongPress={() => setOptionsBook(item)}
                />
              )
            }
            getItemLayout={
              mode === 'list'
                ? (_, index) => ({
                    length: BOOK_ROW_HEIGHT,
                    offset: BOOK_ROW_HEIGHT * index,
                    index,
                  })
                : undefined
            }
            initialNumToRender={12}
            maxToRenderPerBatch={12}
            windowSize={5}
            keyboardShouldPersistTaps="handled"
            {...scrollIndicator.scrollProps}
            style={styles.flex}
            contentContainerStyle={[
              styles.listContent,
              { paddingLeft: grid.paddingLeft, paddingRight: grid.paddingRight },
              grid.isGrid && { gap: grid.gap, rowGap: Spacing.xl },
            ]}
            refreshControl={
              <RefreshControl
                refreshing={isScanning}
                onRefresh={() => void refresh()}
                tintColor={theme.accent}
                colors={[theme.accent]}
              />
            }
          />
          <EdgeScrollIndicator {...scrollIndicator.indicatorProps} />
        </View>
      )}
    </ScreenShell>

    <OptionSheet
      visible={optionsBook !== null}
      title={optionsBook?.title ?? tr('Opciones de audiolibro')}
      options={bookActions}
      onSelect={() => {
        if (optionsBook) {
          void setAudiobook(
            optionsBook.chapters.map((chapter) => chapter.id),
            false
          );
        }
      }}
      onClose={() => setOptionsBook(null)}
    />
    </>
  );
}

const styles = StyleSheet.create({
  header: {
    gap: Spacing.sm,
    paddingBottom: Spacing.sm,
  },
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  search: {
    flex: 1,
    height: 44,
    borderRadius: Radius.medium,
    paddingHorizontal: Spacing.lg,
    fontSize: 15,
  },
  book: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: BOOK_ROW_HEIGHT,
    gap: Spacing.lg,
    paddingVertical: Spacing.sm,
  },
  pressed: {
    opacity: 0.6,
  },
  bookInfo: {
    flex: 1,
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
  listFrame: {
    flex: 1,
    position: 'relative',
    // El marco llega al borde real para que el indicador propio quede pegado a él.
    marginHorizontal: ScrollbarEdgeMargin,
  },

  flex: {
    flex: 1,
  },
  listContent: {
    paddingBottom: BottomTabInset + MiniPlayerInset,
    // Los paddings horizontales los fija `getGridMetrics` en cada render.
  },
});
